// 기기 알림 한 장·세션 유지·서비스 워커 등록 (AX-319 · docs/business-rules.md '알림과 카드', lib/notify/AGENTS.md, docs/platform/IA_AND_FLOWS.md '보기 전용 상태'. 테스트 이름의 규칙 번호(47)는 옛 설계서 번호다)
//
//   - 설정에서 켰고 권한이 이미 '허용'일 때만 기기 알림을 낸다. 권한을 요청하지 않는다(설정 화면 몫).
//   - 서비스 워커가 있으면 showNotification, 없으면 생성자. 알림에 실리는 값은 허용 목록뿐이다(docs/business-rules.md '알림과 카드').
//   - 세션 유지: 초점·보임은 1분에 한 번, 온라인 복귀는 바로 refreshSession.
//   - 서비스 워커는 사이트 전체 범위로 load 뒤에 등록한다.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';
import * as deviceModule from '../lib/notify/device.js';
import {
  backNotificationTag,
  deliverToDevice,
  NOTIFICATION_CLICK_PATHS,
  notificationClickPath,
  notificationOpenUrl,
  notificationTagOf,
  TAG_CHECK_TIMEOUT_MS,
} from '../lib/notify/device.js';
import { NOTIFY_KIND, planNotifications } from '../lib/notify/schedule.js';
import { PUSH_KIND, pushPayload } from '../lib/server/watch/text.js';
import { watchNotificationTag, watchTagPart } from '../src/guardian/watchTag.js';
import { attachSessionUpkeep, createSessionUpkeep } from '../components/pwa/sessionUpkeep.js';
import { registerServiceWorker } from '../components/pwa/registerServiceWorker.js';

const DATE = '2026-09-20';
const kst = (time) => Date.parse(`${DATE}T${time}:00+09:00`);

const PLAN = {
  date: DATE,
  effective: { medication: { value: { kind: 'SET', value: [{ time: '13:00', atLodging: false }] }, provenance: [] } },
  blocks: [{ kind: 'APPOINTMENT', start: '15:40', end: '17:00', appointmentId: 'appt-서울미래성형외과' }],
  outings: [
    {
      id: 'o1',
      departAt: '10:00',
      returnBy: '12:00',
      returnPlace: 'LODGING',
      deadlineReason: 'MEDICATION',
      stops: [{ title: '서울미래성형외과 옆 카페', address: '강남구 테헤란로 1' }],
    },
  ],
  guardianOutings: [],
};
const ITEMS = planNotifications(PLAN, { nowMs: kst('06:00') });

function fakeStore({ notifications = true, lang = 'ko' } = {}) {
  return { readPrefs: () => ({ notifications, lang, dailyCheck: {} }), readLang: () => lang };
}

function fakeNotification(permission = 'granted') {
  const made = [];
  let requested = 0;
  function FakeNotification(title, options) {
    made.push({ title, options, instance: this });
  }
  FakeNotification.permission = permission;
  FakeNotification.requestPermission = async () => {
    requested += 1;
    return 'granted';
  };
  return { FakeNotification, made, requested: () => requested };
}

function fakeNav({ registration = null, language = 'en-US' } = {}) {
  return {
    language,
    serviceWorker: registration === undefined ? undefined : { getRegistration: async () => registration ?? undefined },
  };
}

function fakeRegistration({ active = true, displayed = null } = {}) {
  const shown = [];
  const asked = [];
  const registration = {
    shown,
    asked,
    active: active ? { state: 'activated' } : null,
    showNotification: async (title, options) => {
      shown.push({ title, options });
    },
  };
  // displayed 를 주면 알림 칸에 떠 있는 알림을 흉내 낸다. 브라우저처럼 tag 로 거른다
  if (displayed) {
    registration.getNotifications = async (filter = {}) => {
      asked.push(filter);
      return displayed.filter((n) => !filter.tag || n.tag === filter.tag);
    };
  }
  return registration;
}

/** 가짜 타이머: 걸린 것과 지운 것을 남기고, runAll 로 직접 돌린다 */
function fakeTimers() {
  let seq = 0;
  const pending = new Map();
  const cleared = [];
  return {
    pending,
    cleared,
    setTimeout(fn, delay) {
      seq += 1;
      pending.set(seq, { fn, delay });
      return seq;
    },
    clearTimeout(id) {
      cleared.push(id);
      pending.delete(id);
    },
    runAll() {
      const list = [...pending.values()];
      pending.clear();
      for (const { fn } of list) fn();
    },
  };
}

