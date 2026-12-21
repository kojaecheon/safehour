// 알림 실행기 (AX-319 · docs/business-rules.md '알림과 카드', lib/notify/AGENTS.md)
//
// 앱이 열려 있는 동안 오늘 일정에서 예약을 만들고, 때가 되면 기기 알림(주입)과 앱 안 배너를 낸다.
//   - 예약은 저장소의 알림 예약(writeNotificationSchedule)에 남긴다. 보기 전용이면 남기지 못해도 알린다.
//   - 늦게 깨어나 여러 알림이 한꺼번에 밀렸으면 가장 최근 것 하나만 낸다. 목표 시각이 지난 알림은 내지 않는다.
//   - 일정이 바뀌면 다시 만들고, 날짜가 바뀌면 새 날짜의 일정으로 다시 만든다.
// 시각·타이머·저장소는 모두 주입한다.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { deliverToDevice } from '../lib/notify/device.js';
import { createNotifier } from '../lib/notify/runtime.js';
import { NOTIFY_ITEM_FIELDS, NOTIFY_KIND, planNotifications } from '../lib/notify/schedule.js';
import { createMemoryStorage, createStore } from '../lib/store/index.js';
import { PUSH_KIND, pushPayload } from '../lib/server/watch/text.js';
import { watchNotificationTag, watchTagPart } from '../src/guardian/watchTag.js';

const DATE = '2026-09-20';
const NEXT = '2026-09-21';
const kst = (time, date = DATE) => Date.parse(`${date}T${time}:00+09:00`);
const iso = (time, date = DATE) => new Date(kst(time, date)).toISOString();
const ACCOUNT = 'acct_0123456789abcdefXYZ';
const MIN = 60_000;

function plan(date, { returnBy = '18:00', departAt = '15:00', medication = [] } = {}) {
  return {
    date,
    coverage: 'RESTRICTED',
    dayState: 'TOGETHER',
    reasons: [],
    window: { start: '09:00', end: '21:00' },
    lodgingId: 'l1',
    transportMode: 'TAXI',
    effective: medication.length ? { medication: { value: { kind: 'SET', value: medication }, provenance: [] } } : {},
    blocks: [],
    outings: [
      {
        id: `${date}:P:outing-1`,
        departAt,
        returnBy,
        returnPlace: 'LODGING',
        deadlineReason: 'RETURN_TIME',
        latestDepartureAt: '17:10',
        slackMin: 10,
        walkTotalMin: 5,
        travelTotalMin: 20,
        plannedReturnAt: '17:40',
        stops: [],
      },
    ],
    guardianOutings: [],
    mealSlots: [],
    excluded: [],
    warnings: [],
    returnNow: false,
  };
}

/** 가짜 타이머 — 예약된 콜백을 직접 돌린다 */
function fakeTimers() {
  let seq = 0;
  const pending = new Map();
  return {
    pending,
    setTimeout(fn, delay) {
      seq += 1;
      pending.set(seq, { fn, delay });
      return seq;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    /** 가장 최근 타이머의 지연 */
    lastDelay() {
      return [...pending.values()].at(-1)?.delay ?? null;
    },
    runAll() {
      const list = [...pending.entries()];
      pending.clear();
      for (const [, { fn }] of list) fn();
    },
  };
}

let clock;
let store;
let timers;
let delivered;
let notifier;

function setup({ plans = { [DATE]: plan(DATE) }, session = true, fetchImpl } = {}) {
  clock = kst('06:00');
  store = createStore({ storage: createMemoryStorage(), now: () => clock, timers: null, ...(fetchImpl ? { fetchImpl } : {}) });
  if (session) {
    store.setSession({ authenticated: true, accountKey: ACCOUNT, expiresAt: new Date(clock + 48 * 60 * MIN).toISOString() });
    assert.equal(store.writeTripPlan({ engineVersion: 't', generatedAt: iso('05:00'), lang: 'ko', days: plans }).ok, true);
  }
  timers = fakeTimers();
  delivered = [];
  notifier = createNotifier({
    store,
    now: () => clock,
    timers,
    deliver: (item) => {
      delivered.push(item);
    },
  });
}

afterEach(() => notifier?.stop());

// 마감 지남(RETURN_PASSED)은 Task 3 이 따로 다룬다. 이 파일의 기존 단언은 60·30분 전 알림을 본다
const returnItems = (items) => items.filter((i) => i.kind === NOTIFY_KIND.RETURN);

describe('예약 만들기와 저장', () => {
  beforeEach(() => setup());

  test('시작하면 오늘 일정으로 예약을 만들고 저장소 알림 예약에 남긴다', () => {
    notifier.start();
    const items = notifier.getItems();
    assert.deepEqual(
      returnItems(items).map((i) => i.at),
      [iso('17:00'), iso('17:30')],
    );
    assert.deepEqual(store.readNotificationSchedule(), items);
  });

  test('같은 예약이면 다시 쓰지 않는다 (불필요한 저장·알림 없음)', () => {
    notifier.start();
    let writes = 0;
    const off = store.subscribe('notificationSchedule', () => {
      writes += 1;
    });
    notifier.refresh();
    notifier.refresh();
    off();
    assert.equal(writes, 0);
  });

  test('다음 알림까지 기다리되 한 번에 최대 1분만 기다린다 (백그라운드 타이머 지연 대비)', () => {
    notifier.start();
    assert.equal(timers.lastDelay(), MIN);
    clock = kst('16:59') + 30_000;
    notifier.refresh();
    assert.equal(timers.lastDelay(), 30_000);
  });

  test('일정이 바뀌면 예약을 다시 만든다', () => {
    notifier.start();
    store.writeTripPlan({ engineVersion: 't', generatedAt: iso('06:00'), lang: 'ko', days: { [DATE]: plan(DATE, { returnBy: '19:00', departAt: '16:00' }) } });
    assert.deepEqual(
      returnItems(notifier.getItems()).map((i) => i.at),
      [iso('18:00'), iso('18:30')],
    );
    assert.deepEqual(store.readNotificationSchedule(), notifier.getItems());
  });

  test('오늘 일정이 없으면 예약이 비고 알림도 없다', () => {
    setup({ plans: { [NEXT]: plan(NEXT) } });
    notifier.start();
    assert.deepEqual(notifier.getItems(), []);
    clock = kst('17:00');
    notifier.tick();
    assert.deepEqual(delivered, []);
  });
});

describe('알림 내기', () => {
  beforeEach(() => setup());

  test('때가 되면 기기 알림과 앱 안 배너를 낸다 — 한 번만', () => {
    notifier.start();
    let changes = 0;
    notifier.subscribe(() => {
      changes += 1;
    });
    clock = kst('16:59');
    timers.runAll();
    assert.deepEqual(delivered, []);
    assert.equal(notifier.getBanner(), null);

    clock = kst('17:00');
    timers.runAll();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].at, iso('17:00'));
    assert.equal(delivered[0].kind, NOTIFY_KIND.RETURN);
    assert.equal(notifier.getBanner()?.id, delivered[0].id);
    assert.ok(changes >= 1);

    notifier.tick();
    notifier.refresh();
    assert.equal(delivered.length, 1, '같은 알림을 다시 내지 않는다');
  });

  test('늦게 깨어나 밀린 알림이 여럿이면 가장 최근 것 하나만 낸다', () => {
    notifier.start();
    clock = kst('17:40');
    notifier.tick();
    assert.deepEqual(
      delivered.map((i) => i.at),
      [iso('17:30')],
    );
    clock = kst('17:41');
    notifier.tick();
    assert.equal(delivered.length, 1);
  });

  test('목표 시각이 지난 알림은 내지 않는다', () => {
    notifier.start();
    clock = kst('18:05');
    notifier.tick();
    assert.deepEqual(returnItems(delivered), []);
    assert.notEqual(notifier.getBanner()?.kind, NOTIFY_KIND.RETURN);
    // 마감 지남 알림은 마감(18:00) 뒤 60분 안이므로 늦게라도 한 번 낸다
    const passed = delivered.filter((i) => i.kind === NOTIFY_KIND.RETURN_PASSED);
    assert.equal(passed.length, 1);
    assert.equal(notifier.getBanner()?.id, passed[0].id);
    notifier.tick();
    notifier.refresh();
    assert.equal(delivered.filter((i) => i.kind === NOTIFY_KIND.RETURN_PASSED).length, 1);
  });

  test('배너는 닫을 수 있고, 목표 시각이 지나면 스스로 사라진다', () => {
    notifier.start();
    clock = kst('17:00');
    notifier.tick();
    assert.ok(notifier.getBanner());
    notifier.dismiss();
    assert.equal(notifier.getBanner(), null);

    clock = kst('17:30');
    notifier.tick();
    assert.equal(notifier.getBanner()?.at, iso('17:30'));
    clock = kst('18:00');
    notifier.tick();
    assert.notEqual(notifier.getBanner()?.kind, NOTIFY_KIND.RETURN);
  });

  test('기기 알림이 실패해도 배너와 다음 예약은 계속된다', () => {
    setup();
    const failing = createNotifier({
      store,
      now: () => clock,
      timers,
      deliver: () => {
        throw new Error('no permission');
      },
    });
    failing.start();
    clock = kst('17:00');
    assert.doesNotThrow(() => failing.tick());
    assert.equal(failing.getBanner()?.at, iso('17:00'));
    assert.ok(timers.pending.size >= 1);
    failing.stop();
  });

  test('보기 전용(오프라인)이어도 이 기기의 마지막 계정 사본으로 알린다 — 저장은 못 해도 된다', () => {
    store.setOnline(false);
    assert.equal(store.getStatus().readOnly, true);
    notifier.start();
    assert.equal(returnItems(notifier.getItems()).length, 2);
    clock = kst('17:30');
    notifier.tick();
    assert.equal(delivered.length, 1);
  });

  test('날짜가 바뀌면 새 날짜의 일정으로 다시 만든다', () => {
    setup({ plans: { [DATE]: plan(DATE), [NEXT]: plan(NEXT, { medication: [{ time: '09:00', atLodging: true }] }) } });
    notifier.start();
    clock = kst('00:05', NEXT);
    notifier.tick();
    assert.deepEqual(
      notifier.getItems().filter((i) => i.kind !== NOTIFY_KIND.RETURN_PASSED).map((i) => i.at),
      [iso('08:50', NEXT), iso('17:00', NEXT), iso('17:30', NEXT)],
    );
    clock = kst('08:50', NEXT);
    notifier.tick();
    assert.equal(delivered.at(-1).kind, NOTIFY_KIND.AT_LODGING);
  });

  test('멈추면 타이머와 구독을 정리한다', () => {
    notifier.start();
    notifier.stop();
    assert.equal(timers.pending.size, 0);
    store.writeTripPlan({ engineVersion: 't', generatedAt: iso('06:00'), lang: 'ko', days: { [DATE]: plan(DATE, { returnBy: '20:00', departAt: '16:00' }) } });
    assert.deepEqual(
      returnItems(notifier.getItems()).map((i) => i.at),
      [iso('17:00'), iso('17:30')],
      '멈춘 뒤에는 다시 만들지 않는다',
    );
  });

  test('start 는 여러 번 불러도 한 번만 시작한다', () => {
    notifier.start();
    notifier.start();
    assert.equal(timers.pending.size, 1);
  });
});

