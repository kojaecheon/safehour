// 서버 알림 환자 마감 알림 화면 테스트 (docs/superpowers/plans/2026-11-18-server-push-patient-device.md Task 8, 결정 21)
//
// - 설정 '서버 알림' 절의 '앱이 닫혀 있어도 마감 알림 받기' 항목(components/settings/PatientPushItem.js)의 켜기, 끄기, 끄는 중,
//   스위치 꺼짐(쉬는 중), 아이폰 Safari 탭 안내와 서버 알림 끄기를 본다. 켜기 404(GONE)와 기기 알림 스위치 끄기도 본다.
// - 첫 시험만 실제 서버의 꺼진 스위치를 보고, 나머지는 stubServerPush 대역(docs/contracts.md '서버 알림' 응답 모양, remind 포함)으로
//   켜진 서버를 흉내 낸다. 브라우저 푸시는 stubPushApi 대역이다(PushManager.prototype 과 Notification 만 바꾸고 실행기
//   lib/notify/guardianPush.js 는 진짜 pushManager 호출 자리를 탄다).
// - 지켜보기 레코드는 seedGuardianWatch 로 심는다. 같은 탭은 storage 이벤트를 받지 않으므로 심은 뒤 설정으로 이동한다.
// - 시계는 오늘(KST) 오전 10시로 맞추고 시작한다(데모 체류 날짜와 지켜보기 출국일이 흔들리지 않게).
// - 요청 수는 대역의 기록이 아니라 컨텍스트가 실제로 낸 요청(context.on('request'))으로 센다. 대역이 받지 않는 경로로 나간 요청도 센다.
// - 연결이 끊기면 저장소가 보기 전용(OFFLINE)이 되어 스위치가 막힌다. 그래서 끄기의 해지 실패는 대역의 offline(요청 끊기, A-3 시험과
//   같은 방식)으로 만들고, 연결 복귀는 context.setOffline(true → false)가 낸 online 이벤트로 만든다. 실행기는 online 이벤트와
//   저장소 상태 바뀜에서 다시 맞추기를 돌고, 다시 맞추기가 끄는 중인 기록의 해지를 다시 보낸다.
// - 화면 문구는 src/i18n 사전에서 읽는다(문구가 바뀌어도 시험이 따라간다).
// - 모든 시험에서 화면에 '안전합니다'가 없고(항목에는 safe·unsafe 도 없다), 요청 URL 에 watchId·writeToken·구독 주소가 없다.

import crypto from 'node:crypto';
import { test, expect } from './fixtures.js';
import { translate } from '../src/i18n/index.js';
import {
  STUB_AUTH,
  STUB_P256DH,
  STUB_PUSH_ENDPOINT,
  STUB_VAPID_KEY,
  WATCH_FIXTURE,
  expectNoAxeViolations,
  expectNoHorizontalScroll,
  expectTouchTargets,
  kstDate,
  pushCalls,
  readRecord,
  seedGuardianWatch,
  setClock,
  startTrip,
  stubPushApi,
  stubServerPush,
} from './helpers.js';

const ko = (key, vars) => translate(key, 'ko', vars);

const REMIND = '/api/watch/remind';
const CONFIG = '/api/push/config';
/** 아이폰 Safari 탭의 설치 안내 네 단계(계획 정한 값 22) */
const IOS_STEP_KEYS = ['guardian.pushIosStep1', 'guardian.pushIosStep2', 'guardian.pushIosStep3', 'settings.patientPushIosStep4'];

const section = (page) => page.locator('section.settings-push');
const item = (page) => page.locator('section.settings-patient-push');
const itemSwitch = (page) => page.getByRole('switch', { name: ko('settings.patientPushTitle') });
const itemHeading = (page) => item(page).getByRole('heading', { name: ko('settings.patientPushTitle') });
const stateLines = (page) => item(page).locator('.settings-patient-push-lines');
const deviceSwitch = (page) => page.getByRole('switch', { name: ko('settings.notifyToggle') });

const endpointHash = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('base64url');
const opsOf = async (page, op) => (await pushCalls(page)).filter((call) => call.op === op);
const isWatchPath = (path) => path === '/api/watch' || path.startsWith('/api/watch/');