/** 지금 쌓인 마이크로태스크를 모두 돌린다 */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('기기 알림 한 장 (deliverToDevice)', () => {
  test('설정에서 꺼 두었으면 내지 않는다', async () => {
    const { FakeNotification, made } = fakeNotification();
    const reg = fakeRegistration();
    const ok = await deliverToDevice(ITEMS[0], { store: fakeStore({ notifications: false }), nav: fakeNav({ registration: reg }), NotificationImpl: FakeNotification });
    assert.equal(ok, false);
    assert.equal(made.length + reg.shown.length, 0);
  });

  test("권한이 '허용'이 아니면 내지 않고, 권한을 요청하지도 않는다", async () => {
    for (const permission of ['default', 'denied']) {
      const { FakeNotification, made, requested } = fakeNotification(permission);
      const ok = await deliverToDevice(ITEMS[0], { store: fakeStore(), nav: fakeNav(), NotificationImpl: FakeNotification });
      assert.equal(ok, false, permission);
      assert.equal(made.length, 0);
      assert.equal(requested(), 0, '권한 요청은 설정 화면에서만 한다');
    }
  });

  test('Notification 을 지원하지 않는 브라우저는 조용히 넘긴다', async () => {
    assert.equal(await deliverToDevice(ITEMS[0], { store: fakeStore(), nav: fakeNav(), NotificationImpl: undefined }), false);
  });

  test('서비스 워커가 있으면 showNotification 으로 낸다 — 실리는 값은 허용 목록뿐', async () => {
    const { FakeNotification, made } = fakeNotification();
    const reg = fakeRegistration();
    const ok = await deliverToDevice(ITEMS[0], { store: fakeStore(), nav: fakeNav({ registration: reg }), NotificationImpl: FakeNotification });
    assert.equal(ok, true);
    assert.equal(made.length, 0);
    assert.equal(reg.shown.length, 1);
    const { title, options } = reg.shown[0];
    assert.equal(title, 'SafeHour 알림');
    assert.equal(options.body, '12:00까지 숙소로 돌아갈 시간이에요');
    assert.deepEqual(Object.keys(options).sort(), ['body', 'data', 'icon', 'lang', 'tag']);
    assert.deepEqual(options.data, { url: '/today' });
    assert.equal(options.tag, ITEMS[0].id);
  });

  test('보호자 알림은 /g 로, 그 밖은 /today 로 연다', async () => {
    assert.equal(notificationOpenUrl({ kind: 'COMPANION_RETURN_PASSED' }), '/g');
    for (const kind of ['RETURN', 'RETURN_PASSED', 'LEAVE', 'AT_LODGING', 'AWAY', undefined]) {
      assert.equal(notificationOpenUrl({ kind }), '/today');
    }
    assert.equal(notificationOpenUrl(null), '/today');
    const reg = fakeRegistration();
    const { FakeNotification } = fakeNotification();
    const guardian = {
      id: `${DATE}:COMPANION_RETURN_PASSED:15:30:0`,
      kind: 'COMPANION_RETURN_PASSED',
      key: 'notifications.companionReturnPassed',
      time: '15:30',
    };
    await deliverToDevice(guardian, { store: fakeStore(), nav: fakeNav({ registration: reg }), NotificationImpl: FakeNotification });
    assert.deepEqual(reg.shown[0].options.data, { url: '/g' });
  });

  test('서비스 워커가 없으면 생성자로 낸다', async () => {
    const { FakeNotification, made } = fakeNotification();
    const ok = await deliverToDevice(ITEMS[0], { store: fakeStore(), nav: fakeNav({ registration: undefined }), NotificationImpl: FakeNotification });
    assert.equal(ok, true);
    assert.equal(made.length, 1);
  });

  test('서비스 워커가 없을 때 생성자 알림을 누르면 허용 목록 화면으로 이동한다', async () => {
    const { FakeNotification, made } = fakeNotification();
    const calls = [];
    const win = {
      location: { origin: 'https://safehour.example', assign: (href) => calls.push(['assign', href]) },
      focus: () => calls.push(['focus']),
    };
    await deliverToDevice(ITEMS[0], { store: fakeStore(), nav: fakeNav({ registration: null }), NotificationImpl: FakeNotification, win });
    const { instance } = made[0];
    assert.equal(typeof instance.onclick, 'function');
    instance.close = () => calls.push(['close']);
    instance.onclick();
    assert.deepEqual(calls, [['focus'], ['assign', 'https://safehour.example/today'], ['close']]);
  });

  test('보호자 알림을 누르면 /g 로 이동하고, window 가 없으면 onclick 을 달지 않는다', async () => {
    const guardian = planNotifications(null, {
      nowMs: kst('06:00'),
      companionDay: { date: DATE, patientReturn: [{ by: '12:00' }] },
    })[0];
    const a = fakeNotification();
    const assigned = [];
    const win = { location: { origin: 'https://safehour.example', assign: (h) => assigned.push(h) }, focus() {} };
    await deliverToDevice(guardian, { store: fakeStore(), nav: fakeNav({ registration: null }), NotificationImpl: a.FakeNotification, win });
    a.made[0].instance.close = () => {};
    a.made[0].instance.onclick();
    assert.deepEqual(assigned, ['https://safehour.example/g']);

    const b = fakeNotification();
    const ok = await deliverToDevice(ITEMS[0], { store: fakeStore(), nav: fakeNav({ registration: null }), NotificationImpl: b.FakeNotification, win: null });
    assert.equal(ok, true);
    assert.equal(b.made[0].instance.onclick, undefined);
  });

  test('이미 그 화면(/g)에 있으면 생성자 알림을 눌러도 다시 불러오지 않고 창만 앞으로 가져온다', async () => {
    const guardian = planNotifications(null, {
      nowMs: kst('06:00'),
      companionDay: { date: DATE, patientReturn: [{ by: '12:00' }] },
    })[0];
    const { FakeNotification, made } = fakeNotification();
    const calls = [];
    const win = {
      location: { origin: 'https://safehour.example', pathname: '/g', assign: (href) => calls.push(['assign', href]) },
      focus: () => calls.push(['focus']),
    };
    await deliverToDevice(guardian, { store: fakeStore(), nav: fakeNav({ registration: null }), NotificationImpl: FakeNotification, win });
    made[0].instance.close = () => calls.push(['close']);
    made[0].instance.onclick();
    assert.deepEqual(calls, [['focus'], ['close']]);
  });

  test('서비스 워커가 아직 설치 중이면 생성자로 낸다', async () => {
    const { FakeNotification, made } = fakeNotification();
    const reg = fakeRegistration({ active: false });
    const ok = await deliverToDevice(ITEMS[0], { store: fakeStore(), nav: fakeNav({ registration: reg }), NotificationImpl: FakeNotification });
    assert.equal(ok, true);
    assert.equal(reg.shown.length, 0);
    assert.equal(made.length, 1);
  });

  test('언어: 기기에 저장한 선택, 없으면 브라우저 언어 — ja 는 검수 전이라 영어 본문', async () => {
    const { FakeNotification, made } = fakeNotification();
    const store = { readPrefs: () => ({ notifications: true }), readLang: () => null };
    await deliverToDevice(ITEMS[0], { store, nav: fakeNav({ registration: undefined, language: 'ja-JP' }), NotificationImpl: FakeNotification });
    assert.equal(made[0].options.lang, 'en');
    assert.equal(made[0].options.body, 'Time to head back to your lodging by 12:00');
  });

  test('규칙 47 — 모든 예약 항목의 실제 알림 값에 병원·장소·복약 정보가 없다', async () => {
    const reg = fakeRegistration();
    const { FakeNotification } = fakeNotification();
    for (const lang of ['ko', 'en', 'ja', 'zh']) {
      for (const item of ITEMS) {
        await deliverToDevice(item, { store: fakeStore({ lang }), nav: fakeNav({ registration: reg }), NotificationImpl: FakeNotification });
      }
    }
    assert.equal(reg.shown.length, ITEMS.length * 4);
    for (const { title, options } of reg.shown) {
      const blob = JSON.stringify({ title, options });
      for (const secret of ['서울미래성형외과', '카페', '테헤란로', 'appt-', '병원', 'hospital', '약', 'medic', 'MEDICATION', '복용']) {
        assert.ok(!blob.includes(secret), `${secret}: ${blob}`);
      }
    }
  });
});

