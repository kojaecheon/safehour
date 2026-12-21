// 서버 알림 환자 기기 푸시: 예약 걸기(arm.js), 예약 처리 판정표의 환자 줄(due.js), 환자에게 보내기(notify.js)
//
// 시계는 testCtx 기본값 2026-11-20 12:00 KST(03:00Z)에서 시작한다. 시각은 늘 ctx.clock 으로만 움직인다.
// 마감 14:30 KST 기준: 환자 보낼 시각 14:30(05:30Z), 일찍 온 예약 허용 14:29:30(05:29:30Z), 늦은 한도 15:30(06:30Z).
// 보호자 보낼 시각은 14:40(05:40Z)이다.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PUSH_KIND, PUSH_TEXT_KEY } from '../lib/server/watch/text.js';
import { pushToGuardian, pushToPatient } from '../lib/server/watch/notify.js';
import { armIndexedDates, armPending, patientFireAtMs } from '../lib/server/watch/arm.js';
import { DUE_OUTCOME, processDue } from '../lib/server/watch/due.js';
import {
  DAY_FIELD,
  SUB_ROLE,
  claimDayField,
  deleteSub,
  readDay,
  readSub,
  replaceDays,
  setDayField,
  writeSub,
  writeWatch,
} from '../lib/server/watch/records.js';
import { dedupIdOf, newSubId, ownerHashOf, rateKeyOf, topicOf, watchKeyOf, writeHashOf } from '../lib/server/watch/keys.js';
import { countRate, hitRate } from '../lib/server/watch/limits.js';
import { KvError } from '../lib/server/watch/kv.js';
import { markBack, putDeadlines, registerWatch } from '../lib/server/watch/patient.js';
import { translate } from '../src/i18n/index.js';
import { watchTagPart } from '../src/guardian/watchTag.js';
import { IDS, SECRET, subscriptionFixture, testCtx } from './watch-fixtures.js';

const TODAY = '2026-11-20';
const TOMORROW = '2026-11-21';
const EXPIRES_ON = '2026-11-25';
const OTHER_WATCH_ID = 'OTHERwatchIdFixture_01';
const PATIENT = SUB_ROLE.PATIENT;
const PATIENT_ENDPOINT = 'https://updates.push.services.mozilla.com/wpush/v2/patient-fixture';

/** 마감 14:30 의 환자 보낼 시각(마감 자체)과 보호자 보낼 시각(마감 + 10분) */
const PATIENT_FIRE = '2026-11-20T05:30:00Z';
const GUARDIAN_FIRE = '2026-11-20T05:40:00Z';

/**
 * 지켜보기 레코드, 날짜 기록, 보호자·환자 구독을 records.js 로 넣는다.
 * guardian·patient 가 거짓이면 그 구독을 넣지 않는다. 환자 구독은 보호자와 다른 endpoint 다.
 */
async function seed(
  ctx,
  { watchId = IDS.watchId, date = TODAY, deadlines = ['14:30'], guardian = true, patient = true, lang = 'ko' } = {},
) {
  const watchKey = watchKeyOf(watchId, SECRET);
  const written = await writeWatch(ctx, watchKey, {
    ownerHash: ownerHashOf(IDS.accountKey, SECRET),
    writeHash: writeHashOf(IDS.writeToken),
    expiresOn: EXPIRES_ON,
    registrations: 0,
  });
  assert.equal(written, true);
  if (deadlines) await replaceDays(ctx, watchKey, [{ date, deadlines }]);
  const out = { watchKey, guardianEndpoint: null, patientEndpoint: null };
  if (guardian) {
    const { subscription } = subscriptionFixture();
    await writeSub(ctx, watchKey, { subId: newSubId(), ...subscription, lang }, EXPIRES_ON);
    out.guardianEndpoint = subscription.endpoint;
  }
  if (patient) {
    const { subscription } = subscriptionFixture();
    await writeSub(ctx, watchKey, { subId: newSubId(), ...subscription, endpoint: PATIENT_ENDPOINT, lang }, EXPIRES_ON, {
      role: PATIENT,
    });
    out.patientEndpoint = PATIENT_ENDPOINT;
  }
  return out;
}

const patientDue = (watchKey, time = '14:30', date = TODAY) => ({ watchKey, date, time, role: PATIENT });
const guardianDue = (watchKey, time = '14:30', date = TODAY) => ({ watchKey, date, time });
const callLabel = (c) => `${c.body.r === 'p' ? 'p' : 'g'} ${c.body.d} ${c.body.t}`;
const sentTo = (ctx, endpoint) => ctx.push.sent.filter((s) => s.subscription.endpoint === endpoint);

async function dailyCount(ctx, bucket, watchKey) {
  const counter = ctx.keys.rate(rateKeyOf({ bucket, subject: watchKey }, SECRET), Math.floor(ctx.now() / 86_400_000));
  const [value] = await ctx.kv.exec([['GET', counter]]);
  return value;
}

/** kv 로 나간 모든 명령을 쌓는다 */
function recordKv(ctx) {
  const commands = [];
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      commands.push(...batch.map((c) => [...c]));
      return inner.exec(batch);
    },
  };
  return { commands, inner };
}