/** 켜진 지켜보기 레코드(아직 올린 적 없음). 출국일은 buildStay 기본값(4일 뒤)이다 */
function onRecord(overrides = {}) {
  return {
    ...WATCH_FIXTURE,
    expiresOn: kstDate(4),
    lastUploaded: {},
    uploadPending: true,
    backQueue: [],
    confirmed: [],
    state: 'ON',
    ...overrides,
  };
}

/**
 * 컨텍스트가 실제로 낸 모든 요청(서비스 워커 요청 포함)을 { method, path, url, headers, postData, headersRead } 로 모은다.
 * 머리글은 쿠키 머리글까지 주는 allHeaders 로 읽는다(headers()는 쿠키를 뺀다). 비동기라 headersRead 를 기다린 뒤 headers 를 본다
 */
function trackRequests(context) {
  const seen = [];
  context.on('request', (request) => {
    const entry = {
      method: request.method(),
      path: new URL(request.url()).pathname,
      url: request.url(),
      headers: '',
      postData: request.postData() ?? '',
    };
    entry.headersRead = request.allHeaders().then(
      (all) => {
        entry.headers = JSON.stringify(all);
      },
      () => {
        entry.headers = JSON.stringify(request.headers());
      },
    );
    seen.push(entry);
  });
  return seen;
}

/** from 이후 /api/watch* 로 나간 요청을 'METHOD 경로' 로 */
const watchRequestsOf = (seen, from = 0) =>
  seen.slice(from).filter((r) => isWatchPath(r.path)).map((r) => `${r.method} ${r.path}`);

/** 요청 본문 밖에 나오면 안 되는 값: 식별 값, 쓰기 토큰, 구독 주소(둘째 구독 주소도 이것을 품는다), 그 해시, 구독 키 */
const SECRETS = [
  WATCH_FIXTURE.watchId,
  WATCH_FIXTURE.writeToken,
  STUB_PUSH_ENDPOINT,
  endpointHash(STUB_PUSH_ENDPOINT),
  STUB_P256DH,
  STUB_AUTH,
];

/** 항목 안의 영어 병기 줄에도 안전 단정이 없다. 단어 경계라 상표 SafeHour(보관 줄이 늘 품는다)는 걸리지 않는다 */
const SAFE_WORD = /\b(un)?safe\b/i;

/** 모든 시험의 끝: '안전합니다'가 없고(항목에는 safe·unsafe 도 없다), 요청 URL 에 식별 값·구독 주소가 없다 */
async function expectClean(page, seen) {
  await expect(page.locator('body')).not.toContainText('안전합니다');
  // 항목이 숨은 시험도 있어 not.toContainText(없는 요소면 실패) 대신 금지어를 품은 항목이 0개인지 본다
  await expect(item(page).filter({ hasText: SAFE_WORD })).toHaveCount(0);
  const leaks = seen.filter((r) => SECRETS.some((secret) => r.url.includes(secret))).map((r) => r.path);
  expect(leaks, '식별 값이나 구독 주소가 요청 URL 에 실렸다').toEqual([]);
}

/**
 * 오늘 오전 10시로 시계를 맞추고 대역 둘을 건 뒤, 체류와 켜진 지켜보기를 심고 서비스 워커가 준비된 다음 설정을 연다.
 * server 가 null 이면 서버 대역을 걸지 않는다(실제 서버의 꺼진 스위치).
 */
async function openSettings(page, { server = {}, push = {} } = {}) {
  await setClock(page, { kst: `${kstDate(0)}T10:00` });
  const stub = server === null ? null : await stubServerPush(page, server);
  await stubPushApi(page, push);
  const seen = trackRequests(page.context());
  await startTrip(page);
  await seedGuardianWatch(page, onRecord());
  // 첫 화면의 준비 확인이 서비스 워커 등록 전에 돌았을 수 있다. 준비된 뒤 설정을 연다
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.goto('/settings');
  await expect(section(page).getByRole('heading', { name: ko('settings.serverPushTitle'), exact: true })).toBeVisible();
  return { stub, seen };
}