describe('알림 칸의 tag: 서버 푸시와 한 줄 (계획 A-3 다르게 정한 것 17, R4)', () => {
  /** 보호자 사본 하루의 마감들로 만든 예약 항목 (시계는 고정 epoch) */
  const companionItems = (nowTime, ...bys) =>
    planNotifications(null, { nowMs: kst(nowTime), companionDay: { date: DATE, patientReturn: bys.map((by) => ({ by })) } });
  /** 구분 값 없는 옛 모양 tag: 구독 기록이 없는 기기(운영 스위치가 꺼진 지금의 모든 기기)가 쓴다 */
  const TAG_1800 = `sh-watch-${DATE}-18:00`;
  /** 이 계정 구독 기록의 구독 id 와 그 구분 값. 실행기(runtime.js)가 낼 때 계산해 넘긴다 */
  const SUB_A = 'A'.repeat(22);
  const SUB_B = 'B'.repeat(22);
  const PART_A = watchTagPart(SUB_A);
  const PART_B = watchTagPart(SUB_B);
  const TAG_1800_A = `${TAG_1800}-${PART_A}`;
  const TAG_1800_B = `${TAG_1800}-${PART_B}`;

  test('notificationTagOf: 보호자 마감 지남은 sh-watch-<날짜>-<HH:MM>, 23:55 마감은 그날 날짜, 다른 종류는 item.id', () => {
    const prevTz = process.env.TZ;
    try {
      // 00:30 KST 는 UTC 로 전날, 23:55 KST 는 UTC+14 지역 시각으로 다음 날이다: 어느 쪽으로도 날짜가 밀리지 않아야 한다
      for (const tz of ['Asia/Seoul', 'UTC', 'America/Los_Angeles', 'America/New_York', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        const items = companionItems('00:00', '00:30', '18:00', '23:55');
        assert.deepEqual(
          items.map(notificationTagOf),
          [`sh-watch-${DATE}-00:30`, TAG_1800, `sh-watch-${DATE}-23:55`],
          tz,
        );
      }
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
    // 환자 기기의 알림은 예약 id 그대로다. 마감 지남(RETURN_PASSED)만 환자 마감 알림 태그(sh-back)를 준다(아래 sh-back 묶음)
    assert.ok(ITEMS.length >= 4);
    for (const item of ITEMS.filter((i) => i.kind !== NOTIFY_KIND.RETURN_PASSED)) assert.equal(notificationTagOf(item), item.id, item.kind);
    // 시각을 읽을 수 없는 보호자 항목은 예약 id 로 둔다(던지지 않는다)
    const [item] = companionItems('06:00', '18:00');
    for (const broken of [{ ...item, at: 'not-a-date' }, { ...item, at: undefined }, { ...item, time: '25:00' }]) {
      assert.equal(notificationTagOf(broken), item.id);
      assert.equal(notificationTagOf(broken, { watchTagPart: PART_A }), item.id);
    }
  });

  test('notificationTagOf: 구분 값(watchTagPart)을 주면 보호자 마감 지남의 tag 끝에 붙고, 형식이 틀리면 옛 모양이다', () => {
    const [item] = companionItems('06:00', '18:00');
    assert.equal(PART_A, '148b919b');
    assert.equal(notificationTagOf(item, { watchTagPart: PART_A }), `sh-watch-${DATE}-18:00-148b919b`);
    assert.equal(notificationTagOf(item, { watchTagPart: PART_B }), TAG_1800_B);
    for (const part of [undefined, null, '', '148b919', '148b919b0', '148B919B', 'zzzzzzzz', 148, true, SUB_A]) {
      assert.equal(notificationTagOf(item, { watchTagPart: part }), TAG_1800, JSON.stringify(part));
    }
    for (const options of [undefined, null, {}, 0, 1, 'x']) assert.equal(notificationTagOf(item, options), TAG_1800, JSON.stringify(options));
    // 구분 값은 보호자 마감 지남에만 붙는다: 환자 마감 지남은 sh-back, 그 밖은 예약 id 그대로다
    for (const patientItem of ITEMS) {
      assert.equal(notificationTagOf(patientItem, { watchTagPart: PART_A }), notificationTagOf(patientItem), patientItem.kind);
      assert.ok(!notificationTagOf(patientItem, { watchTagPart: PART_A }).includes(PART_A), patientItem.kind);
    }
  });

  test('기기 tag 는 같은 구독 id 로 만든 서버 pushPayload 의 tag 와 같다(구분 값이 있을 때와 없을 때)', () => {
    // 서버와 기기의 이음매: 실제 pushPayload 가 만든 tag 를 예약 항목에서 만든 기기 tag 와 견준다.
    // 서버는 구독의 subId 를 받고(lib/server/watch/notify.js), 기기는 실행기가 구독 기록의 subId 를 줄여 넘긴다
    const companionItemAt = (date, time) =>
      planNotifications(null, {
        nowMs: Date.parse(`${date}T00:00:00+09:00`),
        companionDay: { date, patientReturn: [{ by: time }] },
      })[0];
    for (const [date, time] of [
      [DATE, '18:00'],
      [DATE, '23:55'],
      ['2026-12-31', '00:05'],
    ]) {
      const item = companionItemAt(date, time);
      assert.equal(item.kind, NOTIFY_KIND.COMPANION_RETURN_PASSED);
      for (const kind of [PUSH_KIND.OVERDUE, PUSH_KIND.CONFIRMED]) {
        for (const lang of ['ko', 'en', 'ja', 'zh']) {
          const where = `${kind} ${date} ${time} ${lang}`;
          for (const subId of [SUB_A, SUB_B, 'SUBidFixture_0123-abcd']) {
            const serverTag = JSON.parse(pushPayload(kind, { date, time, lang, subId })).tag;
            assert.match(serverTag, /-[0-9a-f]{8}$/, where);
            assert.equal(notificationTagOf(item, { watchTagPart: watchTagPart(subId) }), serverTag, where);
            assert.equal(watchNotificationTag(date, time, watchTagPart(subId)), serverTag, where);
          }
          // 구독 id 가 없는 쪽끼리도 같다(옛 모양)
          const plain = JSON.parse(pushPayload(kind, { date, time, lang })).tag;
          assert.equal(notificationTagOf(item), plain, where);
          assert.equal(watchNotificationTag(date, time), plain, where);
        }
      }
      // 구독 id 가 서로 다르면 기기 tag 와 서버 tag 가 다르다(기기 기록이 서버와 어긋난 동안은 두 줄이 된다)
      const moved = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date, time, lang: 'ko', subId: SUB_B })).tag;
      assert.notEqual(notificationTagOf(item, { watchTagPart: PART_A }), moved);
      assert.notEqual(notificationTagOf(item), moved);
    }
  });

  /** 기기 알림 환경. 구분 값을 넘기지 않으면 구독 기록이 없는 기기다(옛 모양 tag) */
  const deviceEnv = (registration, NotificationImpl, extra = {}) => ({
    store: fakeStore(),
    nav: fakeNav({ registration }),
    NotificationImpl,
    ...extra,
  });

  test('같은 tag 알림이 떠 있으면 기기 알림을 내지 않는다(서비스 워커 경로)', async () => {
    const [item] = companionItems('06:00', '18:00');
    // 같은 마감의 옛 모양 tag 알림이 알림 칸에 떠 있다(구독 기록이 없는 기기)
    const reg = fakeRegistration({ displayed: [{ tag: TAG_1800 }] });
    const { FakeNotification, made } = fakeNotification();
    const ok = await deliverToDevice(item, deviceEnv(reg, FakeNotification));
    assert.equal(ok, false);
    assert.deepEqual(reg.asked, [{ tag: TAG_1800 }]);
    assert.equal(reg.shown.length, 0, '보던 알림을 덮어 다시 울리지 않는다');
    assert.equal(made.length, 0, '생성자로도 내지 않는다');

    // 다른 마감과 기기 바뀜 알림만 떠 있으면 낸다
    const other = fakeRegistration({ displayed: [{ tag: `sh-watch-${DATE}-17:00` }, { tag: 'sh-watch-device' }] });
    const b = fakeNotification();
    assert.equal(await deliverToDevice(item, deviceEnv(other, b.FakeNotification)), true);
    assert.equal(other.shown.length, 1);
    assert.equal(other.shown[0].options.tag, TAG_1800);
    assert.deepEqual(other.shown[0].options.data, { url: '/g' });
    assert.equal(b.made.length, 0);
  });

  test('getNotifications 가 던지면 지금처럼 낸다', async () => {
    const [item] = companionItems('06:00', '18:00');
    const variants = {
      rejects: async () => {
        throw new Error('InvalidStateError');
      },
      throws: () => {
        throw new TypeError('not a function');
      },
      notArray: async () => undefined,
      missing: undefined,
    };
    for (const [name, getNotifications] of Object.entries(variants)) {
      const reg = fakeRegistration();
      if (getNotifications) reg.getNotifications = getNotifications;
      const { FakeNotification, made } = fakeNotification();
      const ok = await deliverToDevice(item, deviceEnv(reg, FakeNotification));
      assert.equal(ok, true, name);
      assert.equal(reg.shown.length, 1, name);
      assert.equal(reg.shown[0].options.tag, TAG_1800, name);
      assert.equal(made.length, 0, `${name}: 서비스 워커로 냈으니 생성자는 부르지 않는다`);
    }
  });

  test('getNotifications 가 tag 로 거르지 않고 다른 마감을 돌려줘도 정확히 같은 tag 만 떠 있는 것으로 본다', async () => {
    const [item] = companionItems('06:00', '18:00');
    const reg = fakeRegistration();
    const asked = [];
    reg.getNotifications = async (filter) => {
      asked.push(filter);
      return [{ tag: `sh-watch-${DATE}-17:00` }, { tag: 'sh-watch-device' }, { tag: `${TAG_1800}x` }];
    };
    const { FakeNotification } = fakeNotification();
    assert.equal(await deliverToDevice(item, deviceEnv(reg, FakeNotification)), true);
    assert.deepEqual(asked, [{ tag: TAG_1800 }]);
    assert.equal(reg.shown.length, 1);
    assert.equal(reg.shown[0].options.tag, TAG_1800);
  });

  test('환자 알림은 구분 값(watchTagPart)과 무관하게 예약 id tag 로 내고, 그 tag 가 떠 있을 때만 내지 않는다', async () => {
    // 환자 알림의 tag 는 예약 id 라 같은 tag 는 같은 알림(같은 날·종류·시각·시점)뿐이다. 내지 않아도 알림 칸의 내용은 같다
    const item = ITEMS.find((i) => i.kind === NOTIFY_KIND.RETURN);
    assert.ok(item);
    for (const part of [undefined, null, PART_A]) {
      const env = (registration) => ({
        store: fakeStore(),
        nav: fakeNav({ registration }),
        NotificationImpl: fakeNotification().FakeNotification,
        watchTagPart: part,
      });
      const same = fakeRegistration({ displayed: [{ tag: item.id }] });
      assert.equal(await deliverToDevice(item, env(same)), false, String(part));
      assert.deepEqual(same.asked, [{ tag: item.id }], String(part));
      assert.equal(same.shown.length, 0, String(part));
      // 다른 예약 id 나 같은 시각의 지켜보기 tag(옛 모양, 구분 값 붙은 것)가 떠 있으면 낸다
      const others = ITEMS.filter((i) => i.id !== item.id).map((i) => ({ tag: i.id }));
      const other = fakeRegistration({
        displayed: [...others, { tag: watchNotificationTag(DATE, item.time) }, { tag: watchNotificationTag(DATE, item.time, PART_A) }],
      });
      assert.equal(await deliverToDevice(item, env(other)), true, String(part));
      assert.equal(other.shown.length, 1, String(part));
      assert.equal(other.shown[0].options.tag, item.id, String(part));
    }
  });

  test('구분 값을 넘기지 않거나 형식이 틀리면 보호자 마감 지남을 옛 모양 tag 로 내고 떠 있는지 묻는다(운영 스위치가 꺼진 지금의 동작)', async () => {
    // 운영에는 구독 기록이 없어 실행기가 늘 구분 값 null 을 넘긴다. 그때의 tag 문자열과 떠 있는지 묻기가 예전과 같아야 한다
    const [item] = companionItems('06:00', '18:00');
    assert.equal(TAG_1800, 'sh-watch-2026-09-20-18:00');
    assert.notEqual(item.id, TAG_1800);
    for (const part of [undefined, null, '', 'yes', 1, true, '148b919', '148B919B', SUB_A]) {
      // 떠 있지 않으면 옛 모양 tag 로 낸다. 예약 id tag 로 내지 않는다
      const empty = fakeRegistration({ displayed: [{ tag: item.id }, { tag: `sh-watch-${DATE}-17:00` }] });
      const a = fakeNotification();
      const env = { store: fakeStore(), nav: fakeNav({ registration: empty }), NotificationImpl: a.FakeNotification };
      if (part !== undefined) env.watchTagPart = part;
      assert.equal(await deliverToDevice(item, env), true, String(part));
      assert.deepEqual(empty.asked, [{ tag: TAG_1800 }], String(part));
      assert.equal(empty.shown.length, 1, String(part));
      assert.equal(empty.shown[0].options.tag, TAG_1800, String(part));
      assert.deepEqual(empty.shown[0].options.data, { url: '/g' }, String(part));
      assert.deepEqual(Object.keys(empty.shown[0].options).sort(), ['body', 'data', 'icon', 'lang', 'tag'], String(part));
      assert.equal(a.made.length, 0, String(part));
      // 같은 옛 모양 tag 가 떠 있으면 내지 않는다
      const same = fakeRegistration({ displayed: [{ tag: TAG_1800 }] });
      const b = fakeNotification();
      const sameEnv = { store: fakeStore(), nav: fakeNav({ registration: same }), NotificationImpl: b.FakeNotification };
      if (part !== undefined) sameEnv.watchTagPart = part;
      assert.equal(await deliverToDevice(item, sameEnv), false, String(part));
      assert.deepEqual(same.asked, [{ tag: TAG_1800 }], String(part));
      assert.equal(same.shown.length + b.made.length, 0, String(part));
    }
    // 서비스 워커가 없어 생성자로 낼 때도 같은 tag 를 쓴다
    const c = fakeNotification();
    assert.equal(await deliverToDevice(item, { store: fakeStore(), nav: fakeNav({ registration: null }), NotificationImpl: c.FakeNotification }), true);
    assert.equal(c.made[0].options.tag, TAG_1800);
    const d = fakeNotification();
    assert.equal(await deliverToDevice(item, deviceEnv(null, d.FakeNotification, { watchTagPart: PART_A })), true);
    assert.equal(d.made[0].options.tag, TAG_1800_A);
  });

  test('구분 값을 주면 그 tag 로 내고, 같은 tag 가 떠 있으면 내지 않는다. 다른 구분 값이나 옛 모양의 같은 마감 알림이 떠 있으면 낸다', async () => {
    const [item] = companionItems('06:00', '18:00');
    const env = (registration, NotificationImpl) => deviceEnv(registration, NotificationImpl, { watchTagPart: PART_A });

    // 같은 환자의 서버 푸시(같은 구독 id 로 만든 tag)가 떠 있다: 다시 울리지 않는다
    const serverTag = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date: DATE, time: '18:00', lang: 'ko', subId: SUB_A })).tag;
    assert.equal(serverTag, TAG_1800_A);
    const same = fakeRegistration({ displayed: [{ tag: serverTag }] });
    const a = fakeNotification();
    assert.equal(await deliverToDevice(item, env(same, a.FakeNotification)), false);
    assert.deepEqual(same.asked, [{ tag: TAG_1800_A }]);
    assert.equal(same.shown.length + a.made.length, 0);

    // 다른 환자의 같은 분 마감 푸시(다른 구분 값), 옛 모양 tag, 예약 id, 다른 마감만 떠 있다: 건너뛰지 않고 자기 tag 로 낸다
    const otherTag = JSON.parse(pushPayload(PUSH_KIND.CONFIRMED, { date: DATE, time: '18:00', lang: 'ko', subId: SUB_B })).tag;
    assert.equal(otherTag, TAG_1800_B);
    const others = fakeRegistration({
      displayed: [{ tag: otherTag }, { tag: TAG_1800 }, { tag: item.id }, { tag: `sh-watch-${DATE}-17:00-${PART_A}` }, { tag: 'sh-watch-device' }],
    });
    const b = fakeNotification();
    assert.equal(await deliverToDevice(item, env(others, b.FakeNotification)), true);
    assert.deepEqual(others.asked, [{ tag: TAG_1800_A }]);
    assert.equal(others.shown.length, 1);
    assert.equal(others.shown[0].options.tag, TAG_1800_A, '다른 환자의 푸시 줄을 갈아 끼우지 않는다');
    assert.deepEqual(others.shown[0].options.data, { url: '/g' });
    assert.equal(b.made.length, 0);
    // 알림에 실리는 값은 그대로 허용 목록뿐이고 구독 id 원문은 없다
    assert.deepEqual(Object.keys(others.shown[0].options).sort(), ['body', 'data', 'icon', 'lang', 'tag']);
    assert.ok(!JSON.stringify(others.shown[0]).includes(SUB_A));

    // 구분 값이 없는 기기(구독 기록 없음)는 구분 값 붙은 푸시가 떠 있어도 건너뛰지 않는다(옛 모양 tag 와 겹치지 않는다)
    const tailed = fakeRegistration({ displayed: [{ tag: TAG_1800_A }, { tag: TAG_1800_B }] });
    const c = fakeNotification();
    assert.equal(await deliverToDevice(item, deviceEnv(tailed, c.FakeNotification)), true);
    assert.deepEqual(tailed.asked, [{ tag: TAG_1800 }]);
    assert.equal(tailed.shown[0].options.tag, TAG_1800);
  });

  test('지운 경로: sharedWatchTag 는 쓰이지 않고 mayShareWatchTag 는 없다', async () => {
    // 예전에는 실행기가 사본을 견주어(mayShareWatchTag) 서버 푸시와 같은 tag 를 쓸지 정했다. 이제 tag 가 구독마다 달라 그 판단이 없다
    assert.equal('mayShareWatchTag' in deviceModule, false);
    const [item] = companionItems('06:00', '18:00');
    for (const sharedWatchTag of [true, false]) {
      const reg = fakeRegistration({ displayed: [] });
      const env = { ...deviceEnv(reg, fakeNotification().FakeNotification), sharedWatchTag };
      assert.equal(await deliverToDevice(item, env), true, String(sharedWatchTag));
      assert.equal(reg.shown[0].options.tag, TAG_1800, String(sharedWatchTag));
      assert.deepEqual(reg.asked, [{ tag: TAG_1800 }], String(sharedWatchTag));
    }
    for (const file of ['../lib/notify/device.js', '../lib/notify/runtime.js', '../lib/notify/client.js']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      for (const gone of ['mayShareWatchTag', 'sharedWatchTag', 'copyHasWatchTag', 'copyWatchId']) {
        assert.ok(!source.includes(gone), `${file}: ${gone}`);
      }
    }
  });

  test('getNotifications 가 시간 한도 안에 답하지 않으면 떠 있지 않은 것으로 보고 내고, 타이머는 어느 쪽이든 지운다', async () => {
    assert.equal(TAG_CHECK_TIMEOUT_MS, 1000);
    const [item] = companionItems('06:00', '18:00');
    const env = (registration, timers) => ({ ...deviceEnv(registration, fakeNotification().FakeNotification), timers });

    // 끝나지 않는 답: 한도까지 기다렸다가 낸다
    const timers = fakeTimers();
    const stuck = fakeRegistration();
    stuck.getNotifications = () => new Promise(() => {});
    const result = deliverToDevice(item, env(stuck, timers));
    await flush();
    assert.deepEqual(
      [...timers.pending.values()].map((t) => t.delay),
      [TAG_CHECK_TIMEOUT_MS],
    );
    assert.equal(stuck.shown.length, 0, '한도 전에는 내지 않고 기다린다');
    timers.runAll();
    assert.equal(await result, true);
    assert.equal(stuck.shown.length, 1);
    assert.equal(stuck.shown[0].options.tag, TAG_1800);

    // 한도 안에 답하거나 던지면 타이머를 지운다
    const answers = [
      ['떠 있음', async () => [{ tag: TAG_1800 }], false],
      ['없음', async () => [], true],
      ['거절', async () => Promise.reject(new Error('InvalidStateError')), true],
    ];
    for (const [name, getNotifications, expected] of answers) {
      const t = fakeTimers();
      const reg = fakeRegistration();
      reg.getNotifications = getNotifications;
      assert.equal(await deliverToDevice(item, env(reg, t)), expected, name);
      assert.equal(t.pending.size, 0, name);
      assert.equal(t.cleared.length, 1, name);
    }
  });
});