// ── 보호자 사본과 이미 낸 마감 지남 알림 ─────────────────────────────

const COMPANION = NOTIFY_KIND.COMPANION_RETURN_PASSED;
const companionItems = (items) => items.filter((i) => i.kind === COMPANION);

function copyOf(days, importedAt, expiresAt = iso('23:00', '2026-09-30')) {
  return { snapshot: { days }, importedAt, expiresAt };
}
const day = (date, ...bys) => ({ date, patientReturn: bys.map((by) => ({ by, placeName: '숙소', placeAddress: null })) });

/** 환자 일정 없이 보호자 사본만 있는 기기 */
function setupGuardian(copies, options = {}) {
  setup({ plans: { [NEXT]: plan(NEXT) }, ...options });
  for (const [id, copy] of Object.entries(copies)) assert.equal(store.writeGuardianCopy(id, copy).ok, true);
}

describe('보호자 사본 마감 알림', () => {
  test('가장 최근에 가져온 사본의 오늘 마감만 예약한다', () => {
    setupGuardian({
      old: copyOf([day(DATE, '15:00')], iso('05:00')),
      latest: copyOf([day(DATE, '17:00'), day(NEXT, '12:00')], iso('05:30')),
    });
    notifier.start();
    assert.deepEqual(
      companionItems(notifier.getItems()).map((i) => i.at),
      [iso('17:00')],
    );
  });

  test('최신 사본이 만료되어 사라지면 예약도 없다', () => {
    setupGuardian({ latest: copyOf([day(DATE, '17:00')], iso('05:30'), iso('07:00')) });
    notifier.start();
    assert.equal(companionItems(notifier.getItems()).length, 1);
    clock = kst('07:00');
    notifier.refresh();
    assert.deepEqual(companionItems(notifier.getItems()), []);
  });

  test('KST 가 아닌 시간대에서도 KST 날짜의 사본 하루만 쓴다', () => {
    const prevTz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      setupGuardian({ latest: copyOf([day(DATE, '17:00'), day(NEXT, '12:00')], iso('05:30')) });
      clock = Date.parse('2026-09-20T15:30:00Z'); // KST 2026-09-21 00:30
      notifier.start();
      assert.deepEqual(
        companionItems(notifier.getItems()).map((i) => i.at),
        [iso('12:00', NEXT)],
      );
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
    }
  });

  test('마감 뒤 60분 안에 시작하면 한 번 내고 기억한다', () => {
    setupGuardian({ latest: copyOf([day(DATE, '17:00')], iso('05:30')) });
    const marks = [];
    const wrapped = {
      ...store,
      markOverdueNotified: (date, id) => {
        marks.push([date, id]);
        return store.markOverdueNotified(date, id);
      },
    };
    notifier = createNotifier({ store: wrapped, now: () => clock, timers, deliver: (item) => delivered.push(item) });
    clock = kst('17:20');
    notifier.start();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].kind, COMPANION);
    assert.equal(notifier.getBanner()?.id, delivered[0].id);
    assert.deepEqual(marks, [[DATE, delivered[0].id]]);
    assert.deepEqual(store.readOverdueSeen(DATE).notified, [delivered[0].id]);
    notifier.stop();

    const again = createNotifier({ store, now: () => clock, timers, deliver: (item) => delivered.push(item) });
    again.start();
    assert.equal(delivered.length, 1, '다시 열어도 이미 낸 알림은 내지 않는다');
    assert.deepEqual(companionItems(again.getItems()), []);
    again.stop();
  });

  test('마감 지남 알림이 한꺼번에 밀리면 하나만 내고, 밀린 것까지 모두 기억한다', () => {
    setupGuardian({ latest: copyOf([day(DATE, '17:00', '17:10')], iso('05:30')) });
    clock = kst('17:20');
    notifier.start();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].at, iso('17:10'));
    const ids = companionItems(
      planNotifications(null, { nowMs: clock, companionDay: day(DATE, '17:00', '17:10') }),
    ).map((i) => i.id);
    assert.equal(ids.length, 2);
    assert.deepEqual([...store.readOverdueSeen(DATE).notified].sort(), [...ids].sort());
    notifier.stop();

    const again = createNotifier({ store, now: () => clock, timers, deliver: (item) => delivered.push(item) });
    again.start();
    assert.equal(delivered.length, 1, '다시 열어도 밀렸던 앞 알림이 늦게 나오지 않는다');
    again.stop();
  });

  test('마감 뒤 60분이 지났으면 내지 않는다', () => {
    setupGuardian({ latest: copyOf([day(DATE, '17:00')], iso('05:30')) });
    clock = kst('18:01');
    notifier.start();
    assert.deepEqual(delivered, []);
  });

  test('기억 쓰기가 실패해도 같은 실행 안에서는 한 번만 낸다', () => {
    setupGuardian({ latest: copyOf([day(DATE, '17:00')], iso('05:30')) });
    notifier = createNotifier({
      store: { ...store, markOverdueNotified: () => ({ ok: false }) },
      now: () => clock,
      timers,
      deliver: (item) => delivered.push(item),
    });
    clock = kst('17:05');
    notifier.start();
    notifier.tick();
    notifier.refresh();
    clock = kst('17:10');
    notifier.tick();
    notifier.refresh();
    assert.equal(delivered.length, 1);
  });

  test('guardianCopies 가 바뀌면 다시 예약한다', () => {
    setupGuardian({});
    notifier.start();
    assert.deepEqual(companionItems(notifier.getItems()), []);
    assert.equal(store.writeGuardianCopy('latest', copyOf([day(DATE, '17:00')], iso('05:30'))).ok, true);
    assert.deepEqual(
      companionItems(notifier.getItems()).map((i) => i.at),
      [iso('17:00')],
    );
  });
});