/** kv.exec 를 감싼다. match(batch) 가 처음 참인 배치 직전에 race 를 한 번 돌린다. race 는 감싸지 않은 저장소를 쓴다 */
function raceBefore(ctx, match, race) {
  const inner = ctx.kv;
  let done = false;
  ctx.kv = {
    async exec(batch) {
      if (!done && match(batch)) {
        done = true;
        await race({ ...ctx, kv: inner });
      }
      return inner.exec(batch);
    },
  };
  return inner;
}

/** 명령 하나가 그 필드 이름을 인자로 담는가 */
const touches = (commands, field) => commands.some((c) => c.slice(2).includes(field));

/**
 * 같은 마감의 보호자 표시를 '보내는 중'으로 둔다: 걸림(a:)은 armPending 이 건 m1, 보낼 권리(p:)는 '1'.
 * 환자 줄이 역할을 잃고 보호자 필드를 지우면 assertGuardianKept 가 잡는다.
 */
async function markGuardianSending(ctx, watchKey) {
  assert.equal(await claimDayField(ctx, watchKey, TODAY, DAY_FIELD.pushed('14:30')), true);
}
const assertGuardianKept = (day, label) =>
  assert.deepEqual([day.armed, day.claimed, day.pushed], [{ '14:30': 'm1' }, ['14:30'], []], label);

// ---- 예약 걸기 ----

test('환자 구독이 없으면 환자 예약을 걸지 않는다(보호자 예약만, 본문에 r 없음)', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { patient: false });
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 0 });
  assert.deepEqual(
    ctx.scheduler.calls.map((c) => c.body),
    [{ k: watchKey, d: TODAY, t: '14:30' }],
  );
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual(day.patientArmed, {});
  assert.deepEqual(day.armed, { '14:30': 'm1' });
});

test('환자 구독이 있으면 마감 시각 자체에 본문 { k, d, t, r: "p" } 로 따로 건다', async () => {
  assert.equal(patientFireAtMs(TODAY, '14:30'), Date.parse(PATIENT_FIRE));
  assert.equal(patientFireAtMs(TODAY, '23:55'), Date.parse('2026-11-20T14:55:00Z'));
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 2, failed: 0 });
  const [guardianCall, patientCall] = ctx.scheduler.calls;
  assert.deepEqual(guardianCall.body, { k: watchKey, d: TODAY, t: '14:30' });
  assert.equal(guardianCall.notBeforeMs, Date.parse(GUARDIAN_FIRE));
  assert.deepEqual(patientCall.body, { k: watchKey, d: TODAY, t: '14:30', r: 'p' });
  assert.equal(patientCall.notBeforeMs, Date.parse(PATIENT_FIRE));
  assert.match(patientCall.dedupId, /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{8}$/);
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual(day.armed, { '14:30': 'm1' });
  assert.deepEqual(day.patientArmed, { '14:30': 'm2' });
  // 다시 불러도 더 걸지 않는다
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 0 });

  // 마감이 지났어도 늦은 한도 안이면 지금으로 건다
  const late = testCtx();
  const seeded = await seed(late);
  late.clock.set('2026-11-20T05:35:00Z'); // 14:35 KST
  await armPending(late, seeded.watchKey, [TODAY]);
  const patientLate = late.scheduler.calls.find((c) => c.body.r === 'p');
  assert.equal(patientLate.notBeforeMs, late.now());
});

test('보호자와 환자 예약은 같은 arm 횟수를 함께 쓰고 보호자를 먼저 건다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '16:00'] });
  await replaceDays(ctx, watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 6, failed: 0 });
  // 날짜마다 보호자 마감을 모두 건 뒤 환자 마감을 건다
  assert.deepEqual(ctx.scheduler.calls.map(callLabel), [
    `g ${TODAY} 14:30`,
    `g ${TODAY} 16:00`,
    `p ${TODAY} 14:30`,
    `p ${TODAY} 16:00`,
    `g ${TOMORROW} 10:00`,
    `p ${TOMORROW} 10:00`,
  ]);
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '6');

  // 한도에 닿으면 뒤에 오는 환자 예약이 빠진다
  const capped = testCtx();
  const c = await seed(capped, { deadlines: ['14:30', '16:00'] });
  await replaceDays(capped, c.watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  for (let i = 0; i < 118; i += 1) await countRate(capped, 'arm', c.watchKey);
  assert.deepEqual(await armPending(capped, c.watchKey, [TODAY, TOMORROW]), { armed: 2, failed: 4 });
  assert.deepEqual(capped.scheduler.calls.map(callLabel), [`g ${TODAY} 14:30`, `g ${TODAY} 16:00`]);
  assert.equal(await dailyCount(capped, 'arm', c.watchKey), '120');
  assert.deepEqual((await readDay(capped, c.watchKey, TODAY)).patientArmed, {});
});

test('환자 예약 실패는 armFail 로 세고 armPending 의 failed 에 함께 든다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const inner = ctx.scheduler.schedule;
  ctx.scheduler.schedule = async (args) => (args.body.r === 'p' ? { ok: false } : inner(args));
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 1 });
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '1');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), '1');
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual(day.patientArmed, {});
  assert.deepEqual(Object.keys(day.armed), ['14:30']);
  // 예약 업체가 돌아오면 환자 예약만 다시 건다
  ctx.scheduler.schedule = inner;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 0 });
  assert.deepEqual(Object.keys((await readDay(ctx, watchKey, TODAY)).patientArmed), ['14:30']);
});