/** 항목 스위치를 눌러 받는 중(ON)이 될 때까지. 마지막 구독 요청을 돌려준다 */
async function turnOnPatient(page, stub) {
  const before = stub.sent('POST', REMIND).length;
  await itemSwitch(page).click();
  await expect(itemSwitch(page)).toBeChecked();
  await expect(stateLines(page)).toContainText(ko('settings.patientPushOn'));
  expect(stub.sent('POST', REMIND)).toHaveLength(before + 1);
  return stub.sent('POST', REMIND).at(-1);
}

const blockedUnremind = (stub) => stub.blocked.filter((c) => c.method === 'DELETE' && c.path === REMIND);

/**
 * 해지가 닿지 않게(대역이 요청을 끊는다) 항목 스위치를 끄고, 끄기 동작이 끝날 때까지 기다린다. 끄는 중 줄은 기록을 끄는 중으로 쓴
 * 순간(해지를 보내기 전)에 이미 보이므로, 끊긴 해지가 대역에 닿고 스위치 잠금(aria-disabled)이 풀린 뒤에 돌아온다.
 * 끊긴 해지는 1건 이상이면 된다(다시 맞추기가 끄는 중인 기록의 해지를 한 번 더 보낼 수 있다).
 * 대역의 offline 은 켜 둔 채 돌아온다(부른 쪽이 끈다)
 */
async function turnOffUnreachable(page, stub) {
  const before = blockedUnremind(stub).length;
  stub.set({ offline: true });
  await itemSwitch(page).click();
  await expect(itemSwitch(page)).not.toBeChecked();
  await expect(stateLines(page)).toContainText(ko('settings.patientPushOffPending'));
  await expect.poll(() => blockedUnremind(stub).length).toBeGreaterThan(before);
  await expect(itemSwitch(page)).not.toHaveAttribute('aria-disabled', 'true');
}

/** 접근성 위반 0, 누르는 곳 44px 이상, 320px 에서 가로 스크롤 없음 */
async function expectAccessible(page, where) {
  await expectNoAxeViolations(page, where);
  await expectTouchTargets(page, where);
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: size.height });
  try {
    await expectNoHorizontalScroll(page, `${where} 320px`);
  } finally {
    await page.setViewportSize(size);
  }
}