describe('환자 마감 지남의 tag: 서버 환자 마감 알림과 한 줄 (환자 기기 푸시 계획 정한 값 20, Review Focus 4)', () => {
  const PASSED = ITEMS.find((i) => i.kind === NOTIFY_KIND.RETURN_PASSED);
  const BACK_1200 = `sh-back-${DATE}-12:00`;

  /** 실행기가 환자 기록을 보고 정한 sharedBackTag 를 넘긴 기기 알림 환경 */
  const backEnv = (registration, NotificationImpl, extra = {}) => ({
    store: fakeStore(),
    nav: fakeNav({ registration }),
    NotificationImpl,
    sharedBackTag: true,
    ...extra,
  });

  test('backNotificationTag 는 서버 pushPayload(PATIENT_REMINDER) 의 tag 와 같다', () => {
    for (const [date, time] of [
      [DATE, '18:00'],
      [DATE, '23:55'],
      ['2026-12-31', '00:05'],
    ]) {
      for (const lang of ['ko', 'en', 'ja', 'zh']) {
        const serverTag = JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, { date, time, lang })).tag;
        assert.equal(backNotificationTag(date, time), serverTag, `${date} ${time} ${lang}`);
      }
      // 같은 마감의 보호자 태그와는 다르다(환자 기기와 보호자 기기의 알림이 서로 갈아 끼우지 않는다)
      assert.notEqual(backNotificationTag(date, time), watchNotificationTag(date, time));
    }
    // 예약 항목에서 만든 tag 도 같은 마감의 서버 tag 와 같다
    assert.ok(PASSED);
    assert.equal(notificationTagOf(PASSED), JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, { date: DATE, time: '12:00', lang: 'ko' })).tag);
  });

  test('RETURN_PASSED 는 sharedBackTag 가 참일 때만 sh-back 태그로 내고, 같은 태그가 떠 있으면 내지 않는다', async () => {
    // 마감 시각에 온 서버 환자 마감 알림이 알림 칸에 떠 있다
    const reg = fakeRegistration({ displayed: [{ tag: BACK_1200 }] });
    const a = fakeNotification();
    assert.equal(await deliverToDevice(PASSED, backEnv(reg, a.FakeNotification)), false);
    assert.deepEqual(reg.asked, [{ tag: BACK_1200 }]);
    assert.equal(reg.shown.length, 0, '보던 알림을 덮어 다시 울리지 않는다');
    assert.equal(a.made.length, 0, '생성자로도 내지 않는다');

    // 다른 마감, 같은 시각의 보호자 태그, 이 알림의 예약 id 만 떠 있으면 sh-back 태그로 낸다
    const other = fakeRegistration({
      displayed: [{ tag: `sh-back-${DATE}-11:00` }, { tag: watchNotificationTag(DATE, '12:00') }, { tag: PASSED.id }],
    });
    const b = fakeNotification();
    assert.equal(await deliverToDevice(PASSED, backEnv(other, b.FakeNotification)), true);
    assert.deepEqual(other.asked, [{ tag: BACK_1200 }]);
    assert.equal(other.shown.length, 1);
    assert.equal(other.shown[0].options.tag, BACK_1200);
    assert.deepEqual(other.shown[0].options.data, { url: '/today' });
    assert.ok(!('renotify' in other.shown[0].options), '기기 알림도 renotify 를 싣지 않는다');
    assert.equal(b.made.length, 0);

    // 서비스 워커가 없어 생성자로 낼 때도 sh-back 태그다
    const c = fakeNotification();
    assert.equal(await deliverToDevice(PASSED, backEnv(null, c.FakeNotification)), true);
    assert.equal(c.made[0].options.tag, BACK_1200);

    // 보호자 구분 값(watchTagPart)은 환자 마감 지남에 쓰이지 않는다: sharedBackTag 없이 구분 값만 주면 예약 id 태그로 내고 묻지 않는다
    const watchOnly = fakeRegistration({ displayed: [{ tag: BACK_1200 }] });
    const d = fakeNotification();
    const part = watchTagPart('A'.repeat(22));
    assert.equal(await deliverToDevice(PASSED, backEnv(watchOnly, d.FakeNotification, { sharedBackTag: false, watchTagPart: part })), true);
    assert.deepEqual(watchOnly.asked, []);
    assert.equal(watchOnly.shown[0].options.tag, PASSED.id);
    // sharedBackTag 가 참이면 구분 값을 함께 줘도 sh-back 태그에 붙지 않는다
    const both = fakeRegistration({ displayed: [] });
    assert.equal(await deliverToDevice(PASSED, backEnv(both, fakeNotification().FakeNotification, { watchTagPart: part })), true);
    assert.equal(both.shown[0].options.tag, BACK_1200);

    // sharedBackTag 는 다른 종류에 쓰이지 않는다: 보호자 마감 지남은 늘 sh-watch 태그이고, 환자 60·30분 전 알림은 늘 예약 id 다
    const [companion] = planNotifications(null, { nowMs: kst('06:00'), companionDay: { date: DATE, patientReturn: [{ by: '12:00' }] } });
    const guardianReg = fakeRegistration({ displayed: [{ tag: companion.id }, { tag: BACK_1200 }] });
    assert.equal(await deliverToDevice(companion, backEnv(guardianReg, fakeNotification().FakeNotification)), true);
    assert.deepEqual(guardianReg.asked, [{ tag: watchNotificationTag(DATE, '12:00') }]);
    assert.equal(guardianReg.shown[0].options.tag, watchNotificationTag(DATE, '12:00'));
    for (const item of ITEMS.filter((i) => i.kind !== NOTIFY_KIND.RETURN_PASSED)) {
      const patientReg = fakeRegistration({ displayed: [{ tag: BACK_1200 }] });
      assert.equal(await deliverToDevice(item, backEnv(patientReg, fakeNotification().FakeNotification)), true, item.kind);
      assert.equal(patientReg.shown[0].options.tag, item.id, item.kind);
    }
  });

  test('RETURN_PASSED 는 sharedBackTag 가 거짓이면 예약 id 태그로 내고 떠 있는지 묻지 않는다', async () => {
    assert.notEqual(PASSED.id, BACK_1200);
    for (const sharedBackTag of [undefined, false, 'yes', 1]) {
      // 같은 마감의 서버 환자 마감 알림과 이 알림의 예약 id tag 가 모두 떠 있어도 낸다
      const reg = fakeRegistration({ displayed: [{ tag: BACK_1200 }, { tag: PASSED.id }] });
      const { FakeNotification, made } = fakeNotification();
      const env = { store: fakeStore(), nav: fakeNav({ registration: reg }), NotificationImpl: FakeNotification };
      if (sharedBackTag !== undefined) env.sharedBackTag = sharedBackTag;
      assert.equal(await deliverToDevice(PASSED, env), true, String(sharedBackTag));
      assert.deepEqual(reg.asked, [], String(sharedBackTag));
      assert.equal(reg.shown.length, 1, String(sharedBackTag));
      assert.equal(reg.shown[0].options.tag, PASSED.id, `${sharedBackTag}: 서버 환자 마감 알림을 갈아 끼우지 않는다`);
      assert.deepEqual(reg.shown[0].options.data, { url: '/today' }, String(sharedBackTag));
      assert.equal(made.length, 0, String(sharedBackTag));
    }
    // 서비스 워커가 없어 생성자로 낼 때도 같은 tag 를 쓴다
    const a = fakeNotification();
    assert.equal(await deliverToDevice(PASSED, { store: fakeStore(), nav: fakeNav({ registration: null }), NotificationImpl: a.FakeNotification }), true);
    assert.equal(a.made[0].options.tag, PASSED.id);
  });

  test('23:55 마감의 RETURN_PASSED 태그 날짜는 마감의 KST 날짜다(시간대와 무관)', () => {
    const outing = (id, departAt, returnBy) => ({ id, departAt, returnBy, returnPlace: 'LODGING', deadlineReason: 'RETURN_TIME', stops: [] });
    const dayPlan = { date: DATE, effective: {}, blocks: [], outings: [outing('o1', '00:10', '00:30'), outing('o2', '22:00', '23:55')], guardianOutings: [] };
    const prevTz = process.env.TZ;
    try {
      // 00:30 KST 는 UTC 로 전날, 23:55 KST 는 UTC+14 지역 시각으로 다음 날이다: 어느 쪽으로도 날짜가 밀리지 않아야 한다
      for (const tz of ['Asia/Seoul', 'UTC', 'America/Los_Angeles', 'America/New_York', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        const passed = planNotifications(dayPlan, { nowMs: kst('00:00') }).filter((i) => i.kind === NOTIFY_KIND.RETURN_PASSED);
        assert.deepEqual(passed.map(notificationTagOf), [`sh-back-${DATE}-00:30`, `sh-back-${DATE}-23:55`], tz);
        for (const item of passed) {
          assert.equal(notificationTagOf(item), JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, { date: DATE, time: item.time, lang: 'ko' })).tag, tz);
        }
      }
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
    // 시각을 읽을 수 없는 항목은 예약 id 로 둔다(던지지 않는다)
    for (const broken of [{ ...PASSED, at: 'not-a-date' }, { ...PASSED, at: undefined }, { ...PASSED, at: 42 }, { ...PASSED, time: '25:00' }, { ...PASSED, time: undefined }]) {
      assert.equal(notificationTagOf(broken), PASSED.id, JSON.stringify(broken));
    }
  });
});