test('보호자 발행이 실패하면 잡은 자리를 돌려주고, 실패 한도(armFail)를 넘긴 날에도 보호자 예약을 먼저 시도한다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '16:00'] });
  for (let i = 0; i < 40; i += 1) await hitRate(ctx, 'armFail', watchKey);
  ctx.scheduler.fail = true;
  // 실패 한도를 넘긴 뒤의 한 번은 첫 보호자 마감이다. 실패하면 남은 보호자·환자 마감은 시도하지 않고 failed 로 센다
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 4 });
  assert.deepEqual(ctx.scheduler.calls.map(callLabel), [`g ${TODAY} 14:30`]);
  // 실패한 발행은 arm 자리를 돌려준다(먼저 세었다가 되돌려 0 이다)
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '0');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), '41');
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.armed, day.patientArmed], [{}, {}]);
  // 예약 업체가 돌아오면 다음 호출이 보호자부터 모두 건다
  ctx.scheduler.fail = false;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 4, failed: 0 });
  assert.deepEqual(ctx.scheduler.calls.slice(1).map(callLabel), [
    `g ${TODAY} 14:30`,
    `g ${TODAY} 16:00`,
    `p ${TODAY} 14:30`,
    `p ${TODAY} 16:00`,
  ]);
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '4');
});

test('하루 1회 예약(armIndexedDates)은 환자 구독이 있는 지켜보기에 환자 예약도 건다', async () => {
  const ctx = testCtx();
  const a = await seed(ctx);
  await replaceDays(ctx, a.watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  const b = await seed(ctx, { watchId: OTHER_WATCH_ID, deadlines: ['16:00'], patient: false });
  const patientSubReads = [];
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      for (const cmd of batch) if (cmd[1] === ctx.keys.patientSub(a.watchKey)) patientSubReads.push(cmd[0]);
      return inner.exec(batch);
    },
  };
  assert.deepEqual(await armIndexedDates(ctx, [TODAY, TOMORROW]), { watches: 2, armed: 5, failed: 0 });
  const patientCalls = ctx.scheduler.calls.filter((call) => call.body.r === 'p');
  assert.deepEqual(patientCalls.map(callLabel).sort(), [`p ${TODAY} 14:30`, `p ${TOMORROW} 10:00`]);
  assert.ok(patientCalls.every((call) => call.body.k === a.watchKey));
  assert.deepEqual((await readDay(ctx, b.watchKey, TODAY)).patientArmed, {});
  // 환자 구독이 있는지는 지켜보기마다 한 번만 읽는다
  assert.deepEqual(patientSubReads, ['EXISTS']);
  // 다시 돌려도 더 걸지 않는다
  assert.deepEqual(await armIndexedDates(ctx, [TODAY, TOMORROW]), { watches: 2, armed: 0, failed: 0 });
});

test('마감 올리기(putDeadlines)의 armFailed 에 환자 예약 실패도 든다', async () => {
  const ctx = testCtx();
  assert.equal(
    (
      await registerWatch(ctx, {
        accountKey: IDS.accountKey,
        watchId: IDS.watchId,
        writeToken: IDS.writeToken,
        expiresOn: EXPIRES_ON,
      })
    ).ok,
    true,
  );
  const watchKey = watchKeyOf(IDS.watchId, SECRET);
  const { subscription } = subscriptionFixture();
  await writeSub(ctx, watchKey, { subId: newSubId(), ...subscription, lang: 'ko' }, EXPIRES_ON, { role: PATIENT });
  const inner = ctx.scheduler.schedule;
  ctx.scheduler.schedule = async (args) => (args.body.r === 'p' ? { ok: false } : inner(args));
  const res = await putDeadlines(ctx, {
    watchId: IDS.watchId,
    writeToken: IDS.writeToken,
    expiresOn: EXPIRES_ON,
    days: [
      { date: TODAY, deadlines: ['14:30'] },
      { date: TOMORROW, deadlines: ['10:00'] },
    ],
  });
  assert.deepEqual(res, { ok: true, expiresOn: EXPIRES_ON, armFailed: 2 });
  // 같은 전체를 다시 올리면 환자 예약을 건다
  ctx.scheduler.schedule = inner;
  const again = await putDeadlines(ctx, {
    watchId: IDS.watchId,
    writeToken: IDS.writeToken,
    expiresOn: EXPIRES_ON,
    days: [
      { date: TODAY, deadlines: ['14:30'] },
      { date: TOMORROW, deadlines: ['10:00'] },
    ],
  });
  assert.deepEqual(again, { ok: true, expiresOn: EXPIRES_ON, armFailed: 0 });
  assert.deepEqual(Object.keys((await readDay(ctx, watchKey, TODAY)).patientArmed), ['14:30']);
  assert.deepEqual(Object.keys((await readDay(ctx, watchKey, TOMORROW)).patientArmed), ['10:00']);
});