// ── 서버 푸시와 같은 마감 (결정 15 그대로, 계획 A-3 다르게 정한 것 17, 보호자 마감 tag 의 구분 값) ─────────────────────────────

describe('서버 푸시와 겹치는 마감의 기기 알림', () => {
  /** 구분 값 없는 옛 모양 tag. 구독 기록이 없는 기기(운영 스위치가 꺼진 지금의 모든 기기)가 쓴다 */
  const TAG_1800 = `sh-watch-${DATE}-18:00`;
  const W_A = 'A'.repeat(22);
  const W_B = 'B'.repeat(22);
  /** 이 계정 구독 기록의 구독 id. 지켜보기마다 다르고, 다시 구독하면 서버가 새로 준다 */
  const S_A = 'a'.repeat(22);
  const S_B = 'b'.repeat(22);
  const S_NEW = 'n'.repeat(22);
  const PART_A = watchTagPart(S_A);
  /** 서버가 그 구독으로 보내는 푸시의 tag. 실제 pushPayload 로 만든다(lib/server/watch/text.js) */
  const serverTag = (subId, time = '18:00', kind = PUSH_KIND.OVERDUE) =>
    JSON.parse(pushPayload(kind, { date: DATE, time, lang: 'ko', subId })).tag;
  const TAG_A = serverTag(S_A);
  const TAG_B = serverTag(S_B);

  /**
   * 실행기에 실제 deliverToDevice 를 물린다. 알림 칸(shade)은 브라우저처럼 tag 하나에 알림 하나다:
   * 같은 tag 로 내면 갈아 끼운다. displayed 는 처음부터 떠 있는 알림이고, serverPush 는 서버 푸시가 도착한 것을 흉내 낸다
   */
  function deviceDeliver(displayed = []) {
    const shade = new Map(displayed.map((n) => [n.tag, n.from ?? 'server']));
    const shown = [];
    const asked = [];
    const pending = [];
    const options = [];
    const registration = {
      active: { state: 'activated' },
      getNotifications: async ({ tag } = {}) => {
        asked.push(tag);
        return shade.has(tag) ? [{ tag }] : [];
      },
      showNotification: async (title, opts) => {
        shown.push({ title, options: opts });
        shade.set(opts.tag, 'device');
      },
    };
    function NoConstructor() {
      throw new Error('서비스 워커 경로에서는 생성자를 부르지 않는다');
    }
    NoConstructor.permission = 'granted';
    const env = {
      store: { readPrefs: () => ({ notifications: true }), readLang: () => 'ko' },
      nav: { language: 'ko', serviceWorker: { getRegistration: async () => registration } },
      NotificationImpl: NoConstructor,
      win: null,
    };
    // 실행기가 넘긴 옵션(구분 값 watchTagPart)을 그대로 deliverToDevice 에 준다(lib/notify/client.js 와 같다)
    const deliver = (item, opts) => {
      delivered.push(item);
      options.push(opts);
      const result = deliverToDevice(item, { ...env, ...opts });
      pending.push(result);
      return result;
    };
    return {
      deliver,
      shade,
      shown,
      asked,
      options,
      settle: () => Promise.all(pending),
      serverPush: (tag, from) => shade.set(tag, from),
    };
  }

  /** watchId 를 주면 스냅샷 끝에 붙는다(src/guardian/snapshot.js) */
  function copyWith(days, importedAt, watchId = null) {
    const copy = copyOf(days, importedAt);
    return watchId ? { ...copy, snapshot: { ...copy.snapshot, watchId } } : copy;
  }

  /** 이 계정 구독 기록 항목 하나 (모양은 lib/store/guardianPush.js) */
  const subOfWatch = (watchId, subId) => ({ watchId, subId, lang: 'ko', endpointHash: 'h'.repeat(43), vapidKey: `B${'A'.repeat(86)}` });

  /** 이 계정의 구독 기록을 쓴다. status 는 마지막 상태 조회다(없으면 빈 목록) */
  function writeSubs(subs, status = []) {
    assert.equal(store.writeGuardianPush({ subs, status, gone: [] }).ok, true);
    assert.deepEqual(
      store.readGuardianPush().subs.map((sub) => sub.subId),
      subs.map((sub) => sub.subId),
    );
  }

  test('운영 스위치가 꺼진 기기(구독 기록 없음, 사본에 watchId 없음): tag 문자열, 떠 있는지 묻기, 예약, 늦은 알림 창, 배너가 예전과 같다', async () => {
    // 운영에는 등록과 구독이 503 이라 사본에 watchId 가 없고 구독 기록이 없다. 그 상태의 기기 알림이 이 변경 전과 같아야 한다.
    // 실행기 안쪽 값이 아니라 밖에서 보이는 것(알림 칸의 tag, 떠 있는지 묻기, 예약, 배너, 낸 알림 기억)만 본다
    const companionDay = { date: DATE, patientReturn: [{ by: '17:00' }, { by: '18:00' }] };

    // 마감 시각에 앱이 열려 있다: 옛 모양 tag 로 내고 떠 있는지 묻는다
    setupGuardian({
      latest: copyOf([day(DATE, '17:00', '18:00')], iso('05:30')),
      older: copyOf([day(DATE, '18:00')], iso('05:00')),
    });
    assert.equal(store.readGuardianPush(), null);
    let device = deviceDeliver([]);
    notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
    notifier.start();
    assert.deepEqual(notifier.getItems(), planNotifications(null, { nowMs: kst('06:00'), companionDay }));
    assert.deepEqual(store.readNotificationSchedule(), notifier.getItems());
    clock = kst('17:00');
    notifier.tick();
    clock = kst('18:00');
    notifier.tick();
    assert.deepEqual(await device.settle(), [true, true]);
    assert.deepEqual(device.asked, ['sh-watch-2026-09-20-17:00', 'sh-watch-2026-09-20-18:00']);
    assert.deepEqual(
      device.shown.map((n) => n.options.tag),
      ['sh-watch-2026-09-20-17:00', 'sh-watch-2026-09-20-18:00'],
    );
    for (const { options } of device.shown) {
      assert.deepEqual(Object.keys(options).sort(), ['body', 'data', 'icon', 'lang', 'tag']);
      assert.deepEqual(options.data, { url: '/g' });
    }
    assert.equal(notifier.getBanner()?.time, '18:00');
    assert.deepEqual([...store.readOverdueSeen(DATE).notified].sort(), delivered.map((i) => i.id).sort());
    notifier.stop();

    // 같은 옛 모양 tag 알림이 떠 있는 채 18:15 에 앱을 열면 다시 울리지 않고, 배너와 기억은 그대로다
    setupGuardian({ latest: copyOf([day(DATE, '18:00')], iso('05:30')) });
    device = deviceDeliver([{ tag: 'sh-watch-2026-09-20-18:00' }]);
    notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
    clock = kst('18:15');
    notifier.start();
    assert.deepEqual(await device.settle(), [false]);
    assert.deepEqual(device.asked, ['sh-watch-2026-09-20-18:00']);
    assert.equal(device.shown.length, 0);
    assert.equal(delivered.length, 1, '실행기는 그대로 내려 했다(예약은 바뀌지 않는다)');
    assert.equal(notifier.getBanner()?.id, delivered[0].id, '앱 안 배너는 그대로 보인다');
    assert.deepEqual(store.readOverdueSeen(DATE).notified, [delivered[0].id]);
    notifier.stop();

    // 늦은 알림 창: 마감 뒤 60분 전까지는 내고, 60분이 되면 내지 않는다(returnPassedGraceMin)
    for (const [time, count] of [
      ['18:59', 1],
      ['19:00', 0],
      ['19:01', 0],
    ]) {
      setupGuardian({ latest: copyOf([day(DATE, '18:00')], iso('05:30')) });
      device = deviceDeliver([]);
      notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
      clock = kst(time);
      notifier.start();
      await device.settle();
      assert.equal(device.shown.length, count, time);
      if (count === 1) assert.equal(device.shown[0].options.tag, 'sh-watch-2026-09-20-18:00', time);
      notifier.stop();
    }
  });

  test('운영 스위치가 꺼진 기기에서는 구독 기록을 읽지 않고 구분 값 null 을 넘긴다', () => {
    setupGuardian({ latest: copyOf([day(DATE, '18:00')], iso('05:30')) });
    let reads = 0;
    const counting = {
      ...store,
      readGuardianPush: () => {
        reads += 1;
        return store.readGuardianPush();
      },
    };
    const passed = [];
    notifier = createNotifier({
      store: counting,
      now: () => clock,
      timers,
      deliver: (item, opts) => {
        delivered.push(item);
        passed.push(opts);
      },
    });
    clock = kst('18:15');
    notifier.start();
    assert.deepEqual(passed, [{ watchTagPart: null }]);
    assert.equal(reads, 0, '사본에 watchId 가 없으면 구독 기록을 읽지 않는다');
  });

  test('서버 푸시를 누른 뒤 18:15에 앱을 열면 늦은 기기 알림을 낸다(결정 15)', async () => {
    setupGuardian({ latest: copyWith([day(DATE, '18:00')], iso('05:30'), W_A) });
    writeSubs([subOfWatch(W_A, S_A)]);
    // 18:10 에 온 서버 푸시를 보호자가 눌러 알림 칸에서 닫혔다
    const device = deviceDeliver([]);
    notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
    clock = kst('18:15');
    notifier.start();
    assert.deepEqual(await device.settle(), [true]);
    assert.deepEqual(device.options, [{ watchTagPart: PART_A }]);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].kind, COMPANION);
    assert.equal(device.shown.length, 1);
    assert.equal(device.shown[0].options.tag, TAG_A, '그 구독의 서버 푸시와 같은 tag 라 알림 칸에는 한 줄이다');
    assert.deepEqual(device.shown[0].options.data, { url: '/g' });
    assert.equal(notifier.getBanner()?.id, delivered[0].id);
  });

  test('같은 환자의 서버 푸시가 알림 칸에 떠 있는 채 18:15에 앱을 열면 다시 울리지 않고, 배너와 기억은 그대로다', async () => {
    // 마감 지남 푸시와 그것을 갈아 끼운 복귀 확인 푸시는 같은 구독이면 tag 가 같다
    assert.equal(serverTag(S_A, '18:00', PUSH_KIND.CONFIRMED), TAG_A);
    setupGuardian({ latest: copyWith([day(DATE, '18:00')], iso('05:30'), W_A) });
    writeSubs([subOfWatch(W_A, S_A)]);
    const device = deviceDeliver([{ tag: TAG_A }]);
    notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
    clock = kst('18:15');
    notifier.start();
    assert.deepEqual(await device.settle(), [false]);
    assert.deepEqual(device.options, [{ watchTagPart: PART_A }]);
    assert.deepEqual(device.asked, [TAG_A]);
    assert.equal(device.shown.length, 0);
    assert.equal(delivered.length, 1, '실행기는 그대로 내려 했다(예약은 바뀌지 않는다)');
    assert.equal(notifier.getBanner()?.id, delivered[0].id, '앱 안 배너는 그대로 보인다');
    assert.deepEqual(store.readOverdueSeen(DATE).notified, [delivered[0].id]);
  });

  test('앱이 열린 채 18:00에 낸 기기 알림은 다른 환자의 18:10 마감 지남, 18:20 복귀 확인 푸시와 서로 갈아 끼우지 않는다', async () => {
    for (const [name, watchA, subs, ownTag] of [
      ['A 도 구독', W_A, [subOfWatch(W_A, S_A), subOfWatch(W_B, S_B)], TAG_A],
      ['A 사본에 watchId 없음', null, [subOfWatch(W_B, S_B)], TAG_1800],
      ['A 는 구독하지 않음', W_A, [subOfWatch(W_B, S_B)], TAG_1800],
    ]) {
      // 가장 최근 사본 A 가 기기 알림을 만든다. 옛 사본 B 의 환자는 서버 푸시를 받는다
      setupGuardian({
        a: copyWith([day(DATE, '18:00')], iso('05:30'), watchA),
        b: copyWith([day(DATE, '18:00')], iso('05:00'), W_B),
      });
      writeSubs(subs);
      const device = deviceDeliver([]);
      notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
      clock = kst('17:59');
      notifier.start();
      clock = kst('18:00');
      notifier.tick();
      assert.deepEqual(await device.settle(), [true], name);
      assert.deepEqual(device.asked, [ownTag], name);
      assert.equal(device.shown[0].options.tag, ownTag, name);
      // B 의 서버 푸시가 B 구독의 tag 로 오고, B 가 '돌아왔어요'를 눌러 확인 푸시로 갈아 끼운다
      device.serverPush(TAG_B, 'B 마감 지남');
      device.serverPush(serverTag(S_B, '18:00', PUSH_KIND.CONFIRMED), 'B 복귀 확인');
      assert.deepEqual(
        [...device.shade.entries()],
        [
          [ownTag, 'device'],
          [TAG_B, 'B 복귀 확인'],
        ],
        `${name}: A 의 마감 지남이 알림 칸에 남는다. 'B 복귀 확인'이 A 의 알림 자리에 들어가지 않는다`,
      );
      notifier.stop();
    }
  });

  test('같은 환자의 18:00 기기 알림은 그 환자의 18:10 서버 푸시와 18:20 복귀 확인 푸시가 갈아 끼워 알림 칸에 한 줄이다', async () => {
    for (const [name, watchB] of [
      ['옛 사본에 watchId 없음', null],
      ['옛 사본도 같은 watchId', W_A],
    ]) {
      setupGuardian({
        a: copyWith([day(DATE, '18:00')], iso('05:30'), W_A),
        b: copyWith([day(DATE, '18:00')], iso('05:00'), watchB),
      });
      writeSubs([subOfWatch(W_A, S_A)]);
      const device = deviceDeliver([]);
      notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
      clock = kst('17:59');
      notifier.start();
      clock = kst('18:00');
      notifier.tick();
      assert.deepEqual(await device.settle(), [true], name);
      assert.deepEqual(device.options, [{ watchTagPart: PART_A }], name);
      assert.equal(device.shown[0].options.tag, TAG_A, name);
      device.serverPush(serverTag(S_A, '18:00', PUSH_KIND.OVERDUE), 'A 마감 지남');
      assert.deepEqual([...device.shade.entries()], [[TAG_A, 'A 마감 지남']], name);
      device.serverPush(serverTag(S_A, '18:00', PUSH_KIND.CONFIRMED), 'A 복귀 확인');
      assert.deepEqual([...device.shade.entries()], [[TAG_A, 'A 복귀 확인']], name);
      notifier.stop();
    }
  });

  test('다른 구분 값의 같은 마감 푸시가 떠 있어도 18:15 늦은 기기 알림을 건너뛰지 않고 자기 tag 로 낸다', async () => {
    const TAG_OTHER = serverTag(S_NEW);
    const moved = [{ watchId: W_A, date: DATE, confirmed: [], muted: false, active: false, atMs: kst('17:00') }];
    for (const [name, watchA, subs, status, displayed, ownTag] of [
      ['다른 환자 B 의 푸시, A 도 구독', W_A, [subOfWatch(W_A, S_A), subOfWatch(W_B, S_B)], [], [{ tag: TAG_B, from: 'B 복귀 확인' }], TAG_A],
      ['다른 환자 B 의 푸시, A 사본에 watchId 없음', null, [subOfWatch(W_B, S_B)], [], [{ tag: TAG_B, from: 'B 복귀 확인' }], TAG_1800],
      ['다른 환자 B 의 푸시, A 는 구독하지 않음', W_A, [subOfWatch(W_B, S_B)], [], [{ tag: TAG_B, from: 'B 복귀 확인' }], TAG_1800],
      // 기기 기록의 구독 id 가 서버의 지금 구독과 어긋난 경우(MOVED 로 보이는 기록, 같은 기기의 다른 계정이 같은 환자를 구독):
      // 같은 환자의 푸시여도 tag 가 달라 합쳐지지 않고 두 줄이 된다(알림이 늘어나는 방향, 받아들인 틈)
      ['같은 환자 A 의 다른 구독(MOVED 기록)', W_A, [subOfWatch(W_A, S_A)], moved, [{ tag: TAG_OTHER, from: 'A 의 다른 구독' }], TAG_A],
    ]) {
      setupGuardian({
        a: copyWith([day(DATE, '18:00')], iso('05:30'), watchA),
        b: copyWith([day(DATE, '18:00')], iso('05:00'), W_B),
      });
      writeSubs(subs, status);
      const device = deviceDeliver(displayed);
      notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
      clock = kst('18:15');
      notifier.start();
      assert.deepEqual(await device.settle(), [true], name);
      assert.deepEqual(device.asked, [ownTag], name);
      assert.equal(delivered.length, 1, name);
      assert.equal(delivered[0].kind, COMPANION, name);
      assert.equal(device.shown.length, 1, name);
      assert.equal(device.shown[0].options.tag, ownTag, name);
      assert.deepEqual(device.shown[0].options.data, { url: '/g' }, name);
      assert.deepEqual(
        [...device.shade.entries()],
        [
          [displayed[0].tag, displayed[0].from],
          [ownTag, 'device'],
        ],
        `${name}: 떠 있던 푸시를 갈아 끼우지 않는다`,
      );
      notifier.stop();
    }
  });

  test('자기 환자의 서버 푸시가 떠 있으면 다른 사본이 어떻든 18:15 늦은 기기 알림을 건너뛴다', async () => {
    // 예전에는 다른 환자 사본에 같은 날짜·시각 마감이 있으면 예약 id tag 로 한 번 더 울렸다. tag 가 구독마다 달라져 한 환자일 때와 같다
    for (const [name, b] of [
      ['다른 환자의 같은 시각', copyWith([day(DATE, '18:00')], iso('05:00'), W_B)],
      ['다른 환자의 다른 시각', copyWith([day(DATE, '17:00')], iso('05:00'), W_B)],
      ['같은 watchId', copyWith([day(DATE, '18:00')], iso('05:00'), W_A)],
      ['옛 사본에 watchId 없음', copyWith([day(DATE, '18:00')], iso('05:00'))],
    ]) {
      setupGuardian({ a: copyWith([day(DATE, '18:00')], iso('05:30'), W_A), b });
      writeSubs([subOfWatch(W_A, S_A), subOfWatch(W_B, S_B)]);
      const device = deviceDeliver([
        { tag: TAG_A, from: 'A 마감 지남' },
        { tag: TAG_B, from: 'B 마감 지남' },
      ]);
      notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
      clock = kst('18:15');
      notifier.start();
      assert.deepEqual(await device.settle(), [false], name);
      assert.deepEqual(device.options, [{ watchTagPart: PART_A }], name);
      assert.deepEqual(device.asked, [TAG_A], name);
      assert.equal(device.shown.length, 0, name);
      assert.equal(notifier.getBanner()?.id, delivered[0].id, `${name}: 앱 안 배너는 그대로 보인다`);
      notifier.stop();
    }
  });

  test('낼 때 가장 최근 사본이 바뀌어도 예약을 만든 사본의 watchId 로 구분 값을 고른다', async () => {
    // 18:00:30 에 새 사본 B 를 가져오면 refresh 가 다시 만들기 전에 A 로 만든 18:00 알림을 먼저 낸다
    for (const [name, watchA, watchB, part] of [
      ['출처 A 는 watchId 없음, 새 사본 B 는 구독 있음', null, W_B, null],
      ['출처 A 는 구독 있음, 새 사본 B 는 watchId 없음', W_A, null, PART_A],
      ['둘 다 구독 있음', W_A, W_B, PART_A],
    ]) {
      setupGuardian({ a: copyWith([day(DATE, '18:00')], iso('05:30'), watchA) });
      writeSubs([subOfWatch(W_A, S_A), subOfWatch(W_B, S_B)]);
      const device = deviceDeliver([]);
      notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
      clock = kst('17:59');
      notifier.start();
      clock = kst('18:00') + 30_000;
      assert.equal(store.writeGuardianCopy('b', copyWith([day(DATE, '18:00')], iso('18:00'), watchB)).ok, true);
      assert.equal(store.readGuardianCopies()[0].id, 'b', '낼 때의 가장 최근 사본은 B 다');
      assert.deepEqual(await device.settle(), [true], name);
      assert.deepEqual(device.options, [{ watchTagPart: part }], name);
      assert.equal(device.shown[0].options.tag, part === null ? TAG_1800 : TAG_A, name);
      assert.notEqual(device.shown[0].options.tag, TAG_B, `${name}: 새 사본 B 의 구독으로 고르지 않는다`);
      assert.equal(delivered.length, 1, `${name}: B 로 다시 만든 같은 마감은 다시 내지 않는다`);
      notifier.stop();
    }
  });

  test('구독 기록의 subId 가 바뀌면(다시 POST) 그 뒤에 낸 기기 알림 tag 는 새 subId 를 따른다: 구분 값은 낼 때 읽는다', async () => {
    // 저장소가 옛 subId 의 해지를 보낸다(쓰기 불변식). 서버는 지금 구독의 subId 가 아니면 404 다
    const fetched = [];
    const fetchImpl = async (path, init) => {
      fetched.push(`${init?.method} ${path}`);
      return new Response(JSON.stringify({ ok: false, errorCode: 'SAFEHOUR_WATCH_NOT_FOUND' }), { status: 404 });
    };
    setupGuardian({ a: copyWith([day(DATE, '17:00', '18:00')], iso('05:30'), W_A) }, { fetchImpl });
    writeSubs([subOfWatch(W_A, S_A)]);
    const device = deviceDeliver([]);
    notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
    notifier.start();
    clock = kst('17:00');
    notifier.tick();
    // 다시 맞추기·다시 켜기·다시 받기가 다시 POST 해 서버가 새 구독 id 를 줬고, 실행기가 기록을 고쳤다(lib/notify/guardianPush.js)
    const updated = store.updateGuardianPush((record) => ({
      ...record,
      subs: record.subs.map((sub) => (sub.watchId === W_A ? { ...sub, subId: S_NEW } : sub)),
    }));
    assert.equal(updated.ok, true);
    clock = kst('18:00');
    notifier.tick();
    assert.deepEqual(await device.settle(), [true, true]);
    assert.deepEqual(device.options, [{ watchTagPart: PART_A }, { watchTagPart: watchTagPart(S_NEW) }]);
    assert.deepEqual(
      device.shown.map((n) => n.options.tag),
      [serverTag(S_A, '17:00'), serverTag(S_NEW, '18:00')],
      '18:00 알림은 서버가 새 구독으로 보내는 푸시와 같은 tag 다',
    );
    // 저장소가 보낸 것은 옛 구독의 해지 하나뿐이다(보내기는 비동기라 몇 바퀴 양보하며 기다린다)
    for (let i = 0; i < 50 && fetched.length === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fetched, ['DELETE /api/watch/subscribe']);
  });

  test('보기 전용(세션 만료, 오프라인)에서도 구독 기록을 읽어 구분 값을 붙인다', async () => {
    for (const [name, makeReadOnly] of [
      ['세션 만료', () => store.setSession({ authenticated: false })],
      ['오프라인', () => store.setOnline(false)],
    ]) {
      setupGuardian({ a: copyWith([day(DATE, '17:00', '18:00')], iso('05:30'), W_A) });
      writeSubs([subOfWatch(W_A, S_A)]);
      makeReadOnly();
      assert.equal(store.getStatus().readOnly, true, name);
      assert.equal(store.getStatus().accountKey, ACCOUNT, name);
      assert.equal(store.writeGuardianPush({ subs: [], status: [], gone: [] }).ok, false, `${name}: 구독 기록 쓰기는 막힌다`);
      // 17:00 마감의 서버 푸시는 알림 칸에 떠 있고, 18:00 마감의 푸시는 아직 오지 않았다
      const device = deviceDeliver([{ tag: serverTag(S_A, '17:00') }]);
      notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
      notifier.start();
      clock = kst('17:00');
      notifier.tick();
      clock = kst('18:00');
      notifier.tick();
      assert.deepEqual(await device.settle(), [false, true], name);
      assert.deepEqual(device.options, [{ watchTagPart: PART_A }, { watchTagPart: PART_A }], name);
      assert.deepEqual(device.asked, [serverTag(S_A, '17:00'), TAG_A], name);
      assert.deepEqual(
        device.shown.map((n) => n.options.tag),
        [TAG_A],
        name,
      );
      notifier.stop();
    }
  });

  test('낼 때 구독 기록 읽기가 던지거나 기록이 깨졌으면 옛 모양 tag 로 내고 떠 있는지 묻는다. 낼 때 사본은 다시 읽지 않고, 환자 알림은 구독 기록을 읽지 않는다', async () => {
    let failing = false;
    let broken = null;
    const reads = { push: 0, copies: 0 };
    const flaky = (base) => ({
      ...base,
      readGuardianPush: () => {
        reads.push += 1;
        if (failing) throw new Error('읽기 실패');
        return broken === null ? base.readGuardianPush() : broken;
      },
      readGuardianCopies: () => {
        reads.copies += 1;
        return base.readGuardianCopies();
      },
    });

    setupGuardian({ a: copyWith([day(DATE, '18:00')], iso('05:30'), W_A) });
    writeSubs([subOfWatch(W_A, S_A)]);
    // 같은 환자의 서버 푸시가 떠 있다. 구분 값을 만들지 못하면 그 푸시와 합쳐지지 않아 두 줄이 된다(알림을 잃지 않는 쪽)
    const guardian = deviceDeliver([{ tag: TAG_A }]);
    notifier = createNotifier({ store: flaky(store), now: () => clock, timers, deliver: guardian.deliver });
    clock = kst('17:59');
    notifier.start();
    failing = true;
    reads.push = 0;
    reads.copies = 0;
    clock = kst('18:00');
    notifier.tick();
    assert.deepEqual(await guardian.settle(), [true]);
    assert.deepEqual(guardian.options, [{ watchTagPart: null }]);
    assert.deepEqual(guardian.asked, [TAG_1800]);
    assert.equal(guardian.shown[0].options.tag, TAG_1800);
    assert.equal(reads.push, 1, '보호자 마감 지남을 낼 때 한 번 읽는다');
    assert.equal(reads.copies, 0, '낼 때 사본을 다시 읽지 않는다(예약을 만든 사본의 watchId 를 기억해 둔다)');
    assert.equal(notifier.getBanner()?.id, delivered[0].id);
    notifier.stop();

    // 기록이 없거나 모양이 깨졌어도 던지지 않고 구분 값 없이 낸다
    failing = false;
    for (const record of [undefined, 'x', 42, {}, { subs: null }, { subs: 'x' }, { subs: [null] }, { subs: [{ watchId: W_A }] }, { subs: [{ watchId: W_A, subId: 'short' }] }]) {
      setupGuardian({ a: copyWith([day(DATE, '18:00')], iso('05:30'), W_A) });
      broken = record;
      const device = deviceDeliver([]);
      notifier = createNotifier({ store: flaky(store), now: () => clock, timers, deliver: device.deliver });
      clock = kst('18:15');
      notifier.start();
      assert.deepEqual(await device.settle(), [true], JSON.stringify(record));
      assert.deepEqual(device.options, [{ watchTagPart: null }], JSON.stringify(record));
      assert.equal(device.shown[0].options.tag, TAG_1800, JSON.stringify(record));
      notifier.stop();
    }
    broken = null;

    // 환자 기기: 복귀 마감 60·30분 전과 마감 지남 모두 구독 기록도 사본도 읽지 않고 낸다
    setup();
    const patient = deviceDeliver([]);
    notifier = createNotifier({ store: flaky(store), now: () => clock, timers, deliver: patient.deliver });
    notifier.start();
    failing = true;
    reads.push = 0;
    reads.copies = 0;
    for (const time of ['17:00', '17:30', '18:00']) {
      clock = kst(time);
      notifier.tick();
    }
    assert.deepEqual(await patient.settle(), [true, true, true]);
    assert.deepEqual(
      delivered.map((i) => i.kind),
      [NOTIFY_KIND.RETURN, NOTIFY_KIND.RETURN, NOTIFY_KIND.RETURN_PASSED],
    );
    // 마감 지남은 환자 마감 알림 태그 여부(sharedBackTag)를 넘긴다. 환자 기록이 없어 거짓이다(아래 sh-back 묶음)
    assert.deepEqual(patient.options, [{ watchTagPart: null }, { watchTagPart: null }, { sharedBackTag: false }]);
    assert.equal(reads.push, 0, '환자 알림을 낼 때는 구독 기록을 읽지 않는다');
    assert.equal(reads.copies, 0, '환자 알림을 낼 때는 사본을 읽지 않는다');
    // 세 알림은 한꺼번에 돈다. 예약 id 태그로 낸 마감 지남은 떠 있는지 묻지 않아 먼저 끝날 수 있어 순서는 보지 않는다
    assert.ok(!patient.asked.includes(delivered[2].id), '예약 id 태그로 낸 마감 지남은 떠 있는지 묻지 않는다');
    assert.deepEqual(
      patient.shown.map((s) => s.options.tag).sort(),
      delivered.map((i) => i.id).sort(),
    );
  });

  test('tag 와 구분 값, 구독 id 는 예약 항목, 저장한 예약, 배너, 낸 알림 기억에 들어가지 않는다', async () => {
    setupGuardian({ a: copyWith([day(DATE, '18:00')], iso('05:30'), W_A) });
    writeSubs([subOfWatch(W_A, S_A)]);
    const device = deviceDeliver([]);
    notifier = createNotifier({ store, now: () => clock, timers, deliver: device.deliver });
    notifier.start();
    const before = JSON.stringify([notifier.getItems(), store.readNotificationSchedule()]);
    assert.equal(notifier.getItems().length, 1);
    clock = kst('18:00');
    notifier.tick();
    assert.deepEqual(await device.settle(), [true]);
    assert.equal(device.shown[0].options.tag, TAG_A);
    const after = JSON.stringify([
      notifier.getItems(),
      store.readNotificationSchedule(),
      notifier.getBanner(),
      store.readOverdueSeen(DATE),
      delivered,
    ]);
    for (const secret of [S_A, PART_A, W_A, 'sh-watch']) {
      assert.ok(!before.includes(secret), `낼 때 전: ${secret}`);
      assert.ok(!after.includes(secret), `낸 뒤: ${secret}`);
    }
    for (const item of [...delivered, notifier.getBanner()]) {
      assert.deepEqual(Object.keys(item).sort(), [...NOTIFY_ITEM_FIELDS].sort());
    }
    // 알림에 실린 값: 구분 값은 tag 끝에만 있고, 구독 id 와 watchId 원문은 없다
    const shown = JSON.stringify(device.shown[0]);
    assert.ok(!shown.includes(S_A) && !shown.includes(W_A));
    assert.equal(shown.split(PART_A).length, 2, '구분 값은 tag 한 곳에만 있다');
    assert.deepEqual(device.shown[0].options.data, { url: '/g' });
  });

  test('예약 결과는 guardianPush 기록과 무관하게 지금과 같다', () => {
    const WATCH = 'w'.repeat(22);
    // 활성 구독, 두 마감 모두 '복귀 확인', 오늘 함께 있음까지 켠 기록
    const record = {
      subs: [{ watchId: WATCH, subId: 's'.repeat(22), lang: 'ko', endpointHash: 'h'.repeat(43), vapidKey: 'B'.repeat(87) }],
      status: [{ watchId: WATCH, date: DATE, confirmed: ['17:00', '18:00'], muted: true, active: true, atMs: kst('16:00') }],
      gone: [],
    };
    const run = (withRecord) => {
      // 사본에 그 watchId 가 있어 기록이 있으면 낼 때 읽힌다(구분 값만 달라지고 예약은 그대로다)
      setupGuardian({ latest: copyWith([day(DATE, '17:00', '18:00')], iso('05:30'), WATCH) });
      const base = store;
      const runStore = withRecord ? { ...base, readGuardianPush: () => record } : base;
      const parts = [];
      notifier = createNotifier({
        store: runStore,
        now: () => clock,
        timers,
        deliver: (item, opts) => {
          delivered.push(item);
          parts.push(opts.watchTagPart);
        },
      });
      const trace = [];
      for (const time of ['06:00', '17:00', '17:30', '18:15', '19:30']) {
        clock = kst(time);
        if (time === '06:00') notifier.start();
        else notifier.tick();
        trace.push({ time, items: notifier.getItems(), banner: notifier.getBanner()?.id ?? null });
      }
      notifier.stop();
      return {
        parts,
        result: { trace, delivered: [...delivered], seen: base.readOverdueSeen(DATE).notified, saved: base.readNotificationSchedule() },
      };
    };
    const plain = run(false);
    const withPush = run(true);
    assert.deepEqual(withPush.result, plain.result);
    // 달라지는 것은 기기 알림에 넘기는 구분 값 하나다
    assert.deepEqual(plain.parts, [null, null]);
    assert.deepEqual(withPush.parts, [watchTagPart('s'.repeat(22)), watchTagPart('s'.repeat(22))]);
    // 비교가 빈 결과끼리가 아니다: 두 마감 모두 기기 알림이 나갔다
    assert.deepEqual(
      plain.result.delivered.map((i) => [i.kind, i.time]),
      [
        [COMPANION, '17:00'],
        [COMPANION, '18:00'],
      ],
    );
  });
});

