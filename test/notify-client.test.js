// 브라우저 기본 알림 실행기 (lib/notify/client.js · lib/notify/AGENTS.md)
//
// 실행기가 정한 마감 지남의 tag 방식(보호자 구분 값 watchTagPart, 환자 sharedBackTag)이 client.js 를 지나 deliverToDevice 까지 가는지 본다.
//   - 구독 기록이 없으면(운영 스위치가 꺼진 지금) 옛 모양 tag 로 내고, 그 tag 가 떠 있으면 내지 않는다.
//   - 구독 기록이 있으면 그 구독 id 를 줄인 구분 값이 붙은 tag(서버 푸시와 같다)로 내고, 그 tag 가 떠 있으면 내지 않는다.
//     다른 환자의 같은 분 푸시(다른 구분 값)가 떠 있으면 건너뛰지 않는다.
//   - 환자 기기: 켜진 환자 마감 알림 기록이면 서버 환자 마감 알림과 같은 sh-back tag 로 내고, 그 tag 가 떠 있으면 내지 않는다.
// client.js 는 브라우저 전역(window, navigator, Notification)과 기본 저장소(getStore)를 쓴다. 전역은 가짜로 두고,
// 시계(Date.now)는 고정 epoch 로 바꾼다. node --test 는 파일마다 따로 돌아 다른 테스트 파일에 번지지 않는다.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { getNotifier } from '../lib/notify/client.js';
import { createMemoryStorage, getStore } from '../lib/store/index.js';
import { PUSH_KIND, pushPayload } from '../lib/server/watch/text.js';

const DATE = '2026-09-20';
const kst = (time) => Date.parse(`${DATE}T${time}:00+09:00`);
const iso = (time, date = DATE) => new Date(Date.parse(`${date}T${time}:00+09:00`)).toISOString();
const ACCOUNT = 'acct_0123456789abcdefXYZ';
const W_A = 'A'.repeat(22);
const W_B = 'B'.repeat(22);
/** 이 계정 구독 기록의 구독 id */
const S_A = 'a'.repeat(22);
const S_B = 'b'.repeat(22);
/** 서버가 그 구독으로 보내는 마감 지남 푸시의 tag (실제 pushPayload) */
const serverTag = (subId, time) => JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date: DATE, time, lang: 'ko', subId })).tag;
const subOfWatch = (watchId, subId) => ({ watchId, subId, lang: 'ko', endpointHash: 'h'.repeat(43), vapidKey: `B${'A'.repeat(86)}` });

let clock = kst('06:00');
const displayed = new Set();
const asked = [];
const shown = [];
const fetched = [];
const saved = {};

const registration = {
  active: { state: 'activated' },
  getNotifications: async ({ tag } = {}) => {
    asked.push(tag);
    return displayed.has(tag) ? [{ tag }] : [];
  },
  showNotification: async (title, options) => {
    shown.push(options.tag);
  },
};

/** 실행기와 deliverToDevice 의 비동기 단계가 끝나기를 기다린다 */
async function settle() {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** 받은 보호자 사본 (watchId 가 있으면 스냅샷 끝에 붙는다, src/guardian/snapshot.js) */
function copy(by, importedAt, watchId = null) {
  return {
    snapshot: { days: [{ date: DATE, patientReturn: [{ by, placeName: '숙소', placeAddress: null }] }], ...(watchId ? { watchId } : {}) },
    importedAt,
    expiresAt: iso('23:00', '2026-09-30'),
  };
}

before(() => {
  for (const name of ['window', 'navigator', 'Notification', 'fetch']) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }
  saved.now = Date.now;
  Date.now = () => clock;
  const win = {
    localStorage: createMemoryStorage(),
    sessionStorage: createMemoryStorage(),
    navigator: { onLine: true, language: 'ko', serviceWorker: { getRegistration: async () => registration } },
    // 저장소의 세션 만료 타이머가 테스트 프로세스를 붙잡지 않게 한다
    setTimeout: (...args) => {
      const timer = setTimeout(...args);
      timer.unref?.();
      return timer;
    },
    clearTimeout: (timer) => clearTimeout(timer),
    addEventListener() {},
    removeEventListener() {},
    location: { origin: 'https://safehour.example', pathname: '/g', assign() {} },
  };
  function NoConstructor() {
    throw new Error('서비스 워커 경로에서는 생성자를 부르지 않는다');
  }
  NoConstructor.permission = 'granted';
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  define('window', win);
  define('navigator', win.navigator);
  define('Notification', NoConstructor);
  define('fetch', async (...args) => {
    fetched.push(args);
    throw new Error('외부 호출 없음');
  });

  const store = getStore();
  store.setSession({ authenticated: true, accountKey: ACCOUNT, expiresAt: new Date(clock + 48 * 3600 * 1000).toISOString() });
  assert.equal(store.writePrefs({ notifications: true }).ok, true);
});