test('함께 있음, 이미 건 r:, 보낸 n:, 늦은 한도 지남은 환자 예약을 걸지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '15:00', '16:00', '17:00'] });
  await setDayField(ctx, watchKey, TODAY, DAY_FIELD.patientArmed('14:30'), 'mOld');
  await setDayField(ctx, watchKey, TODAY, DAY_FIELD.patientPushed('15:00'), 's');
  assert.equal(await claimDayField(ctx, watchKey, TODAY, DAY_FIELD.patientPushed('16:00')), true);
  // 확인됨은 건너뛰지 않는다(보호자와 같다. 예약 처리가 본다)
  await setDayField(ctx, watchKey, TODAY, DAY_FIELD.confirmed('17:00'), '1');
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 5, failed: 0 });
  assert.deepEqual(
    ctx.scheduler.calls.filter((c) => c.body.r === 'p').map((c) => c.body.t),
    ['17:00'],
  );
  // 환자 표시는 보호자 예약을 막지 않는다
  assert.deepEqual(
    ctx.scheduler.calls.filter((c) => c.body.r === undefined).map((c) => c.body.t),
    ['14:30', '15:00', '16:00', '17:00'],
  );
  assert.equal((await readDay(ctx, watchKey, TODAY)).patientArmed['14:30'], 'mOld');

  // 오늘 함께 있음
  const muted = testCtx();
  const m = await seed(muted);
  await setDayField(muted, m.watchKey, TODAY, DAY_FIELD.muted, '1');
  assert.deepEqual(await armPending(muted, m.watchKey, [TODAY]), { armed: 0, failed: 0 });
  assert.equal(muted.scheduler.calls.length, 0);

  // 늦은 한도(마감 + 60분)와 같은 순간부터는 걸지 않고, 1분 전이면 건다
  const late = testCtx();
  const l = await seed(late, { guardian: false });
  late.clock.set('2026-11-20T06:30:00Z');
  assert.deepEqual(await armPending(late, l.watchKey, [TODAY]), { armed: 0, failed: 0 });
  late.clock.set('2026-11-20T06:29:00Z');
  assert.deepEqual(await armPending(late, l.watchKey, [TODAY]), { armed: 2, failed: 0 });
  assert.deepEqual(late.scheduler.calls.map(callLabel), [`g ${TODAY} 14:30`, `p ${TODAY} 14:30`]);
});

test('환자 예약의 중복 제거 id 와 푸시 Topic 은 같은 마감의 보호자 것과 다르다', async () => {
  const ctx = testCtx();
  const { watchKey, guardianEndpoint, patientEndpoint } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  const [guardianCall, patientCall] = ctx.scheduler.calls;
  const guardianHead = dedupIdOf({ watchKey, date: TODAY, time: '14:30' }, SECRET);
  const patientHead = dedupIdOf({ watchKey, date: TODAY, time: '14:30', role: PATIENT }, SECRET);
  assert.notEqual(guardianHead, patientHead);
  assert.ok(guardianCall.dedupId.startsWith(`${guardianHead}.`));
  assert.ok(patientCall.dedupId.startsWith(`${patientHead}.`));

  ctx.clock.set(PATIENT_FIRE);
  assert.equal((await processDue(ctx, patientDue(watchKey))).outcome, DUE_OUTCOME.SENT);
  ctx.clock.set(GUARDIAN_FIRE);
  assert.equal((await processDue(ctx, guardianDue(watchKey))).outcome, DUE_OUTCOME.SENT);
  const [toPatient] = sentTo(ctx, patientEndpoint);
  const [toGuardian] = sentTo(ctx, guardianEndpoint);
  assert.equal(toGuardian.topic, topicOf({ watchKey, date: TODAY, time: '14:30' }, SECRET));
  assert.equal(toPatient.topic, topicOf({ watchKey, date: TODAY, time: '14:30', role: PATIENT }, SECRET));
  assert.notEqual(toPatient.topic, toGuardian.topic);
  assert.equal(toPatient.topic.length, 32);
});

// ---- 예약 처리 판정표의 환자 줄 ----

test('processDue 환자: 마감 30초 전보다 이르면 SKIP_EARLY 이고 다시 부르게 한다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set('2026-11-20T05:29:29Z');
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), { outcome: DUE_OUTCOME.SKIP_EARLY, retry: true });
  assert.equal(ctx.push.sent.length, 0);
  assert.deepEqual(Object.keys((await readDay(ctx, watchKey, TODAY)).patientArmed), ['14:30']);
  // 마감 30초 전부터는 보낸다. 보호자 줄은 같은 순간에도 아직 이르다(보호자 기준은 마감 + 10분)
  ctx.clock.set('2026-11-20T05:29:30Z');
  assert.deepEqual(await processDue(ctx, guardianDue(watchKey)), { outcome: DUE_OUTCOME.SKIP_EARLY, retry: true });
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), {
    outcome: DUE_OUTCOME.SENT,
    retry: false,
    statusClass: '2xx',
  });
  assert.equal(ctx.push.sent.length, 1);
});