// ── 환자 마감 지남과 서버 환자 마감 알림 (환자 기기 푸시 계획 2026-11-18 정한 값 20, Review Focus 4) ─────────

describe('환자 마감 지남의 알림 칸 태그 (sharedBackTag)', () => {
  const WATCH = 'W'.repeat(22);
  const OTHER = 'X'.repeat(22);
  const TAG_BACK = `sh-back-${DATE}-18:00`;
  const PASSED = NOTIFY_KIND.RETURN_PASSED;
  const watchOf = (overrides = {}) => ({
    watchId: WATCH,
    writeToken: 'T'.repeat(43),
    expiresOn: '2026-09-25',
    lastUploaded: {},
    uploadPending: false,
    backQueue: [],
    confirmed: [],
    state: 'ON',
    ...overrides,
  });
  const patientOf = (overrides = {}) => ({
    watchId: WATCH,
    lang: 'ko',
    endpointHash: 'h'.repeat(43),
    vapidKey: `B${'A'.repeat(86)}`,
    pendingOff: false,
    ...overrides,
  });

  /** 이 계정에 켜진 지켜보기와 환자 마감 알림 기록을 쓴다 */
  function writePatientOn(patient = patientOf()) {
    assert.equal(store.writeGuardianWatch(watchOf()).ok, true);
    assert.equal(store.writePatientPush(patient).ok, true);
  }

  /** 06:00 에 시작해 17:00·17:30·18:00 을 돌리고, 실행기가 deliver 에 넘긴 [종류, 옵션] 을 돌려준다 */
  function runToDeadline(runStore, afterStart = () => {}) {
    const passed = [];
    notifier = createNotifier({
      store: runStore,
      now: () => clock,
      timers,
      deliver: (item, opts) => {
        delivered.push(item);
        passed.push([item.kind, opts]);
      },
    });
    notifier.start();
    afterStart();
    for (const time of ['17:00', '17:30', '18:00']) {
      clock = kst(time);
      notifier.tick();
    }
    notifier.stop();
    return passed;
  }

  test('켜진 환자 기록이 있고 지켜보기와 watchId 가 같을 때만 RETURN_PASSED 에 sharedBackTag 참을 넘긴다', async () => {
    setup();
    writePatientOn();
    assert.deepEqual(runToDeadline(store), [
      [NOTIFY_KIND.RETURN, { watchTagPart: null }],
      [NOTIFY_KIND.RETURN, { watchTagPart: null }],
      [PASSED, { sharedBackTag: true }],
    ]);

    // 낼 때 읽는다: 실행기를 시작한 뒤에 켠 기록도 18:00 에 본다
    setup();
    assert.equal(store.writeGuardianWatch(watchOf()).ok, true);
    const late = runToDeadline(store, () => assert.equal(store.writePatientPush(patientOf()).ok, true));
    assert.deepEqual(late.at(-1), [PASSED, { sharedBackTag: true }]);

    // 실제 deliverToDevice 를 물리면: 같은 마감의 서버 환자 마감 알림이 떠 있으면 18:00 기기 알림을 다시 울리지 않는다
    setup();
    writePatientOn();
    const asked = [];
    const shown = [];
    const pending = [];
    const registration = {
      active: { state: 'activated' },
      getNotifications: async ({ tag } = {}) => {
        asked.push(tag);
        return tag === TAG_BACK ? [{ tag }] : [];
      },
      showNotification: async (title, opts) => {
        shown.push(opts.tag);
      },
    };
    function NoConstructor() {
      throw new Error('서비스 워커 경로에서는 생성자를 부르지 않는다');
    }
    NoConstructor.permission = 'granted';
    const env = {
      store: { readPrefs: () => ({ notifications: true }), readLang: () => 'ko' },
      nav: { language: 'ko', serviceWorker: { getRegistration: async () => registration } },
      NotificationImpl: NoConstructor,
      win: null,
    };
    notifier = createNotifier({
      store,
      now: () => clock,
      timers,
      deliver: (item, opts) => {
        delivered.push(item);
        const result = deliverToDevice(item, { ...env, ...opts });
        pending.push(result);
        return result;
      },
    });
    notifier.start();
    for (const time of ['17:00', '17:30', '18:00']) {
      clock = kst(time);
      notifier.tick();
    }
    assert.deepEqual(await Promise.all(pending), [true, true, false]);
    assert.equal(asked.at(-1), TAG_BACK);
    assert.deepEqual(shown, delivered.slice(0, 2).map((i) => i.id), '60·30분 전 알림은 예약 id 로 낸다');
    assert.equal(notifier.getBanner()?.kind, PASSED, '앱 안 배너는 그대로 보인다');
    notifier.stop();

    // 환자 기록이 없거나, 기록의 watchId 가 지켜보기와 다르거나, 지켜보기가 없으면 거짓이다
    for (const [name, record, watch] of [
      ['환자 기록 없음', null, watchOf()],
      ['다른 watchId', patientOf({ watchId: OTHER }), watchOf()],
      ['지켜보기 없음', patientOf(), null],
    ]) {
      setup();
      const runStore = { ...store, readPatientPush: () => record, readGuardianWatch: () => watch };
      assert.deepEqual(runToDeadline(runStore).at(-1), [PASSED, { sharedBackTag: false }], name);
    }
  });

  test('환자 기록이 끄는 중이거나 지켜보기가 REPLACED 이거나 읽다 던지면 sharedBackTag 는 거짓이다', () => {
    // 끄는 중(pendingOff): 기록은 남아 있지만 이 기기의 환자 마감 알림은 꺼지는 중이다
    setup();
    writePatientOn(patientOf({ pendingOff: true }));
    assert.equal(store.readPatientPush()?.pendingOff, true);
    assert.deepEqual(runToDeadline(store).at(-1), [PASSED, { sharedBackTag: false }]);

    // 갈아 끼움(REPLACED): 저장소가 기록을 지운다. 기록이 남아 읽혀도 지켜보기가 ON 이 아니면 거짓이다
    setup();
    writePatientOn();
    assert.equal(store.writeGuardianWatch(watchOf({ state: 'REPLACED' })).ok, true);
    assert.equal(store.readPatientPush(), null);
    assert.deepEqual(runToDeadline(store).at(-1), [PASSED, { sharedBackTag: false }]);
    setup();
    const replaced = { ...store, readPatientPush: () => patientOf(), readGuardianWatch: () => watchOf({ state: 'REPLACED' }) };
    assert.deepEqual(runToDeadline(replaced).at(-1), [PASSED, { sharedBackTag: false }]);

    // 읽다 던지면 거짓이고, 배너는 그대로다. 60·30분 전 알림은 환자 기록을 읽지 않는다
    for (const which of ['readPatientPush', 'readGuardianWatch']) {
      setup();
      writePatientOn();
      let reads = 0;
      const flaky = {
        ...store,
        [which]: () => {
          reads += 1;
          throw new Error('읽기 실패');
        },
      };
      const passed = runToDeadline(flaky);
      assert.deepEqual(passed.at(-1), [PASSED, { sharedBackTag: false }], which);
      assert.equal(notifier.getBanner()?.kind, PASSED, which);
      assert.equal(reads, 1, `${which}: 마감 지남을 낼 때 한 번만 읽는다`);
    }
  });
});