describe('세션 유지 (createSessionUpkeep · attachSessionUpkeep)', () => {
  test('초점·보임은 1분에 한 번, 온라인 복귀는 바로 부른다', () => {
    let clock = 0;
    let calls = 0;
    const trigger = createSessionUpkeep({ refresh: () => (calls += 1), now: () => clock, lastRefreshAt: 0 });
    assert.equal(trigger('focus'), false, '셸이 방금 물었다');
    clock = 30_000;
    assert.equal(trigger('visible'), false);
    clock = 60_000;
    assert.equal(trigger('focus'), true);
    clock = 61_000;
    assert.equal(trigger('visible'), false);
    assert.equal(trigger('online'), true);
    assert.equal(calls, 2);
  });

  test('refresh 가 실패해도 던지지 않는다', async () => {
    const trigger = createSessionUpkeep({ refresh: () => Promise.reject(new Error('offline')) });
    assert.equal(trigger('focus'), true);
    const throwing = createSessionUpkeep({
      refresh: () => {
        throw new Error('x');
      },
    });
    assert.doesNotThrow(() => throwing('online'));
  });

  test('창 이벤트에 연결하고, 가려진 동안은 부르지 않으며, 해제하면 끊긴다', () => {
    const listeners = { win: new Map(), doc: new Map() };
    const add = (map) => (type, fn) => map.set(type, fn);
    const remove = (map) => (type) => map.delete(type);
    const doc = { visibilityState: 'visible', addEventListener: add(listeners.doc), removeEventListener: remove(listeners.doc) };
    const win = { document: doc, addEventListener: add(listeners.win), removeEventListener: remove(listeners.win) };
    const reasons = [];
    let visibleTicks = 0;
    const detach = attachSessionUpkeep(win, (r) => reasons.push(r), () => (visibleTicks += 1));

    listeners.win.get('focus')();
    listeners.doc.get('visibilitychange')();
    listeners.win.get('online')();
    doc.visibilityState = 'hidden';
    listeners.win.get('focus')();
    listeners.doc.get('visibilitychange')();
    assert.deepEqual(reasons, ['focus', 'visible', 'online']);
    assert.equal(visibleTicks, 1, '다시 보일 때 밀린 알림을 확인한다');

    detach();
    assert.equal(listeners.win.size + listeners.doc.size, 0);
  });
});