test('processDue 환자: 확인됨, 함께 있음, 마감 + 60분 지남, 환자 구독 없음은 보내지 않는다', async () => {
  // patientArmed: 판정표에서 걸림 지움(r:)은 함께 있음과 환자 구독 없음뿐이다. 확인됨·늦음은 r: 를 남긴다
  const cases = [
    {
      expect: { outcome: DUE_OUTCOME.SKIP_CONFIRMED, retry: false },
      patientArmed: { '14:30': 'm2' },
      async prepare(ctx, watchKey) {
        await setDayField(ctx, watchKey, TODAY, DAY_FIELD.confirmed('14:30'), '1');
      },
    },
    {
      expect: { outcome: DUE_OUTCOME.SKIP_MUTED, retry: false },
      patientArmed: {},
      async prepare(ctx, watchKey) {
        await setDayField(ctx, watchKey, TODAY, DAY_FIELD.muted, '1');
      },
    },
    {
      expect: { outcome: DUE_OUTCOME.SKIP_LATE, retry: false },
      patientArmed: { '14:30': 'm2' },
      async prepare(ctx) {
        ctx.clock.set('2026-11-20T06:30:00Z');
      },
    },
    {
      // 보호자 구독은 있어도 환자 구독이 없다
      expect: { outcome: DUE_OUTCOME.SKIP_NO_SUB, retry: false },
      patientArmed: {},
      async prepare(ctx, watchKey) {
        await deleteSub(ctx, watchKey, { role: PATIENT });
      },
    },
  ];
  for (const { expect, patientArmed, prepare } of cases) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    ctx.clock.set(PATIENT_FIRE);
    await prepare(ctx, watchKey);
    assert.deepEqual(await processDue(ctx, patientDue(watchKey)), expect, expect.outcome);
    assert.equal(ctx.push.sent.length, 0, expect.outcome);
    const day = await readDay(ctx, watchKey, TODAY);
    assert.deepEqual([day.patientPushed, day.patientClaimed], [[], []], expect.outcome);
    assert.deepEqual(day.patientArmed, patientArmed, expect.outcome);
    // 보호자 걸림은 그대로다
    assert.deepEqual(Object.keys(day.armed), ['14:30'], expect.outcome);
  }
});

test('processDue 환자: 환자 구독 없음은 r: 를 지우고, 지우는 사이 구독이 들어왔으면 다시 부르게 한다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  await deleteSub(ctx, watchKey, { role: PATIENT });
  ctx.clock.set(PATIENT_FIRE);
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), { outcome: DUE_OUTCOME.SKIP_NO_SUB, retry: false });
  let day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual(day.patientArmed, {}, '걸림을 지워 다시 구독하면 다시 걸 수 있다');
  assert.deepEqual(Object.keys(day.armed), ['14:30'], '보호자 걸림은 그대로다');

  // 걸림을 지우는 같은 exec 직전에 환자 구독이 들어오면 다시 부르게 한다
  await setDayField(ctx, watchKey, TODAY, DAY_FIELD.patientArmed('14:30'), 'mAgain');
  const isClearPatientArmed = (batch) =>
    batch.some((c) => c[0] === 'HDEL' && c.includes(DAY_FIELD.patientArmed('14:30')));
  const inner = raceBefore(ctx, isClearPatientArmed, async (plain) => {
    const { subscription } = subscriptionFixture();
    await writeSub(plain, watchKey, { subId: newSubId(), ...subscription, lang: 'ko' }, EXPIRES_ON, { role: PATIENT });
  });
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), { outcome: DUE_OUTCOME.SKIP_NO_SUB, retry: true });
  ctx.kv = inner;
  day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual(day.patientArmed, {});
  // 예약 업체가 다시 부르면 보낸다
  assert.equal((await processDue(ctx, patientDue(watchKey))).outcome, DUE_OUTCOME.SENT);
  assert.equal(ctx.push.sent.length, 1);
});

test('processDue 환자: 두 번 와도 한 번만 보낸다(n: 권리)', async () => {
  const ctx = testCtx();
  const { watchKey, patientEndpoint } = await seed(ctx, { lang: 'en' });
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set(PATIENT_FIRE);
  const r = await processDue(ctx, patientDue(watchKey));
  assert.deepEqual(r, { outcome: DUE_OUTCOME.SENT, retry: false, statusClass: '2xx' });
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), { outcome: DUE_OUTCOME.SKIP_DUP, retry: false });
  assert.equal(ctx.push.sent.length, 1);
  const [sent] = sentTo(ctx, patientEndpoint);
  const body = JSON.parse(sent.payload);
  assert.deepEqual(body, {
    title: translate('notifications.title', 'en'),
    body: translate(PUSH_TEXT_KEY[PUSH_KIND.PATIENT_REMINDER], 'en', { time: '14:30' }),
    url: '/today',
    tag: 'sh-back-2026-11-20-14:30',
  });
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.patientPushed, day.patientClaimed], [['14:30'], []]);
  // 결과에 식별 값·날짜·시각이 없다
  const blob = JSON.stringify(r);
  for (const raw of [watchKey, TODAY, '14:30', PATIENT]) assert.ok(!blob.includes(raw), raw);

  // 동시에 두 번 불러도 한 번만 보낸다
  const both = testCtx();
  const b = await seed(both);
  both.clock.set(PATIENT_FIRE);
  const results = await Promise.all([processDue(both, patientDue(b.watchKey)), processDue(both, patientDue(b.watchKey))]);
  assert.deepEqual(results.map((x) => x.outcome).sort(), ['SENT', 'SKIP_DUP']);
  assert.equal(both.push.sent.length, 1);
});