test.describe('서버 알림 환자 마감 알림 (결정 21)', () => {
  test('서버 스위치 꺼짐이면 설정에 마감 알림 항목이 없고 /api/watch/remind 요청이 0건이다', async ({ page }) => {
    // 대역 없이 실제 서버(스위치 꺼짐)를 본다. 이 기기에 지켜보기가 있어 절은 보이고(쉬는 중 줄) 항목만 없어야 한다
    const isConfig = (response) => new URL(response.url()).pathname === CONFIG;
    const configReply = page.waitForResponse(isConfig);
    const { seen } = await openSettings(page, { server: null });
    expect((await (await configReply).json()).enabled).toBe(false);
    await expect(section(page)).toContainText(ko('settings.serverPushPaused'));
    // 0건 단언 앞 기다림: 바로 앞이 이동(goto)이라 이 문서의 networkidle 을 기다린다. 이미 도달한 상태면 바로 풀린다
    await page.waitForLoadState('networkidle');

    await expect(item(page)).toHaveCount(0);
    await expect(page.getByText(ko('settings.patientPushTitle'))).toHaveCount(0);
    expect(seen.filter((r) => r.path === REMIND).map((r) => `${r.method} ${r.path}`)).toEqual([]);
    expect(await opsOf(page, 'subscribe')).toEqual([]);
    expect(await opsOf(page, 'requestPermission')).toEqual([]);
    expect(await readRecord(page, 'patientPush')).toBeNull();
    await expectClean(page, seen);
  });

  test('켜기: 본문이 { watchId, writeToken, subscription: { endpoint, keys }, lang } 그대로(expirationTime 없음), 기록에 해시만, 켜짐 줄과 도착 비보장 줄, 기기 알림 스위치도 켜진다', async ({ page }) => {
    const { stub, seen } = await openSettings(page);
    await expect(itemSwitch(page)).toBeVisible();
    await expect(itemSwitch(page)).not.toBeChecked();
    await expect(deviceSwitch(page)).not.toBeChecked();
    // 보관 줄, 법률 검토 전 줄, 도착 비보장 줄은 켜기 전에도 있다
    await expect(item(page)).toContainText(ko('settings.patientPushStored'));
    await expect(item(page)).toContainText(ko('conditions.consentLegalReview'));
    await expect(item(page)).toContainText(ko('settings.patientPushNoGuarantee'));
    // 보관 줄은 상표 SafeHour 를 품는다. 끝의 safe 금지어 검사가 이 상표를 건너뛰는지 함께 본다
    await expect(item(page)).toContainText('SafeHour');

    const post = await turnOnPatient(page, stub);
    expect(Object.keys(post.body).sort()).toEqual(['lang', 'subscription', 'watchId', 'writeToken']);
    expect(Object.keys(post.body.subscription).sort()).toEqual(['endpoint', 'keys']);
    expect(post.body).toEqual({
      ...WATCH_FIXTURE,
      subscription: { endpoint: STUB_PUSH_ENDPOINT, keys: { p256dh: STUB_P256DH, auth: STUB_AUTH } },
      lang: 'ko',
    });

    // 기록: 주소는 해시만, 키는 VAPID 공개키만 둔다. 구독 주소·구독 키·쓰기 토큰은 없다
    expect(await readRecord(page, 'patientPush')).toEqual({
      watchId: WATCH_FIXTURE.watchId,
      lang: 'ko',
      endpointHash: endpointHash(STUB_PUSH_ENDPOINT),
      vapidKey: STUB_VAPID_KEY,
      pendingOff: false,
    });
    const raw = await page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.endsWith('.patientPush'))
        .map((key) => localStorage.getItem(key))
        .join('\n'),
    );
    expect(raw).not.toBe('');
    for (const secret of [STUB_PUSH_ENDPOINT, STUB_P256DH, STUB_AUTH, WATCH_FIXTURE.writeToken]) expect(raw).not.toContain(secret);

    // 켜짐 줄은 한 번(상태 줄과 결과 줄이 같으면 하나), 도착 비보장 줄은 늘
    await expect(item(page).getByText(ko('settings.patientPushOn'), { exact: true })).toHaveCount(1);
    await expect(item(page)).toContainText(ko('settings.patientPushNoGuarantee'));
    // 권한이 이미 있으면 묻지 않고 기기 알림 스위치도 켠다
    await expect(deviceSwitch(page)).toBeChecked();
    expect((await readRecord(page, 'prefs')).notifications).toBe(true);
    expect(await opsOf(page, 'subscribe')).toEqual([{ op: 'subscribe', userVisibleOnly: true, key: STUB_VAPID_KEY }]);
    expect(await opsOf(page, 'requestPermission')).toEqual([]);
    expect(stub.blocked).toEqual([]);
    await expectClean(page, seen);
  });

  test('끄기는 DELETE { watchId, writeToken } 이고, 오프라인이면 끄는 중 줄이 보이고 연결되면 다시 보낸 뒤 기록이 사라진다', async ({ page, context }) => {
    const { stub, seen } = await openSettings(page);
    await turnOnPatient(page, stub);

    // 끄기: 지켜보기의 쓰기 토큰으로 해지하고 기록을 지운다. 이 기기의 마지막 사용자라 브라우저 구독도 지운다
    await itemSwitch(page).click();
    await expect(itemSwitch(page)).not.toBeChecked();
    await expect(item(page)).toContainText(ko('settings.patientPushOffDone'));
    const deletes = stub.sent('DELETE', REMIND);
    expect(deletes.map((c) => c.body)).toEqual([{ ...WATCH_FIXTURE }]);
    expect(Object.keys(deletes[0].body).sort()).toEqual(['watchId', 'writeToken']);
    expect(await readRecord(page, 'patientPush')).toBeNull();
    expect(await opsOf(page, 'unsubscribe')).toHaveLength(1);

    // 다시 켜면 새 브라우저 구독이다
    const again = await turnOnPatient(page, stub);
    expect(again.body.subscription.endpoint).toBe(`${STUB_PUSH_ENDPOINT}-2`);

    // 해지가 닿지 않으면(요청이 끊김) 이 휴대폰에서는 꺼지고 기록은 끄는 중으로 남는다
    await turnOffUnreachable(page, stub);
    await expect(item(page).getByText(ko('settings.patientPushOffPending'), { exact: true })).toHaveCount(1);
    expect(await readRecord(page, 'patientPush')).toMatchObject({ watchId: WATCH_FIXTURE.watchId, pendingOff: true });
    expect(stub.sent('DELETE', REMIND)).toHaveLength(1);
    // 끊긴 해지는 1건 이상(다시 맞추기가 한 번 더 보낼 수 있다)이고 모두 지켜보기의 { watchId, writeToken } 이다
    const unreached = blockedUnremind(stub);
    expect(unreached.length).toBeGreaterThanOrEqual(1);
    for (const call of unreached) expect(call.body).toEqual({ ...WATCH_FIXTURE });

    // 연결이 끊긴 동안은 보기 전용이라 스위치가 막히고 끄는 중 줄은 그대로다
    await context.setOffline(true);
    try {
      await expect(itemSwitch(page)).toBeDisabled();
      await expect(stateLines(page)).toContainText(ko('settings.patientPushOffPending'));
      expect(await readRecord(page, 'patientPush')).toMatchObject({ pendingOff: true });
    } finally {
      stub.set({ offline: false });
      await context.setOffline(false);
    }

    // 연결이 돌아오면(online 이벤트) 다시 맞추기가 해지를 다시 보내고 기록이 사라진다
    await expect.poll(() => stub.sent('DELETE', REMIND).length).toBe(2);
    expect(stub.sent('DELETE', REMIND)[1].body).toEqual({ ...WATCH_FIXTURE });
    await expect.poll(() => readRecord(page, 'patientPush')).toBeNull();
    await expect(item(page)).not.toContainText(ko('settings.patientPushOffPending'));
    await expect(itemSwitch(page)).toBeEnabled();
    await expect(itemSwitch(page)).not.toBeChecked();
    // 다시 켜지 않는다(구독 요청은 앞의 두 번뿐이다)
    expect(stub.sent('POST', REMIND)).toHaveLength(2);
    await expectClean(page, seen);
  });

  test('설정에서 서버 알림을 끄면 마감 알림 항목이 사라지고 DELETE /api/watch 하나만 가며 브라우저 구독은 남는다', async ({ page }) => {
    const { stub, seen } = await openSettings(page);
    await turnOnPatient(page, stub);
    // 지켜보기 마감 올리기가 끝난 뒤부터 센다
    await expect.poll(async () => (await readRecord(page, 'guardianWatch'))?.uploadPending).toBe(false);
    const from = seen.length;

    await section(page).getByRole('button', { name: ko('settings.serverPushTurnOff') }).click();
    const sheet = page.getByRole('dialog', { name: ko('settings.serverPushTurnOffTitle') });
    await expect(sheet).toBeVisible();
    // 확인 시트가 열린 동안 항목도 막힌다
    await expect(item(page)).toHaveAttribute('inert', '');
    await sheet.getByRole('button', { name: ko('settings.serverPushTurnOff') }).click();
    await expect(section(page)).toContainText(ko('settings.serverPushTurnedOff'));

    await expect(item(page)).toHaveCount(0);
    expect(await readRecord(page, 'guardianWatch')).toBeNull();
    expect(await readRecord(page, 'patientPush')).toBeNull();
    expect(stub.sent('DELETE', '/api/watch').map((c) => c.body)).toEqual([{ ...WATCH_FIXTURE }]);

    // 끈 뒤 저장소 알림으로 도는 다시 맞추기와 다음 실행(새로 고침)도 해지를 따로 보내지 않는다
    await page.reload();
    await expect(section(page).getByRole('heading', { name: ko('settings.serverPushTitle'), exact: true })).toBeVisible();
    // 0건 단언 앞 기다림: 바로 앞이 이동(reload)이라 이 문서의 networkidle 을 기다린다. 이미 도달한 상태면 바로 풀린다
    await page.waitForLoadState('networkidle');
    await expect(item(page)).toHaveCount(0);
    expect(watchRequestsOf(seen, from)).toEqual(['DELETE /api/watch']);
    expect(stub.sent('DELETE', REMIND)).toEqual([]);
    // 지켜보기를 지우는 길은 브라우저 구독을 지우지 않는다(정한 값 19: 그 주소로 오는 푸시가 없고 다음 켜기의 구독 고르기가 정리한다)
    expect(await opsOf(page, 'unsubscribe')).toEqual([]);
    const browserSub = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return (await registration.pushManager.getSubscription())?.endpoint ?? null;
    });
    expect(browserSub, '서버 알림을 끈 뒤에도 브라우저 구독은 남아야 한다').toBe(STUB_PUSH_ENDPOINT);
    await expectClean(page, seen);
  });

  test('서버 스위치 꺼짐에 켜진 기록이 있으면 쉬고 있어요 줄과 끄기만 있고 끄면 해지가 간다', async ({ page }) => {
    const { stub, seen } = await openSettings(page);
    await turnOnPatient(page, stub);

    // 운영자가 스위치를 끈 뒤 앱을 다시 연다
    stub.set({ enabled: false });
    await page.reload();
    await expect(section(page)).toContainText(ko('settings.serverPushPaused'));
    await expect(stateLines(page)).toContainText(ko('settings.patientPushPaused'));
    await expect(item(page)).not.toContainText(ko('settings.patientPushOn'));
    // 켜진 스위치(끄기만), 다시 켜기·새로 고침 버튼은 없다
    await expect(itemSwitch(page)).toBeChecked();
    await expect(itemSwitch(page)).toBeEnabled();
    await expect(item(page).getByRole('button')).toHaveCount(0);
    // 다시 구독하지 않는다는 단언 앞 기다림: 바로 앞이 이동(reload)이라 이 문서의 networkidle 을 기다린다. 이미 도달한 상태면 바로 풀린다
    await page.waitForLoadState('networkidle');
    // 스위치가 꺼진 동안 다시 구독하지 않는다
    expect(stub.sent('POST', REMIND)).toHaveLength(1);

    await itemSwitch(page).click();
    await expect.poll(() => stub.sent('DELETE', REMIND).map((c) => c.body)).toEqual([{ ...WATCH_FIXTURE }]);
    await expect.poll(() => readRecord(page, 'patientPush')).toBeNull();
    // 기록이 없고 스위치가 꺼졌으니 항목이 사라진다(지켜보기와 절은 그대로다)
    await expect(item(page)).toHaveCount(0);
    await expect(section(page)).toContainText(ko('settings.serverPushPaused'));
    expect(await readRecord(page, 'guardianWatch')).toMatchObject({ watchId: WATCH_FIXTURE.watchId, state: 'ON' });
    expect(stub.sent('POST', REMIND)).toHaveLength(1);
    await expectClean(page, seen);
  });

  test('켜기 POST 가 404 면 GONE 실패 줄(role="alert")이 보이고 기록을 쓰지 않으며, 그 화면에 접근성 위반이 없다', async ({ page }) => {
    const { stub, seen } = await openSettings(page, { server: { remind: 404 } });
    await itemSwitch(page).click();
    await expect(item(page).getByRole('alert')).toContainText(ko('settings.patientPushGone'));
    await expect(item(page).getByText(ko('settings.patientPushGone'), { exact: true })).toHaveCount(1);
    await expect(itemSwitch(page)).not.toBeChecked();
    await expect(itemSwitch(page)).toBeEnabled();
    await expect(stateLines(page)).not.toContainText(ko('settings.patientPushOn'));
    expect(stub.sent('POST', REMIND)).toHaveLength(1);
    // 404 는 서버에 환자 구독이 없다는 뜻이라 기록을 쓰지 않고 해지도 보내지 않는다. 받아들여지지 않은 브라우저 구독은 지운다
    expect(await readRecord(page, 'patientPush')).toBeNull();
    expect(stub.sent('DELETE', REMIND)).toEqual([]);
    expect((await pushCalls(page)).map((call) => call.op)).toEqual(['subscribe', 'unsubscribe']);

    // 실패 줄(role="alert", 경고 아이콘)이 보이는 상태의 접근성
    await expectAccessible(page, '켜기 실패 줄(GONE)');
    await expectClean(page, seen);
  });

  test('켜진 뒤 기기 알림 스위치를 끄면 항목이 켜짐으로 그려지지 않고 다시 맞추기가 해지를 보내 기록을 지운다(정한 값 12·18)', async ({ page }) => {
    const { stub, seen } = await openSettings(page);
    await turnOnPatient(page, stub);
    await expect(deviceSwitch(page)).toBeChecked();

    // 기기 알림 스위치는 prefs 를 쓴다. 실행기는 prefs 저장소 알림(실행기 자신의 쓰기가 아님)에서 다시 맞추기를 돈다
    await deviceSwitch(page).click();
    await expect(deviceSwitch(page)).not.toBeChecked();
    expect((await readRecord(page, 'prefs')).notifications).toBe(false);
    await expect(itemSwitch(page)).not.toBeChecked();
    await expect(stateLines(page)).not.toContainText(ko('settings.patientPushOn'));

    // 다시 맞추기가 끈다: 해지 1건 이상(모두 지켜보기의 { watchId, writeToken }), 기록 삭제, 마지막 사용자라 브라우저 구독도 지운다
    await expect.poll(() => stub.sent('DELETE', REMIND).length).toBeGreaterThanOrEqual(1);
    for (const call of stub.sent('DELETE', REMIND)) expect(call.body).toEqual({ ...WATCH_FIXTURE });
    await expect.poll(() => readRecord(page, 'patientPush')).toBeNull();
    await expect.poll(async () => (await opsOf(page, 'unsubscribe')).length).toBe(1);
    await expect(itemSwitch(page)).not.toBeChecked();
    await expect(itemSwitch(page)).toBeEnabled();
    // 권한은 그대로라 권한 잃음 줄은 없고, 다시 켜지 않는다
    await expect(item(page)).not.toContainText(ko('settings.patientPushPermissionLost'));
    expect(stub.sent('POST', REMIND)).toHaveLength(1);
    expect(await opsOf(page, 'subscribe')).toHaveLength(1);
    await expectClean(page, seen);
  });

  test('아이폰 Safari 탭 흉내: 설치 안내 네 단계가 보이고 스위치가 없다', async ({ page }) => {
    // A-3 과 같은 흉내: PushManager 가 없고 navigator.standalone 이 거짓이다(지원 판별은 사용자 에이전트를 읽지 않는다)
    const { stub, seen } = await openSettings(page, { push: { ios: 'tab' } });
    await expect(itemHeading(page)).toBeVisible();
    await expect(itemSwitch(page)).toHaveCount(0);
    await expect(stateLines(page)).toContainText(ko('guardian.pushIosTitle'));
    await expect(item(page).locator('ol.settings-patient-push-steps > li')).toHaveText(IOS_STEP_KEYS.map((key) => ko(key)));
    // 동의 줄과 도착 비보장 줄은 그대로 있다
    await expect(item(page)).toContainText(ko('settings.patientPushStored'));
    await expect(item(page)).toContainText(ko('settings.patientPushNoGuarantee'));
    // 0건 단언 앞 기다림: 바로 앞이 이동(goto)이라 이 문서의 networkidle 을 기다린다. 이미 도달한 상태면 바로 풀린다
    await page.waitForLoadState('networkidle');
    expect(stub.sent('POST', REMIND)).toEqual([]);
    expect(seen.filter((r) => r.path === REMIND)).toEqual([]);
    expect(await pushCalls(page)).toEqual([]);
    await expectClean(page, seen);
  });

  test('요청 본문 밖(URL, 머리글, 콘솔, 화면 본문)에 watchId·writeToken·endpoint 가 없다', async ({ page, context }) => {
    const logs = [];
    /** 콘솔 인자를 값으로 읽는 약속들(단언 전에 기다린다) */
    const argReads = [];
    context.on('console', (message) => {
      logs.push(message.text());
      // text()는 객체 인자를 JSHandle@object 로 줄인다. 인자마다 값으로 읽어 함께 본다(문서가 바뀌어 못 읽으면 넘어간다)
      for (const arg of message.args()) {
        argReads.push(
          arg
            .jsonValue()
            .then((value) => logs.push(typeof value === 'string' ? value : String(JSON.stringify(value))))
            .catch(() => {}),
        );
      }
    });
    page.on('pageerror', (error) => logs.push(String(error?.stack ?? error)));
    /** 화면 본문(보이는 글과 HTML 속성)에 SECRETS 가 없다 */
    const expectOffScreen = async (where) => {
      const screen = [await page.locator('body').innerText(), await page.content()];
      const shown = SECRETS.filter((secret) => screen.some((text) => text.includes(secret)));
      expect(shown, `${where}: 식별 값이 화면 본문에 보였다`).toEqual([]);
    };
    const { stub, seen } = await openSettings(page);

    // 켜기, 끄기, 다시 켜기, 다시 맞추기(새로 고침), 해지가 끊긴 끄기와 다시 보내기를 한 번씩 지난다
    await turnOnPatient(page, stub);
    await expectOffScreen('받는 중(ON)');
    await itemSwitch(page).click();
    await expect(item(page)).toContainText(ko('settings.patientPushOffDone'));
    await turnOnPatient(page, stub);
    await page.reload();
    await expect(itemSwitch(page)).toBeChecked();
    // 끄기 전 기다림: 바로 앞이 이동(reload)이라 이 문서의 networkidle(다시 맞추기 요청 끝)을 기다린다. 이미 도달한 상태면 바로 풀린다
    await page.waitForLoadState('networkidle');
    await turnOffUnreachable(page, stub);
    await expectOffScreen('끄는 중(OFF_PENDING)');
    stub.set({ offline: false });
    await context.setOffline(true);
    await context.setOffline(false);
    await expect.poll(() => readRecord(page, 'patientPush')).toBeNull();
    expect(stub.sent('POST', REMIND)).toHaveLength(2);
    expect(stub.sent('DELETE', REMIND)).toHaveLength(2);
    await expectOffScreen('끈 뒤');
    await Promise.all(seen.map((r) => r.headersRead));
    await Promise.all(argReads);

    // 쓰기 토큰은 /api/watch* 요청 본문으로만, 구독 주소는 환자 구독 요청 본문으로만 갔다
    const withToken = seen.filter((r) => r.postData.includes(WATCH_FIXTURE.writeToken));
    expect(withToken.length).toBeGreaterThan(0);
    expect(withToken.filter((r) => !isWatchPath(r.path)).map((r) => r.path)).toEqual([]);
    const withEndpoint = seen.filter((r) => r.postData.includes(STUB_PUSH_ENDPOINT)).map((r) => `${r.method} ${r.path}`);
    expect(withEndpoint).toEqual([`POST ${REMIND}`, `POST ${REMIND}`]);
    // 요청 URL·머리글(쿠키 포함)과 콘솔(글과 인자 값)에는 없다
    const inUrlOrHeaders = seen.filter((r) => SECRETS.some((secret) => r.url.includes(secret) || r.headers.includes(secret)));
    expect(inUrlOrHeaders.map((r) => `${r.method} ${r.path}`), '식별 값이 요청 URL 이나 머리글에 실렸다').toEqual([]);
    const inConsole = logs.filter((line) => SECRETS.some((secret) => line.includes(secret)));
    expect(inConsole, '식별 값이 콘솔에 남았다').toEqual([]);
    await expectClean(page, seen);
  });

  test('새 부품: 접근성 위반 0, 320px 가로 스크롤 없음, 누르는 곳 44px 이상', async ({ page, context }) => {
    const { stub, seen } = await openSettings(page);
    await expect(itemSwitch(page)).toBeVisible();
    await expectAccessible(page, '켤 수 있음(AVAILABLE)');

    // 같은 계정을 아이폰 Safari 탭처럼 연다. 켜진 기록이 생기기 전에 본다(기록이 있으면 지원 판별보다 기록 상태가 먼저다)
    const ios = await context.newPage();
    await stubPushApi(ios, { ios: 'tab' });
    await ios.goto('/settings');
    await expect(itemHeading(ios)).toBeVisible();
    await expect(item(ios).locator('ol.settings-patient-push-steps > li')).toHaveCount(4);
    await expectAccessible(ios, '아이폰 홈 화면 추가 안내(IOS_NEEDS_INSTALL)');
    await expectClean(ios, seen);
    await ios.close();

    await turnOnPatient(page, stub);
    await expectAccessible(page, '받는 중(ON)');

    await turnOffUnreachable(page, stub);
    await expectAccessible(page, '끄는 중(OFF_PENDING)');
    stub.set({ offline: false });

    // 다시 켠 뒤 스위치가 꺼진 서버: 쉬는 중
    await turnOnPatient(page, stub);
    stub.set({ enabled: false });
    await page.reload();
    await expect(stateLines(page)).toContainText(ko('settings.patientPushPaused'));
    await expectAccessible(page, '쉬는 중(PAUSED)');
    await expectClean(page, seen);
  });
});