describe('서비스 워커 등록', () => {
  function fakeWindow(readyState) {
    const registered = [];
    const listeners = new Map();
    return {
      registered,
      listeners,
      document: { readyState },
      navigator: {
        serviceWorker: {
          register: async (url, options) => {
            registered.push({ url, options });
            return {};
          },
        },
      },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
    };
  }

  test('load 뒤에 /sw.js 를 사이트 전체 범위로 등록한다', () => {
    const win = fakeWindow('loading');
    registerServiceWorker(win);
    assert.equal(win.registered.length, 0);
    win.listeners.get('load')();
    assert.deepEqual(win.registered, [{ url: '/sw.js', options: { scope: '/' } }]);
  });

  test('이미 로드됐으면 바로 등록한다', () => {
    const win = fakeWindow('complete');
    registerServiceWorker(win);
    assert.equal(win.registered.length, 1);
  });

  test('서비스 워커를 지원하지 않으면 아무것도 하지 않는다', () => {
    assert.doesNotThrow(() => registerServiceWorker({ navigator: {}, document: { readyState: 'complete' } })());
  });

  test('등록 실패는 조용히 넘긴다', async () => {
    const win = fakeWindow('complete');
    win.navigator.serviceWorker.register = async () => {
      throw new Error('SecurityError');
    };
    assert.doesNotThrow(() => registerServiceWorker(win));
    await new Promise((r) => setImmediate(r));
  });
});

describe('알림 누름 목적지 (notificationClickPath)', () => {
  test("허용 목록('/today', '/g')만 그대로, 그 밖은 /today", () => {
    assert.equal(notificationClickPath({ url: '/g' }), '/g');
    assert.equal(notificationClickPath({ url: '/today' }), '/today');
    for (const data of [undefined, null, {}, { url: 42 }, { url: '/settings' }, { url: 'https://evil.example/g' }, { url: '//evil' }, { url: '/g?x=1' }]) {
      assert.equal(notificationClickPath(data), '/today', JSON.stringify(data));
    }
  });

  test('public/sw.js 의 NOTIFICATION_PATHS 와 같은 목록이다', () => {
    const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
    const match = source.match(/const NOTIFICATION_PATHS = (\[[^\]]*\])/);
    assert.ok(match, 'public/sw.js 에서 NOTIFICATION_PATHS 를 찾지 못했다');
    const swPaths = JSON.parse(match[1].replace(/'/g, '"'));
    assert.deepEqual(swPaths, [...NOTIFICATION_CLICK_PATHS], '두 목록(public/sw.js, lib/notify/device.js)은 함께 바꿔야 한다');
  });
});