test('processDue 환자: 보낸 뒤 확인이 들어와도 보호자 복귀 확인 알림을 보내지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set(PATIENT_FIRE);
  // n: 를 's' 로 쓰기 직전에 '돌아왔어요'가 들어온다
  const isMarkSent = (batch) => batch.some((c) => c[0] === 'HSET' && c[2] === DAY_FIELD.patientPushed('14:30'));
  const inner = raceBefore(ctx, isMarkSent, async (plain) => {
    await setDayField(plain, watchKey, TODAY, DAY_FIELD.confirmed('14:30'), '1');
  });
  assert.equal((await processDue(ctx, patientDue(watchKey))).outcome, DUE_OUTCOME.SENT);
  ctx.kv = inner;
  assert.equal(ctx.push.sent.length, 1, '환자 알림 하나뿐이다');
  let day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.patientPushed, day.closed, day.pushed], [['14:30'], [], []]);

  // 환자 알림을 보낸 뒤 '돌아왔어요'를 눌러도 복귀 확인 알림을 보내지 않는다(보호자 마감 지남 푸시가 나가지 않았다)
  const other = testCtx();
  const o = await seed(other);
  other.clock.set(PATIENT_FIRE);
  assert.equal((await processDue(other, patientDue(o.watchKey))).outcome, DUE_OUTCOME.SENT);
  other.clock.set('2026-11-20T05:35:00Z');
  assert.deepEqual(
    await markBack(other, { watchId: IDS.watchId, writeToken: IDS.writeToken, date: TODAY, by: '14:30' }),
    { ok: true, recorded: true },
  );
  assert.equal(other.push.sent.length, 1);
  day = await readDay(other, o.watchKey, TODAY);
  assert.deepEqual(day.closed, []);
});

test('processDue 환자 보냄은 보호자 p: 와 k: 를 건드리지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey, guardianEndpoint, patientEndpoint } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set(PATIENT_FIRE);
  const patientRun = recordKv(ctx);
  assert.equal((await processDue(ctx, patientDue(watchKey))).outcome, DUE_OUTCOME.SENT);
  ctx.kv = patientRun.inner;
  for (const field of [DAY_FIELD.armed('14:30'), DAY_FIELD.pushed('14:30'), DAY_FIELD.closed('14:30')]) {
    assert.ok(!touches(patientRun.commands, field), field);
  }
  let day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.pushed, day.claimed, day.closed], [[], [], []]);
  assert.deepEqual(Object.keys(day.armed), ['14:30']);

  // 보호자 줄은 그대로 보낸다. 환자 표시를 건드리지 않는다
  ctx.clock.set(GUARDIAN_FIRE);
  const guardianRun = recordKv(ctx);
  assert.equal((await processDue(ctx, guardianDue(watchKey))).outcome, DUE_OUTCOME.SENT);
  ctx.kv = guardianRun.inner;
  for (const field of [DAY_FIELD.patientArmed('14:30'), DAY_FIELD.patientPushed('14:30')]) {
    assert.ok(!touches(guardianRun.commands, field), field);
  }
  day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.pushed, day.patientPushed], [['14:30'], ['14:30']]);
  assert.deepEqual(Object.keys(day.patientArmed), ['14:30']);
  assert.equal(sentTo(ctx, patientEndpoint).length, 1);
  assert.equal(sentTo(ctx, guardianEndpoint).length, 1);
  // 보호자 tag 끝에는 보호자 구독 id 를 줄인 8자가 붙고, 환자 마감 알림 tag 에는 환자 구독 id 가 있어도 붙지 않는다
  const guardianSub = await readSub(ctx, watchKey);
  const patientSub = await readSub(ctx, watchKey, { role: PATIENT });
  assert.notEqual(patientSub.subId, guardianSub.subId);
  assert.equal(
    JSON.parse(sentTo(ctx, guardianEndpoint)[0].payload).tag,
    `sh-watch-2026-11-20-14:30-${watchTagPart(guardianSub.subId)}`,
  );
  assert.equal(JSON.parse(sentTo(ctx, patientEndpoint)[0].payload).tag, 'sh-back-2026-11-20-14:30');
});