after(() => {
  getNotifier()?.stop();
  Date.now = saved.now;
  for (const [name, descriptor] of Object.entries(saved)) {
    if (name === 'now') continue;
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
});

describe('client.js 가 실행기의 tag 방식을 deliverToDevice 에 넘긴다', () => {
  test('구독 기록이 없으면(운영 스위치가 꺼진 지금) 옛 모양 tag 로 묻고, 그 tag 가 떠 있으면 다시 울리지 않는다', async () => {
    const store = getStore();
    assert.equal(store.readGuardianPush(), null);
    assert.equal(store.writeGuardianCopy('one', copy('18:00', iso('05:30'))).ok, true);
    const tag = `sh-watch-${DATE}-18:00`;
    displayed.add(tag);
    clock = kst('18:15');
    const notifier = getNotifier();
    notifier.start();
    await settle();
    notifier.stop();
    assert.equal(notifier.getBanner()?.kind, 'COMPANION_RETURN_PASSED');
    assert.deepEqual(asked, [tag]);
    assert.deepEqual(shown, []);
    assert.deepEqual(fetched, [], '외부 호출이 없다');
  });

  test('구독 기록이 없으면 떠 있지 않을 때 옛 모양 tag 로 낸다. 사본에 watchId 가 있어도 같다', async () => {
    asked.length = 0;
    shown.length = 0;
    const store = getStore();
    assert.equal(store.writeGuardianCopy('one-b', copy('18:30', iso('05:40'), W_A)).ok, true);
    const tag = `sh-watch-${DATE}-18:30`;
    // 구분 값이 붙은 다른 구독의 푸시가 떠 있어도 옛 모양 tag 와 겹치지 않는다
    displayed.add(serverTag(S_B, '18:30'));
    clock = kst('18:45');
    const notifier = getNotifier();
    notifier.start();
    await settle();
    notifier.stop();
    assert.equal(notifier.getBanner()?.time, '18:30');
    assert.deepEqual(asked, [tag]);
    assert.deepEqual(shown, [tag]);
    assert.deepEqual(fetched, [], '외부 호출이 없다');
  });

  test('구독 기록이 있으면 구분 값이 넘어가 그 구독의 서버 푸시와 같은 tag 로 묻고, 떠 있으면 다시 울리지 않는다', async () => {
    asked.length = 0;
    shown.length = 0;
    const store = getStore();
    assert.equal(store.writeGuardianCopy('two-b', copy('19:00', iso('06:00'), W_B)).ok, true);
    assert.equal(store.writeGuardianCopy('two-a', copy('19:00', iso('06:30'), W_A)).ok, true);
    assert.equal(store.writeGuardianPush({ subs: [subOfWatch(W_A, S_A), subOfWatch(W_B, S_B)], status: [], gone: [] }).ok, true);
    const tag = serverTag(S_A, '19:00');
    assert.match(tag, new RegExp(`^sh-watch-${DATE}-19:00-[0-9a-f]{8}$`));
    // 같은 환자(A)의 서버 푸시와 다른 환자(B)의 같은 분 푸시가 떠 있다
    displayed.add(tag);
    displayed.add(serverTag(S_B, '19:00'));
    clock = kst('19:15');
    const notifier = getNotifier();
    notifier.start();
    await settle();
    notifier.stop();
    const banner = notifier.getBanner();
    assert.equal(banner?.kind, 'COMPANION_RETURN_PASSED');
    assert.equal(banner?.time, '19:00');
    assert.deepEqual(asked, [tag]);
    assert.deepEqual(shown, []);
    assert.deepEqual(fetched, [], '외부 호출이 없다');
  });

  test('다른 환자의 같은 분 푸시(다른 구분 값)만 떠 있으면 건너뛰지 않고 자기 구분 값 tag 로 낸다', async () => {
    asked.length = 0;
    shown.length = 0;
    const store = getStore();
    assert.equal(store.writeGuardianCopy('three-b', copy('19:30', iso('06:40'), W_B)).ok, true);
    assert.equal(store.writeGuardianCopy('three-a', copy('19:30', iso('06:50'), W_A)).ok, true);
    const tag = serverTag(S_A, '19:30');
    // B 환자의 서버 푸시와 옛 모양 tag 알림이 떠 있다
    displayed.add(serverTag(S_B, '19:30'));
    displayed.add(`sh-watch-${DATE}-19:30`);
    clock = kst('19:45');
    const notifier = getNotifier();
    notifier.start();
    await settle();
    notifier.stop();
    const banner = notifier.getBanner();
    assert.equal(banner?.kind, 'COMPANION_RETURN_PASSED');
    assert.equal(banner?.time, '19:30');
    assert.deepEqual(asked, [tag]);
    assert.deepEqual(shown, [tag]);
    assert.notEqual(banner.id, tag);
    assert.deepEqual(fetched, [], '외부 호출이 없다');
  });

  test('환자 마감 지남: 켜진 환자 마감 알림 기록이면 sharedBackTag 가 넘어가 같은 sh-back tag 가 떠 있을 때 다시 울리지 않는다', async () => {
    asked.length = 0;
    shown.length = 0;
    const store = getStore();
    // 오늘 20:00 복귀 마감 외출 하나, 켜진 지켜보기와 같은 watchId 의 환자 마감 알림 기록
    const outing = {
      id: `${DATE}:P:outing-1`,
      departAt: '18:00',
      returnBy: '20:00',
      returnPlace: 'LODGING',
      deadlineReason: 'RETURN_TIME',
      latestDepartureAt: '19:10',
      slackMin: 10,
      walkTotalMin: 5,
      travelTotalMin: 20,
      plannedReturnAt: '19:40',
      stops: [],
    };
    const dayPlan = {
      date: DATE,
      coverage: 'RESTRICTED',
      dayState: 'TOGETHER',
      reasons: [],
      window: { start: '09:00', end: '21:00' },
      lodgingId: 'l1',
      transportMode: 'TAXI',
      effective: {},
      blocks: [],
      outings: [outing],
      guardianOutings: [],
      mealSlots: [],
      excluded: [],
      warnings: [],
      returnNow: false,
    };
    assert.equal(store.writeTripPlan({ engineVersion: 't', generatedAt: iso('05:00'), lang: 'ko', days: { [DATE]: dayPlan } }).ok, true);
    const watch = {
      watchId: W_A,
      writeToken: 'T'.repeat(43),
      expiresOn: '2026-09-25',
      lastUploaded: {},
      uploadPending: false,
      backQueue: [],
      confirmed: [],
      state: 'ON',
    };
    assert.equal(store.writeGuardianWatch(watch).ok, true);
    const patient = { watchId: W_A, lang: 'ko', endpointHash: 'h'.repeat(43), vapidKey: `B${'A'.repeat(86)}`, pendingOff: false };
    assert.equal(store.writePatientPush(patient).ok, true);
    const tag = `sh-back-${DATE}-20:00`;
    // 마감 시각에 온 서버 환자 마감 알림이 알림 칸에 떠 있다
    displayed.add(tag);
    clock = kst('20:15');
    const notifier = getNotifier();
    notifier.start();
    await settle();
    notifier.stop();
    assert.equal(notifier.getBanner()?.kind, 'RETURN_PASSED');
    assert.deepEqual(asked, [tag]);
    assert.deepEqual(shown, []);
    assert.deepEqual(fetched, [], '외부 호출이 없다');
  });
});