test('processDue 환자: 보내지 못한 결과(RETRY 5xx, CAPPED, REJECTED, 보내기 중 저장소 오류)는 n: 를 지우고 보호자 p:·a: 는 그대로이며 r: 와 retry 값이 맞다', async () => {
  // 판정표(보호자 줄과 같은 규칙): 넷 다 권리(n:)만 돌려놓고 걸림(r:)은 남긴다. RETRY 만 다시 부르게 하고(retry 참),
  // SKIP_CAP·SEND_REJECTED 는 다시 부르지 않는다. 보내기 중 저장소 오류는 권리를 돌려놓고 다시 던진다(처리기가 503 으로 바꾼다)
  const isRateRead = (batch) => batch.some((c) => c[0] === 'GET' && String(c[1]).includes(':r:'));
  const cases = [
    {
      name: 'RETRY',
      expect: { outcome: DUE_OUTCOME.RETRY, retry: true, statusClass: '5xx' },
      prepare(ctx) {
        ctx.push.outcome = 'RETRY';
      },
    },
    {
      name: 'SKIP_CAP',
      expect: { outcome: DUE_OUTCOME.SKIP_CAP, retry: false },
      async prepare(ctx, watchKey) {
        for (let i = 0; i < 20; i += 1) await countRate(ctx, 'patientPush', watchKey);
      },
    },
    {
      name: 'SEND_REJECTED',
      expect: { outcome: DUE_OUTCOME.SEND_REJECTED, retry: false, statusClass: '4xx' },
      prepare(ctx) {
        ctx.push.outcome = 'REJECTED';
      },
    },
    {
      name: '보내기 중 저장소 오류',
      expect: null,
      prepare(ctx) {
        // 권리를 얻은 뒤 보내기의 횟수 보기(계수기 GET)에서 한 번 실패한다
        const inner = ctx.kv;
        let failOnce = true;
        ctx.kv = {
          async exec(batch) {
            if (failOnce && isRateRead(batch)) {
              failOnce = false;
              throw new KvError('KV_UNAVAILABLE');
            }
            return inner.exec(batch);
          },
        };
      },
    },
  ];
  for (const c of cases) {
    const ctx = testCtx();
    const { watchKey, guardianEndpoint } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    await markGuardianSending(ctx, watchKey);
    ctx.clock.set(PATIENT_FIRE);
    await c.prepare(ctx, watchKey);
    if (c.expect) assert.deepEqual(await processDue(ctx, patientDue(watchKey)), c.expect, c.name);
    else await assert.rejects(processDue(ctx, patientDue(watchKey)), KvError, c.name);
    assert.equal(sentTo(ctx, guardianEndpoint).length, 0, c.name);
    const day = await readDay(ctx, watchKey, TODAY);
    assert.deepEqual([day.patientPushed, day.patientClaimed], [[], []], `${c.name}: n: 를 지운다`);
    assert.deepEqual(day.patientArmed, { '14:30': 'm2' }, `${c.name}: r: 는 남긴다`);
    assertGuardianKept(day, `${c.name}: 보호자 표시는 그대로다`);
  }
});

test('processDue 환자: 마감이 목록에서 빠지면(처음 읽을 때, 권리를 얻은 뒤 다시 읽을 때) r:·n: 를 지우고 보호자 a: 는 그대로다', async () => {
  // replaceDays 는 빠진 마감의 표시를 함께 지우므로 목록 필드만 바꿔, 표시가 남은 채 마감이 빠진 상태를 만든다
  const dropDeadline = (ctx, watchKey) =>
    setDayField(ctx, watchKey, TODAY, DAY_FIELD.deadlines, JSON.stringify(['18:00']));
  const isPatientClaim = (batch) =>
    batch.some((c) => c[0] === 'HSETNX' && c[2] === DAY_FIELD.patientPushed('14:30'));
  const cases = [
    { name: '처음 읽을 때', prepare: dropDeadline },
    {
      name: '권리를 얻은 뒤 다시 읽을 때',
      prepare(ctx, watchKey) {
        raceBefore(ctx, isPatientClaim, (plain) => dropDeadline(plain, watchKey));
      },
    },
  ];
  for (const c of cases) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    await markGuardianSending(ctx, watchKey);
    ctx.clock.set(PATIENT_FIRE);
    await c.prepare(ctx, watchKey);
    assert.deepEqual(
      await processDue(ctx, patientDue(watchKey)),
      { outcome: DUE_OUTCOME.SKIP_CHANGED, retry: false },
      c.name,
    );
    assert.equal(ctx.push.sent.length, 0, c.name);
    const day = await readDay(ctx, watchKey, TODAY);
    assert.deepEqual(day.deadlines, ['18:00'], c.name);
    assert.deepEqual(
      [day.patientArmed, day.patientPushed, day.patientClaimed],
      [{}, [], []],
      `${c.name}: r:·n: 를 지운다`,
    );
    assertGuardianKept(day, `${c.name}: 보호자 표시는 그대로다`);
  }
});

test('processDue 환자: 보낸 뒤 n: 를 s 로 쓰는 저장소 실패에도 SENT 이고 던지지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey, patientEndpoint } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  await markGuardianSending(ctx, watchKey);
  ctx.clock.set(PATIENT_FIRE);
  const isMarkSent = (batch) => batch.some((c) => c[0] === 'HSET' && c[2] === DAY_FIELD.patientPushed('14:30'));
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      if (isMarkSent(batch)) throw new KvError('KV_UNAVAILABLE');
      return inner.exec(batch);
    },
  };
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), {
    outcome: DUE_OUTCOME.SENT,
    retry: false,
    statusClass: '2xx',
  });
  ctx.kv = inner;
  assert.equal(sentTo(ctx, patientEndpoint).length, 1);
  const day = await readDay(ctx, watchKey, TODAY);
  // 's' 를 쓰지 못해 n: 는 '1'(보내는 중)로 남는다. 다시 걸지도 다시 보내지도 않는다
  assert.deepEqual([day.patientPushed, day.patientClaimed], [[], ['14:30']]);
  assert.deepEqual(day.patientArmed, { '14:30': 'm2' });
  assertGuardianKept(day, '보호자 표시는 그대로다');
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), { outcome: DUE_OUTCOME.SKIP_DUP, retry: false });
  assert.equal(ctx.push.sent.length, 1);
});

test('processDue 환자: 스위치가 꺼져 있으면 SKIP_OFF', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set(PATIENT_FIRE);
  ctx.enabled = false;
  assert.deepEqual(await processDue(ctx, patientDue(watchKey)), { outcome: DUE_OUTCOME.SKIP_OFF, retry: false });
  assert.equal(ctx.push.sent.length, 0);
  assert.deepEqual(Object.keys((await readDay(ctx, watchKey, TODAY)).patientArmed), ['14:30']);
  // 모르는 역할은 저장소 표시를 건드리지 않고 SKIP_CHANGED 다
  ctx.enabled = true;
  assert.deepEqual(await processDue(ctx, { ...patientDue(watchKey), role: 'other' }), {
    outcome: DUE_OUTCOME.SKIP_CHANGED,
    retry: false,
  });
  assert.equal(ctx.push.sent.length, 0);
});

// ---- 환자에게 보내기 ----

test('pushToPatient: 하루 20회를 넘으면 CAPPED 이고 보호자 push 횟수와 따로 센다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const input = { date: TODAY, time: '14:30' };
  for (let i = 0; i < 20; i += 1) await countRate(ctx, 'push', watchKey);
  assert.deepEqual(await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, ...input }), { outcome: 'CAPPED' });
  assert.deepEqual(await pushToPatient(ctx, watchKey, input), { outcome: 'SENT', statusClass: '2xx' });
  assert.equal(await dailyCount(ctx, 'patientPush', watchKey), '1');
  assert.equal(await dailyCount(ctx, 'push', watchKey), '20');
  for (let i = 0; i < 19; i += 1) await countRate(ctx, 'patientPush', watchKey);
  const before = ctx.push.sent.length;
  assert.deepEqual(await pushToPatient(ctx, watchKey, input), { outcome: 'CAPPED' });
  assert.equal(ctx.push.sent.length, before);
  // 환자 구독이 없으면 NO_SUB 이고 횟수를 쓰지 않는다
  const bare = testCtx();
  const b = await seed(bare, { patient: false });
  assert.deepEqual(await pushToPatient(bare, b.watchKey, input), { outcome: 'NO_SUB' });
  assert.equal(await dailyCount(bare, 'patientPush', b.watchKey), null);
  // 형식이 틀린 시각·날짜는 보내지 않는다
  assert.deepEqual(await pushToPatient(bare, b.watchKey, { date: TODAY, time: '25:00' }), { outcome: 'REJECTED' });
  assert.equal(bare.push.sent.length, 0);
});

test('pushToPatient: 410 이면 환자 구독만 지우고 보호자 구독은 남긴다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.push.outcome = 'GONE';
  assert.deepEqual(await pushToPatient(ctx, watchKey, { date: TODAY, time: '14:30' }), {
    outcome: 'GONE',
    statusClass: '404/410',
  });
  assert.equal(await readSub(ctx, watchKey, { role: PATIENT }), null);
  assert.notEqual(await readSub(ctx, watchKey), null);
  assert.equal(await dailyCount(ctx, 'patientPush', watchKey), null, '보내지 못한 것은 세지 않는다');

  // 예약 처리에서는 SUB_GONE 이고 환자 걸림과 권리를 돌려놓는다
  const viaDue = testCtx();
  const d = await seed(viaDue);
  await armPending(viaDue, d.watchKey, [TODAY]);
  viaDue.push.outcome = 'GONE';
  viaDue.clock.set(PATIENT_FIRE);
  assert.deepEqual(await processDue(viaDue, patientDue(d.watchKey)), {
    outcome: DUE_OUTCOME.SUB_GONE,
    retry: false,
    statusClass: '404/410',
  });
  const day = await readDay(viaDue, d.watchKey, TODAY);
  assert.deepEqual([day.patientArmed, day.patientPushed, day.patientClaimed], [{}, [], []]);
  assert.notEqual(await readSub(viaDue, d.watchKey), null);
});

test('pushToPatient: 보내는 사이 환자 구독이 바뀌었으면 410 에도 지우지 않고 RETRY', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const freshSubId = newSubId();
  ctx.push.send = async (input) => {
    ctx.push.sent.push(input);
    const { subscription } = subscriptionFixture();
    await writeSub(ctx, watchKey, { subId: freshSubId, ...subscription, lang: 'ko' }, EXPIRES_ON, { role: PATIENT });
    return { outcome: 'GONE', statusClass: '404/410' };
  };
  assert.deepEqual(await pushToPatient(ctx, watchKey, { date: TODAY, time: '14:30' }), {
    outcome: 'RETRY',
    statusClass: '404/410',
  });
  assert.equal((await readSub(ctx, watchKey, { role: PATIENT })).subId, freshSubId);
});
