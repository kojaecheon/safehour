// 서버 알림 보내는 쪽: 문구(text.js), 보호자 푸시(notify.js), 예약 걸기(arm.js), 예약 처리 판정표(due.js)
//
// 시계는 testCtx 기본값 2026-11-20 12:00 KST(03:00Z)에서 시작한다. 시각은 늘 ctx.clock 으로만 움직인다.
// 마감 14:30 KST 기준: 보낼 시각 14:40(05:40Z), 늦은 한도 15:30(06:30Z).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PUSH_KIND, PUSH_TEXT_KEY, pushPayload } from '../lib/server/watch/text.js';
import { pushConfirmedOnce, pushToGuardian, pushToSubscription } from '../lib/server/watch/notify.js';
import { subscribeGuardian } from '../lib/server/watch/guardian.js';
import { markBack } from '../lib/server/watch/patient.js';
import {
  CRON_BUDGET_MS,
  EARLY_TOLERANCE_MS,
  armIndexedDates,
  armPending,
  cancelMessages,
  fireAtMs,
  lateLimitMs,
} from '../lib/server/watch/arm.js';
import { DUE_OUTCOME, processDue } from '../lib/server/watch/due.js';
import {
  DAY_FIELD,
  SUB_ROLE,
  claimDayField,
  indexMembers,
  readDay,
  readSub,
  replaceDays,
  setDayField,
  writeSub,
  writeWatch,
} from '../lib/server/watch/records.js';
import { dedupIdOf, newSubId, ownerHashOf, rateKeyOf, topicOf, watchKeyOf, writeHashOf } from '../lib/server/watch/keys.js';
import { countRate, hitRate, peekRate } from '../lib/server/watch/limits.js';
import { KvError } from '../lib/server/watch/kv.js';
import { safety } from '../src/i18n/messages/notifications.js';
import { translate } from '../src/i18n/index.js';
import { NOTIFY_TITLE_KEY } from '../lib/notify/text.js';
import { watchNotificationTag, watchTagPart } from '../src/guardian/watchTag.js';
import { IDS, SECRET, subscriptionFixture, testCtx } from './watch-fixtures.js';

const TODAY = '2026-11-20';
const TOMORROW = '2026-11-21';
const LANGS = ['ko', 'en', 'ja', 'zh'];
const REVIEWS = [
  { ja: false, zh: false },
  { ja: true, zh: true },
];
const NEW_KEYS = [
  'notifications.serverCompanionOverdue',
  'notifications.serverCompanionConfirmed',
  'notifications.serverDeviceChanged',
  'notifications.serverPatientReminder',
];
/**
 * 보호자 기기로 가는 종류. 환자 기기로 가는 PATIENT_REMINDER 는 url·tag 가 다르다(환자 기기 푸시 계획 정한 값 10).
 * PUSH_KIND 에서 PATIENT_REMINDER 만 빼, 보호자 종류가 늘어도 시험에서 빠지지 않게 한다
 */
const GUARDIAN_KINDS = Object.values(PUSH_KIND).filter((k) => k !== PUSH_KIND.PATIENT_REMINDER);
/** 환자 마감 알림 본문 금지어(네 언어). 잠금 화면에 그대로 뜬다 */
const PATIENT_FORBIDDEN = {
  ko: /환자|병원|숙소|안전/,
  en: /hospital|clinic|patient|safe/i,
  ja: /病院|患者|安全/,
  zh: /医院|患者|安全/,
};
const OTHER_WATCH_ID = 'OTHERwatchIdFixture_01';

/**
 * 지켜보기 레코드, 날짜 기록, 구독을 records.js 로 넣는다.
 * sub 가 null 이면 구독을 넣지 않는다. deadlines 가 null 이면 날짜 기록을 넣지 않는다.
 */
async function seed(ctx, { watchId = IDS.watchId, date = TODAY, deadlines = ['14:30'], sub = { lang: 'ko' } } = {}) {
  const watchKey = watchKeyOf(watchId, SECRET);
  const expiresOn = '2026-11-25';
  const written = await writeWatch(ctx, watchKey, {
    ownerHash: ownerHashOf(IDS.accountKey, SECRET),
    writeHash: writeHashOf(IDS.writeToken),
    expiresOn,
    registrations: 0,
  });
  assert.equal(written, true);
  if (deadlines) await replaceDays(ctx, watchKey, [{ date, deadlines }]);
  let fixture = null;
  if (sub) {
    fixture = subscriptionFixture();
    await writeSub(ctx, watchKey, { subId: newSubId(), ...fixture.subscription, lang: sub.lang }, expiresOn);
  }
  return { watchKey, fixture };
}

/** kv.exec 를 감싼다. hook(batch) 가 참을 돌려주면 그 배치에서 KvError 를 던진다 */
function failKvWhen(ctx, hook) {
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      if (hook(batch)) throw new KvError('KV_UNAVAILABLE');
      return inner.exec(batch);
    },
  };
}

/** kv.exec 를 감싼다. before(batch, inner) 를 그 배치보다 먼저 실행한다(엇갈림 재현용) */
function beforeExec(ctx, before) {
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      await before(batch, inner);
      return inner.exec(batch);
    },
  };
  return inner;
}

const hasCommand = (batch, name) => batch.some((cmd) => String(cmd[0]).toUpperCase() === name);
/** 횟수 제한 계수기(sh:<ns>:r:…)를 읽는 배치. watchKey 는 base64url 이라 ':r:' 가 들어가지 않는다 */
const isRateRead = (batch) => batch.some((c) => c[0] === 'GET' && String(c[1]).includes(':r:'));
const isClaim = (batch, time = '14:30') => batch.some((c) => c[0] === 'HSETNX' && c[2] === DAY_FIELD.pushed(time));
const sentBody = (ctx, i = 0) => JSON.parse(ctx.push.sent[i].payload);
const due = (watchKey, time = '14:30', date = TODAY) => ({ watchKey, date, time });
/** 그 지켜보기의 지금 보호자 구독으로 만든 마감 태그 (서버와 기기가 함께 쓰는 src/guardian/watchTag.js) */
const tagOfSub = async (ctx, watchKey, time = '14:30', date = TODAY) =>
  watchNotificationTag(date, time, watchTagPart((await readSub(ctx, watchKey)).subId));
const SUB_A = 'A'.repeat(22);
const SUB_B = 'B'.repeat(22);

// ---- 문구 ----

test('문구: 넣는 값은 {time} 하나이고 자리표시자가 남지 않는다', () => {
  for (const kind of [PUSH_KIND.OVERDUE, PUSH_KIND.CONFIRMED]) {
    for (const lang of LANGS) {
      const raw = safety[PUSH_TEXT_KEY[kind]][lang];
      assert.deepEqual(
        [...raw.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
        ['time'],
        `${kind}.${lang}`,
      );
      for (const reviewed of REVIEWS) {
        const p = JSON.parse(pushPayload(kind, { date: TODAY, time: '14:30', lang }, reviewed));
        assert.ok(p.body.includes('14:30'), `${kind}.${lang}: ${p.body}`);
        for (const text of [p.title, p.body]) {
          assert.ok(!/\{\w+\}/.test(text), `자리표시자가 남았다: ${text}`);
          // 날짜는 tag 에만 들어가고 보이는 문구에는 들어가지 않는다
          assert.ok(!text.includes(TODAY), text);
        }
      }
    }
  }
});

test('문구: 끼어든 다른 값은 문구에 쓰이지 않는다', () => {
  const input = { date: TODAY, time: '14:30', lang: 'ko', place: '가상장소', name: '홍길동' };
  const p = pushPayload(PUSH_KIND.OVERDUE, input, REVIEWS[0]);
  assert.ok(!p.includes('가상장소') && !p.includes('홍길동'));
});

test('문구: ja·zh 는 검수 전이면 영어로, 검수 뒤면 그 언어로 나간다', () => {
  for (const lang of ['ja', 'zh']) {
    for (const kind of Object.values(PUSH_KIND)) {
      const key = PUSH_TEXT_KEY[kind];
      const off = JSON.parse(pushPayload(kind, { date: TODAY, time: '14:30', lang }, { ja: false, zh: false }));
      assert.equal(off.body, translate(key, 'en', { time: '14:30' }));
      assert.equal(off.title, translate(NOTIFY_TITLE_KEY, 'en'));
      const on = JSON.parse(pushPayload(kind, { date: TODAY, time: '14:30', lang }, { ja: true, zh: true }));
      assert.equal(on.body, translate(key, lang, { time: '14:30' }));
      assert.equal(on.title, translate(NOTIFY_TITLE_KEY, lang));
      assert.notEqual(on.body, off.body);
    }
  }
  // ko·en 은 검수 스위치와 무관하다
  const ko = JSON.parse(pushPayload(PUSH_KIND.CONFIRMED, { date: TODAY, time: '14:30', lang: 'ko' }, REVIEWS[0]));
  assert.equal(ko.body, '일행이 14:30 마감 뒤 복귀를 확인했어요');
  assert.equal(ko.title, translate(NOTIFY_TITLE_KEY, 'ko'));
  // 모르는 언어는 기본 언어(ko)로 본다
  const unknown = JSON.parse(pushPayload(PUSH_KIND.CONFIRMED, { date: TODAY, time: '14:30', lang: 'fr' }, REVIEWS[0]));
  assert.equal(unknown.body, ko.body);
});

test('문구: 새 키 모두 4개 언어 값이 있고 serverDeviceChanged 에는 자리표시자가 없다', () => {
  assert.deepEqual(Object.values(PUSH_TEXT_KEY).sort(), [...NEW_KEYS].sort());
  for (const key of NEW_KEYS) {
    for (const lang of LANGS) {
      const text = safety[key]?.[lang];
      assert.ok(typeof text === 'string' && text.trim().length > 0, `${key}.${lang}`);
      // 새로 쓰는 문구에는 엠대시·엔대시를 쓰지 않는다
      assert.ok(!/[\u2013\u2014]/.test(text), `${key}.${lang}`);
    }
  }
  for (const lang of LANGS) {
    assert.ok(!/\{\w+\}/.test(safety['notifications.serverDeviceChanged'][lang]), lang);
    for (const reviewed of REVIEWS) {
      const p = JSON.parse(pushPayload(PUSH_KIND.DEVICE_CHANGED, { lang }, reviewed));
      assert.ok(!/\{\w+\}/.test(p.body));
    }
  }
});

test('문구: payload 는 title·body·url·tag 뿐이고 url 은 /g 다', () => {
  for (const kind of GUARDIAN_KINDS) {
    const p = JSON.parse(pushPayload(kind, { date: TODAY, time: '14:30', lang: 'en' }, REVIEWS[0]));
    assert.deepEqual(Object.keys(p).sort(), ['body', 'tag', 'title', 'url']);
    assert.equal(p.url, '/g');
  }
  const overdue = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date: TODAY, time: '14:30', lang: 'en' }, REVIEWS[0]));
  const confirmed = JSON.parse(pushPayload(PUSH_KIND.CONFIRMED, { date: TODAY, time: '14:30', lang: 'en' }, REVIEWS[0]));
  const device = JSON.parse(pushPayload(PUSH_KIND.DEVICE_CHANGED, { lang: 'en' }, REVIEWS[0]));
  // subId 없이 만든 tag 는 구분 값 없는 옛 모양이다(구분 값이 붙는 경우는 아래 시험)
  assert.equal(overdue.tag, 'sh-watch-2026-11-20-14:30');
  assert.equal(confirmed.tag, overdue.tag);
  assert.equal(device.tag, 'sh-watch-device');
});

test('문구: 마감 지남과 복귀 확인의 tag 끝에는 구독 id 를 줄인 8자가 붙고, 같은 구독이면 두 종류의 tag 가 같다', () => {
  for (const lang of LANGS) {
    for (const reviewed of REVIEWS) {
      const input = { date: TODAY, time: '14:30', lang, subId: SUB_A };
      const overdue = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, input, reviewed));
      const confirmed = JSON.parse(pushPayload(PUSH_KIND.CONFIRMED, input, reviewed));
      assert.equal(overdue.tag, 'sh-watch-2026-11-20-14:30-148b919b', lang);
      assert.equal(overdue.tag, watchNotificationTag(TODAY, '14:30', watchTagPart(SUB_A)), lang);
      // 같은 구독이면 확인 알림이 같은 마감의 마감 지남 알림을 갈아 끼운다
      assert.equal(confirmed.tag, overdue.tag, lang);
      // payload 는 여전히 네 값뿐이고 구독 id 원문은 어디에도 없다
      for (const p of [overdue, confirmed]) {
        assert.deepEqual(Object.keys(p).sort(), ['body', 'tag', 'title', 'url']);
        assert.ok(!JSON.stringify(p).includes(SUB_A), 'payload 에 구독 id 원문이 있다');
      }
    }
  }
  // 구독이 다르면 같은 날짜·시각이어도 tag 가 다르다(두 환자의 같은 분 마감이 서로 갈아 끼우지 않는다)
  const a = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date: TODAY, time: '14:30', lang: 'ko', subId: SUB_A }, REVIEWS[0]));
  const b = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date: TODAY, time: '14:30', lang: 'ko', subId: SUB_B }, REVIEWS[0]));
  assert.equal(b.tag, 'sh-watch-2026-11-20-14:30-1c7e2345');
  assert.notEqual(a.tag, b.tag);
  assert.equal(a.body, b.body, '문구는 같다(서버에 환자 이름이 없다)');
});

test('문구: subId 가 없거나 형식이 틀려도 null 이 아니고 옛 모양 tag 로 만든다. 환자 마감 알림과 기기 바뀜은 subId 를 줘도 그대로다', () => {
  const base = { date: TODAY, time: '14:30', lang: 'ko' };
  for (const kind of [PUSH_KIND.OVERDUE, PUSH_KIND.CONFIRMED]) {
    for (const subId of [undefined, null, '', 'short', 'A'.repeat(21), 'A'.repeat(23), `${'A'.repeat(21)}=`, 42, {}]) {
      const payload = pushPayload(kind, { ...base, subId }, REVIEWS[0]);
      assert.notEqual(payload, null, `${kind} ${JSON.stringify(subId)}: 알림을 버리지 않는다`);
      assert.equal(JSON.parse(payload).tag, 'sh-watch-2026-11-20-14:30', `${kind} ${JSON.stringify(subId)}`);
    }
  }
  assert.equal(JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, { ...base, subId: SUB_A }, REVIEWS[0])).tag, 'sh-back-2026-11-20-14:30');
  assert.equal(JSON.parse(pushPayload(PUSH_KIND.DEVICE_CHANGED, { ...base, subId: SUB_A }, REVIEWS[0])).tag, 'sh-watch-device');
});

test('문구: 모르는 kind, 형식이 틀린 시각은 null 이다', () => {
  const ok = { date: TODAY, time: '14:30', lang: 'ko' };
  assert.equal(pushPayload('UNKNOWN', ok, REVIEWS[0]), null);
  assert.equal(pushPayload(undefined, ok, REVIEWS[0]), null);
  assert.equal(pushPayload('__proto__', ok, REVIEWS[0]), null);
  for (const time of ['25:00', '14:3', '1430', '', null, undefined, '14:30 ']) {
    assert.equal(pushPayload(PUSH_KIND.OVERDUE, { ...ok, time }, REVIEWS[0]), null, String(time));
    assert.equal(pushPayload(PUSH_KIND.CONFIRMED, { ...ok, time }, REVIEWS[0]), null, String(time));
  }
  // tag 에 들어가는 날짜도 형식이 틀리면 만들지 않는다
  for (const date of ['2026-13-01', '20261120', '', null]) {
    assert.equal(pushPayload(PUSH_KIND.OVERDUE, { ...ok, date }, REVIEWS[0]), null, String(date));
  }
  // 기기 바뀜 알림은 시각·날짜를 쓰지 않는다
  assert.notEqual(pushPayload(PUSH_KIND.DEVICE_CHANGED, { lang: 'ko' }, REVIEWS[0]), null);
  assert.notEqual(pushPayload(PUSH_KIND.DEVICE_CHANGED, { time: 'x', date: 'y', lang: 'ko' }, REVIEWS[0]), null);
});

test('문구: 마감 지남 문구는 "확인이 없어요"라고 쓰고 단정하지 않는다', () => {
  const p = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date: TODAY, time: '14:30', lang: 'ko' }, REVIEWS[0]));
  assert.ok(p.body.includes('복귀 확인이 없어요'), p.body);
  assert.ok(!p.body.includes('돌아오지 않'), p.body);
  const en = JSON.parse(pushPayload(PUSH_KIND.OVERDUE, { date: TODAY, time: '14:30', lang: 'en' }, REVIEWS[0]));
  assert.ok(en.body.includes("no confirmation yet that they're back"), en.body);
  assert.ok(!/did not return|didn't return|has not returned|hasn't returned|not back/i.test(en.body), en.body);
});

test('문구: 영어 서버 푸시 문구는 숙소 체크인과 겹치는 check-in 을 쓰지 않고, 안전 여부를 말하지 않는다', () => {
  for (const key of NEW_KEYS) {
    const en = safety[key].en;
    assert.ok(!/check.?in/i.test(en), `${key}: ${en}`);
    assert.ok(!/\bsafe|\bunsafe/i.test(en), `${key}: ${en}`);
  }
  // 복귀 확인 문구는 '확인했다'는 사실만 쓴다
  assert.equal(
    translate(PUSH_TEXT_KEY[PUSH_KIND.CONFIRMED], 'en', { time: '14:30' }),
    "Your companion confirmed they're back after the 14:30 return time",
  );
});

test('PATIENT_REMINDER: 네 언어 본문에 넣는 값은 {time} 하나이고 url 은 /today, tag 는 sh-back-<날짜>-<시각>', () => {
  const key = PUSH_TEXT_KEY[PUSH_KIND.PATIENT_REMINDER];
  assert.equal(key, 'notifications.serverPatientReminder');
  for (const lang of LANGS) {
    const raw = safety[key][lang];
    assert.deepEqual(
      [...raw.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
      ['time'],
      lang,
    );
    assert.ok(!PATIENT_FORBIDDEN[lang].test(raw), `${lang}: ${raw}`);
    assert.ok(!/[\u2013\u2014]/.test(raw), lang);
    for (const reviewed of REVIEWS) {
      const p = JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, { date: TODAY, time: '14:30', lang }, reviewed));
      assert.deepEqual(Object.keys(p).sort(), ['body', 'tag', 'title', 'url']);
      assert.equal(p.url, '/today');
      assert.equal(p.tag, 'sh-back-2026-11-20-14:30');
      assert.ok(p.body.includes('14:30'), p.body);
      for (const text of [p.title, p.body]) {
        assert.ok(!/\{\w+\}/.test(text), `자리표시자가 남았다: ${text}`);
        assert.ok(!text.includes(TODAY), text);
      }
    }
  }
  // 끼어든 다른 값은 쓰이지 않고, 형식이 틀린 시각·날짜는 문구를 만들지 않는다
  const tampered = pushPayload(PUSH_KIND.PATIENT_REMINDER, { date: TODAY, time: '14:30', lang: 'ko', place: '가상장소' });
  assert.ok(!tampered.includes('가상장소'));
  assert.equal(pushPayload(PUSH_KIND.PATIENT_REMINDER, { date: TODAY, time: '25:00', lang: 'ko' }), null);
  assert.equal(pushPayload(PUSH_KIND.PATIENT_REMINDER, { date: '20261120', time: '14:30', lang: 'ko' }), null);
});

test('PATIENT_REMINDER: 버튼 이름은 return.back 의 네 언어와 같다', () => {
  const key = PUSH_TEXT_KEY[PUSH_KIND.PATIENT_REMINDER];
  for (const lang of LANGS) {
    const button = translate('return.back', lang);
    assert.ok(safety[key][lang].includes(button), `${lang}: ${safety[key][lang]} / ${button}`);
  }
  assert.equal(
    translate(key, 'ko', { time: '18:00' }),
    "복귀 마감 18:00이에요. 돌아왔다면 앱을 열어 '돌아왔어요'를 눌러 주세요",
  );
});

test('PATIENT_REMINDER: 검수 스위치가 꺼지면 ja·zh 는 영어다', () => {
  const key = PUSH_TEXT_KEY[PUSH_KIND.PATIENT_REMINDER];
  const input = (lang) => ({ date: TODAY, time: '14:30', lang });
  for (const lang of ['ja', 'zh']) {
    const off = JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, input(lang), { ja: false, zh: false }));
    assert.equal(off.body, translate(key, 'en', { time: '14:30' }));
    assert.equal(off.title, translate(NOTIFY_TITLE_KEY, 'en'));
    const on = JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, input(lang), { ja: true, zh: true }));
    assert.equal(on.body, translate(key, lang, { time: '14:30' }));
    assert.equal(on.title, translate(NOTIFY_TITLE_KEY, lang));
  }
  for (const lang of ['ko', 'en']) {
    for (const reviewed of REVIEWS) {
      const p = JSON.parse(pushPayload(PUSH_KIND.PATIENT_REMINDER, input(lang), reviewed));
      assert.equal(p.body, translate(key, lang, { time: '14:30' }));
    }
  }
});

// ---- 보호자 푸시 ----

test('pushToGuardian: 구독이 없으면 NO_SUB 이고 보내지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { sub: null });
  const r = await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' });
  assert.deepEqual(r, { outcome: 'NO_SUB' });
  assert.equal(ctx.push.sent.length, 0);
});

test('pushToGuardian: 보낸 payload 의 언어는 구독의 lang 을 따른다', async () => {
  const key = PUSH_TEXT_KEY[PUSH_KIND.OVERDUE];
  const input = { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' };

  const en = testCtx();
  const seeded = await seed(en, { sub: { lang: 'en' } });
  assert.deepEqual(await pushToGuardian(en, seeded.watchKey, input), { outcome: 'SENT', statusClass: '2xx' });
  assert.equal(sentBody(en).body, translate(key, 'en', { time: '14:30' }));
  // 구독 원문 중 보내는 데 필요한 세 값만 넘긴다(lang·subId 는 넘기지 않는다)
  assert.deepEqual(en.push.sent[0].subscription, seeded.fixture.subscription);

  const ja = testCtx();
  const jaSeed = await seed(ja, { sub: { lang: 'ja' } });
  await pushToGuardian(ja, jaSeed.watchKey, input);
  assert.equal(sentBody(ja).body, translate(key, 'en', { time: '14:30' }), '검수 전 ja 는 영어');
  ja.reviewed = { ja: true, zh: false };
  await pushToGuardian(ja, jaSeed.watchKey, input);
  assert.equal(sentBody(ja, 1).body, translate(key, 'ja', { time: '14:30' }));
  assert.equal(sentBody(ja, 1).title, translate(NOTIFY_TITLE_KEY, 'ja'));
});

test('pushToGuardian: GONE 이면 구독을 지운다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.push.outcome = 'GONE';
  const r = await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' });
  assert.deepEqual(r, { outcome: 'GONE', statusClass: '404/410' });
  assert.equal(await readSub(ctx, watchKey), null);
});

test('pushToGuardian: GONE 을 받는 사이 새로 구독했으면 새 구독은 지우지 않고 RETRY 로 알린다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const fresh = { subId: newSubId(), ...subscriptionFixture().subscription, lang: 'en' };
  const send = ctx.push.send.bind(ctx.push);
  ctx.push.send = async (input) => {
    // 첫 구독으로 보내는 동안 보호자가 새 기기로 구독한다
    await writeSub(ctx, watchKey, fresh, '2026-11-25');
    ctx.push.outcome = 'GONE';
    return send(input);
  };
  const r = await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' });
  // 예약 처리가 권리만 돌려놓고 다시 불려 새 구독으로 보내게 한다
  assert.deepEqual(r, { outcome: 'RETRY', statusClass: '404/410' });
  assert.equal((await readSub(ctx, watchKey))?.subId, fresh.subId);
});

test('pushToGuardian: RETRY·REJECTED 는 구독을 지우지 않는다', async () => {
  for (const outcome of ['RETRY', 'REJECTED']) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    ctx.push.outcome = outcome;
    const r = await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' });
    assert.equal(r.outcome, outcome);
    assert.notEqual(await readSub(ctx, watchKey), null, outcome);
  }
});

test('pushToGuardian: 하루 20건을 넘으면 CAPPED 다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const input = { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' };
  for (let i = 0; i < 20; i += 1) assert.equal((await pushToGuardian(ctx, watchKey, input)).outcome, 'SENT', `${i + 1}번째`);
  assert.deepEqual(await pushToGuardian(ctx, watchKey, input), { outcome: 'CAPPED' });
  assert.equal(ctx.push.sent.length, 20);
});

test('pushToGuardian: 구독이 없으면 횟수를 쓰지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { sub: null });
  const input = { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' };
  for (let i = 0; i < 25; i += 1) await pushToGuardian(ctx, watchKey, input);
  // 구독이 생기면 바로 보낼 수 있다
  await writeSub(ctx, watchKey, { subId: newSubId(), ...subscriptionFixture().subscription, lang: 'ko' }, '2026-11-25');
  assert.equal((await pushToGuardian(ctx, watchKey, input)).outcome, 'SENT');
});

test('pushToGuardian: topic 은 32자이고 날짜·시각이 그대로 들어 있지 않다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' });
  await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '18:00' });
  const [first, second] = ctx.push.sent.map((s) => s.topic);
  assert.match(first, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(first, topicOf({ watchKey, date: TODAY, time: '14:30' }, SECRET));
  for (const raw of [TODAY, '20261120', '14:30', '1430', watchKey.slice(0, 16)]) assert.ok(!first.includes(raw), raw);
  assert.notEqual(first, second, '마감마다 Topic 이 다르다');
});

test('pushToGuardian: 기기 바뀜 알림과 모르는 kind 는 보내지 않고 REJECTED 다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  assert.equal((await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.DEVICE_CHANGED })).outcome, 'REJECTED');
  assert.equal((await pushToGuardian(ctx, watchKey, { kind: 'X', date: TODAY, time: '14:30' })).outcome, 'REJECTED');
  assert.equal((await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '25:00' })).outcome, 'REJECTED');
  assert.equal(ctx.push.sent.length, 0);
});

test('pushToGuardian: 푸시 어댑터가 던지면 RETRY 이고 구독을 지우지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.push.send = async () => {
    throw new Error('어댑터 실패');
  };
  const r = await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' });
  assert.deepEqual(r, { outcome: 'RETRY', statusClass: 'network' });
  assert.notEqual(await readSub(ctx, watchKey), null);
});

test('pushToGuardian: 저장소 장애는 KvError 를 그대로 던진다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  failKvWhen(ctx, () => true);
  await assert.rejects(pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '14:30' }), KvError);
});

test('pushToSubscription: 기기 바뀜 알림은 횟수 제한·Topic 이 없고 GONE 이어도 아무것도 지우지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey, fixture } = await seed(ctx, { sub: { lang: 'en' } });
  const sub = await readSub(ctx, watchKey);
  for (let i = 0; i < 25; i += 1) {
    assert.deepEqual(await pushToSubscription(ctx, sub, { kind: PUSH_KIND.DEVICE_CHANGED }), {
      outcome: 'SENT',
      statusClass: '2xx',
    });
  }
  assert.equal(ctx.push.sent.length, 25);
  assert.equal(ctx.push.sent[0].topic, undefined);
  assert.deepEqual(ctx.push.sent[0].subscription, fixture.subscription);
  const body = sentBody(ctx);
  assert.equal(body.body, translate('notifications.serverDeviceChanged', 'en'));
  assert.equal(body.tag, 'sh-watch-device');
  ctx.push.outcome = 'GONE';
  assert.equal((await pushToSubscription(ctx, sub, { kind: PUSH_KIND.DEVICE_CHANGED })).outcome, 'GONE');
  assert.notEqual(await readSub(ctx, watchKey), null, '지금 구독은 남는다');
});

test('pushToSubscription: 기기 바뀜이 아닌 kind, 구독이 없으면 보내지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const sub = await readSub(ctx, watchKey);
  assert.equal((await pushToSubscription(ctx, sub, { kind: PUSH_KIND.OVERDUE })).outcome, 'REJECTED');
  assert.deepEqual(await pushToSubscription(ctx, null, { kind: PUSH_KIND.DEVICE_CHANGED }), { outcome: 'NO_SUB' });
  assert.equal(ctx.push.sent.length, 0);
  ctx.push.send = () => {
    throw new Error('어댑터 실패');
  };
  assert.deepEqual(await pushToSubscription(ctx, sub, { kind: PUSH_KIND.DEVICE_CHANGED }), {
    outcome: 'RETRY',
    statusClass: 'network',
  });
});

// ---- 예약 걸기 ----

test('fireAtMs·lateLimitMs 는 마감 + 10분, 마감 + 60분이다', () => {
  assert.equal(fireAtMs(TODAY, '14:30'), Date.parse('2026-11-20T05:40:00Z'));
  assert.equal(lateLimitMs(TODAY, '14:30'), Date.parse('2026-11-20T06:30:00Z'));
  assert.equal(fireAtMs(TODAY, '23:55'), Date.parse('2026-11-20T15:05:00Z'));
});

test('armPending: 마감 + 10분에 예약을 걸고 메시지 id 를 기록한다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 0 });
  assert.equal(ctx.scheduler.calls.length, 1);
  const [call] = ctx.scheduler.calls;
  assert.equal(call.notBeforeMs, Date.parse('2026-11-20T05:40:00Z'));
  assert.deepEqual(call.body, { k: watchKey, d: TODAY, t: '14:30' });
  // 중복 제거 id 는 마감마다 같은 머리 + 예약마다 다른 꼬리
  const head = dedupIdOf({ watchKey, date: TODAY, time: '14:30' }, SECRET);
  assert.ok(call.dedupId.startsWith(`${head}.`), call.dedupId);
  assert.match(call.dedupId, /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{8}$/);
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, { '14:30': 'm1' });
});

test('armPending: 이미 건 시각은 다시 걸지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 0 });
  // 같은 날짜가 두 번 들어와도 한 번만 건다
  const other = testCtx();
  const seeded = await seed(other);
  assert.deepEqual(await armPending(other, seeded.watchKey, [TODAY, TODAY]), { armed: 1, failed: 0 });
  assert.equal(ctx.scheduler.calls.length, 1);
  assert.equal(other.scheduler.calls.length, 1);
});

test('armPending: 보냈거나(p: s) 보내는 중인(p: 1) 시각은 걸지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '16:00', '18:00'] });
  await setDayField(ctx, watchKey, TODAY, DAY_FIELD.pushed('14:30'), 's');
  assert.equal(await claimDayField(ctx, watchKey, TODAY, DAY_FIELD.pushed('16:00')), true);
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.pushed, day.claimed], [['14:30'], ['16:00']]);
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 0 });
  assert.deepEqual(
    ctx.scheduler.calls.map((c) => c.body.t),
    ['18:00'],
  );
});

test('armPending: 보낼 시각이 지났어도 늦은 한도 안이면 지금으로 건다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:45:00Z'); // 14:45 KST
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 0 });
  assert.equal(ctx.scheduler.calls[0].notBeforeMs, ctx.now());
});

test('armPending: 마감 + 60분이 지났으면 걸지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T06:30:00Z'); // 15:30 KST, 늦은 한도와 같은 순간
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 0 });
  assert.equal(ctx.scheduler.calls.length, 0);
  // 한도 1분 전이면 건다
  ctx.clock.set('2026-11-20T06:29:00Z');
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 0 });
});

test('armPending: 예약 실패는 failed 로 세고 기록하지 않아 다음에 다시 건다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.scheduler.fail = true;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 1 });
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, {});
  ctx.scheduler.fail = false;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 1, failed: 0 });
  assert.equal(ctx.scheduler.calls.length, 2);
});

test('armPending: 예약 어댑터가 던지거나 messageId 가 없으면 실패로 센다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '18:00'] });
  ctx.scheduler.schedule = async () => {
    throw new Error('어댑터 실패');
  };
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 2 });
  // 던진 발행도 실패한 발행이다. 잡은 자리를 돌려주고 armFail 에 센다
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '0');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), '2');
  ctx.scheduler.schedule = async () => ({ ok: true });
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 2 });
  // messageId 가 없는 응답도 같다
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '0');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), '4');
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, {});
});

test('armPending: 빠졌다 다시 들어온 마감은 중복 제거 id 가 달라 새 예약이 삼켜지지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  const { removedMessageIds } = await replaceDays(ctx, watchKey, [{ date: TODAY, deadlines: ['18:00'] }]);
  assert.deepEqual(removedMessageIds, ['m1']);
  await replaceDays(ctx, watchKey, [{ date: TODAY, deadlines: ['14:30', '18:00'] }]);
  await armPending(ctx, watchKey, [TODAY]);
  const ids = ctx.scheduler.calls.filter((c) => c.body.t === '14:30').map((c) => c.dedupId);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(ids[0].split('.')[0], ids[1].split('.')[0]);
});

test('armPending: 자정 경계, 23:55 마감은 다음 날 00:05 에 건다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['23:55'] });
  await armPending(ctx, watchKey, [TODAY]);
  assert.equal(ctx.scheduler.calls[0].notBeforeMs, Date.parse('2026-11-20T15:05:00Z'));
  // 예약이 실패한 채 자정을 넘겨도 어제 날짜로 다시 걸 수 있다(하루 1회 예약이 어제를 넣는 이유)
  const late = testCtx();
  const seeded = await seed(late, { deadlines: ['23:55'] });
  late.clock.set('2026-11-20T15:02:00Z'); // 11-21 00:02 KST
  assert.deepEqual(await armPending(late, seeded.watchKey, [TODAY]), { armed: 1, failed: 0 });
  assert.equal(late.scheduler.calls[0].notBeforeMs, Date.parse('2026-11-20T15:05:00Z'));
});

test('armPending: 날짜 기록이 없는 날짜는 건너뛴다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  assert.deepEqual(await armPending(ctx, watchKey, [TOMORROW, '2026-11-22']), { armed: 0, failed: 0 });
  assert.deepEqual(await armPending(ctx, watchKey, []), { armed: 0, failed: 0 });
});

test('armPending: 저장소 장애는 KvError 를 그대로 던진다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  failKvWhen(ctx, () => true);
  await assert.rejects(armPending(ctx, watchKey, [TODAY]), KvError);
  // 예약은 걸었는데 기록에서 실패해도 던진다
  const other = testCtx();
  const seeded = await seed(other);
  failKvWhen(other, (batch) => hasCommand(batch, 'HSET'));
  await assert.rejects(armPending(other, seeded.watchKey, [TODAY]), KvError);
});

test('armPending: 오늘 함께 있음인 날짜는 걸지 않는다(검토 B2)', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '18:00'] });
  await setDayField(ctx, watchKey, TODAY, DAY_FIELD.muted, '1');
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 0 });
  assert.deepEqual(await armIndexedDates(ctx, [TODAY]), { watches: 1, armed: 0, failed: 0 });
  assert.equal(ctx.scheduler.calls.length, 0);
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, {});
});

/** 그 시각이 든 하루 창(UTC)의 계수기 키 */
const dailyCounterKey = (ctx, bucket, watchKey, ms = ctx.now()) =>
  ctx.keys.rate(rateKeyOf({ bucket, subject: watchKey }, SECRET), Math.floor(ms / 86_400_000));

/** 지켜보기의 지금 하루 창 계수기 값(없으면 null) */
async function dailyCount(ctx, bucket, watchKey) {
  const [value] = await ctx.kv.exec([['GET', dailyCounterKey(ctx, bucket, watchKey)]]);
  return value;
}

/** 지켜보기의 지금 하루 창 arm 계수기에 닿는 INCR·DECR 배치 수를 센다. 부른 뒤의 배치만 센다 */
function countArmBatches(ctx, watchKey) {
  const key = dailyCounterKey(ctx, 'arm', watchKey);
  const seen = { INCR: 0, DECR: 0 };
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      for (const name of ['INCR', 'DECR']) if (batch.some((c) => c[0] === name && c[1] === key)) seen[name] += 1;
      return inner.exec(batch);
    },
  };
  return seen;
}

// 최종 검토(2026-11-15)에서 성공한 발행만 세게 바꿨다. 한도를 넘겨 센 것은 바로 되돌리므로 계수기는 120 에서 멈춘다(예전에는 121)
test('armPending: 지켜보기마다 하루 120건까지 발행하고, 넘으면 이번 호출의 남은 마감을 모두 실패로 센다(검토 I2)', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '15:00', '16:00'] });
  await replaceDays(ctx, watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  for (let i = 0; i < 119; i += 1) await countRate(ctx, 'arm', watchKey);
  const batches = countArmBatches(ctx, watchKey);
  // 120번째는 발행하고, 121번째에서 막히면 그날 남은 마감과 다음 날짜의 마감까지 발행하지 않는다
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 1, failed: 3 });
  // 자리를 못 잡은 뒤로는 남은 마감마다 자리를 다시 잡아 보지 않는다(120번째 INCR, 121번째 INCR 과 되돌리는 DECR 뿐)
  assert.deepEqual(batches, { INCR: 2, DECR: 1 });
  assert.deepEqual(
    ctx.scheduler.calls.map((c) => `${c.body.d} ${c.body.t}`),
    [`${TODAY} 14:30`],
  );
  // 막힌 뒤로는 계수기가 120 그대로다(넘겨 센 것은 되돌린다). 한도에 막힌 것은 실패한 발행이 아니라 armFail 에도 세지 않는다
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '120');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), null);
  // 다음 호출도 발행하지 않는다. 자리를 잡아 보는 것은 첫 마감 한 번이다
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 0, failed: 3 });
  assert.equal(ctx.scheduler.calls.length, 1);
  assert.deepEqual(batches, { INCR: 3, DECR: 2 });
  // 걸지 못한 마감은 표시가 없어 다음 창(UTC 자정 = 09:00 KST)에 다시 건다
  ctx.clock.set('2026-11-21T00:00:00Z');
  assert.deepEqual(await armPending(ctx, watchKey, [TOMORROW]), { armed: 1, failed: 0 });
});

test('armPending: 예약 업체가 실패한 발행은 arm 한도를 쓰지 않고 armFail 에 센다(최종 검토 I1)', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '15:00', '16:00'] });
  await replaceDays(ctx, watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  for (let i = 0; i < 118; i += 1) await countRate(ctx, 'arm', watchKey);
  // 장애 동안의 실패는 arm 을 늘리지 않는다
  ctx.scheduler.fail = true;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 0, failed: 4 });
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '118');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), '4');
  // 돌아오면 남은 한도(2건)만큼 건다. 성공 한도 120 은 그대로다
  ctx.scheduler.fail = false;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 2, failed: 2 });
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '120');
  const tries = ctx.scheduler.calls.length;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 0, failed: 2 });
  assert.equal(ctx.scheduler.calls.length, tries);
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '120');
});

test('armPending: 실패가 하루 40건(armFail)을 넘으면 이번 호출에서는 더 시도하지 않지만, 다음 호출의 성공은 막지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '15:00', '16:00'] });
  await replaceDays(ctx, watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  for (let i = 0; i < 40; i += 1) await hitRate(ctx, 'armFail', watchKey);
  ctx.scheduler.fail = true;
  // 41번째 실패에서 멈추고 남은 셋은 시도하지 않고 실패로 센다
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 0, failed: 4 });
  assert.equal(ctx.scheduler.calls.length, 1);
  // 장애가 이어지면 호출마다 한 번만 시도한다
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 0, failed: 4 });
  assert.equal(ctx.scheduler.calls.length, 2);
  // 예약 업체가 돌아오면 같은 창 안에서도 모두 건다
  ctx.scheduler.fail = false;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY, TOMORROW]), { armed: 4, failed: 0 });
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '4');
});

// ---- 예약 발행 한도: 먼저 세고 실패하면 되돌린다 ----

/** 발행을 조금 늦추는 예약 업체로 바꾼다. 동시에 부른 호출들이 발행이 끝나기 전에 한도를 보게 된다 */
function slowPublish(ctx, ms = 5) {
  const inner = ctx.scheduler.schedule;
  ctx.scheduler.schedule = async (args) => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
    return inner(args);
  };
}

/** 오늘부터 닷새에 마감을 하나씩 둔 지켜보기. 날짜마다 따로 부르면 호출 하나가 마감 하나를 건다 */
async function seedFiveDays(ctx) {
  const dates = [TODAY, TOMORROW, '2026-11-22', '2026-11-23', '2026-11-24'];
  const { watchKey } = await seed(ctx, { deadlines: null });
  await replaceDays(
    ctx,
    watchKey,
    dates.map((date) => ({ date, deadlines: ['14:30'] })),
  );
  return { watchKey, dates };
}

test('armPending: 동시에 걸어도 예약 업체가 받은 발행은 하루 120건을 넘지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey, dates } = await seedFiveDays(ctx);
  for (let i = 0; i < 119; i += 1) await countRate(ctx, 'arm', watchKey);
  slowPublish(ctx);
  // 남은 자리는 하나다. 서로 다른 날짜를 거는 호출 다섯이 함께 들어온다
  const results = await Promise.all(dates.map((date) => armPending(ctx, watchKey, [date])));
  assert.equal(ctx.scheduler.calls.length, 1);
  assert.equal(
    results.reduce((sum, r) => sum + r.armed, 0),
    1,
  );
  // 자리를 못 잡은 호출은 시도하지 않고 failed 로 센다
  for (const r of results) assert.equal(r.armed + r.failed, 1);
  // 넘겨 센 것은 모두 되돌려 계수기는 한도 값 그대로다
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '120');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), null);
  let armedDays = 0;
  for (const date of dates) armedDays += Object.keys((await readDay(ctx, watchKey, date)).armed).length;
  assert.equal(armedDays, 1);
});

test('armPending: 동시 호출 가운데 자리를 잡은 발행이 실패하면 자리가 돌아와 다음 호출이 건다', async () => {
  const ctx = testCtx();
  const { watchKey, dates } = await seedFiveDays(ctx);
  for (let i = 0; i < 119; i += 1) await countRate(ctx, 'arm', watchKey);
  slowPublish(ctx);
  ctx.scheduler.fail = true;
  const results = await Promise.all(dates.map((date) => armPending(ctx, watchKey, [date])));
  // 자리를 잡은 호출 하나만 발행을 시도했고 실패했다. 나머지는 자리를 못 잡아 시도하지 않았다
  assert.equal(ctx.scheduler.calls.length, 1);
  for (const r of results) assert.deepEqual(r, { armed: 0, failed: 1 });
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '119');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), '1');
  // 예약 업체가 돌아오면 다음 호출이 남은 자리 하나를 쓴다
  ctx.scheduler.fail = false;
  assert.deepEqual(await armPending(ctx, watchKey, dates), { armed: 1, failed: 4 });
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '120');
});

test('armPending: 발행하는 동안 자리를 잡아 두고, 실패한 발행은 자리를 돌려준다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '18:00'] });
  for (let i = 0; i < 5; i += 1) await countRate(ctx, 'arm', watchKey);
  const during = [];
  const inner = ctx.scheduler.schedule;
  ctx.scheduler.schedule = async (args) => {
    during.push(await dailyCount(ctx, 'arm', watchKey));
    return inner(args);
  };
  ctx.scheduler.fail = true;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 2 });
  // 발행 전에 먼저 세어 발행 중에는 하나 늘어 있고, 실패하면 발행 전 값으로 돌아온다
  assert.deepEqual(during, ['6', '6']);
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '5');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), '2');
  // 성공한 발행은 잡은 자리를 그대로 둔다(따로 한 번 더 세지 않는다)
  ctx.scheduler.fail = false;
  during.length = 0;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 2, failed: 0 });
  assert.deepEqual(during, ['6', '7']);
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '7');

  // 한 번도 걸지 못한 지켜보기는 계수기가 0 으로 남고, 그 키에도 만료(창 길이 + 60초)가 걸려 있다
  const fresh = testCtx();
  const f = await seed(fresh);
  const key = dailyCounterKey(fresh, 'arm', f.watchKey);
  fresh.scheduler.fail = true;
  assert.deepEqual(await armPending(fresh, f.watchKey, [TODAY]), { armed: 0, failed: 1 });
  assert.deepEqual(await fresh.kv.exec([['GET', key]]), ['0']);
  fresh.clock.advanceMin(24 * 60);
  assert.deepEqual(await fresh.kv.exec([['GET', key]]), ['0']);
  fresh.clock.advanceMin(1);
  assert.deepEqual(await fresh.kv.exec([['GET', key]]), [null]);
});

test('armPending: 발행하는 사이 창이 바뀌어도 자리를 잡은 창의 계수기만 움직이고, 새 창의 계수기는 생기지 않는다', async () => {
  /** 23:59:59Z(하루 창의 마지막 1초)에 자리를 잡고, 발행하는 사이 시계가 다음 날 00:00:02Z 로 넘어간다 */
  async function acrossMidnight(ok) {
    const ctx = testCtx({ at: '2026-11-20T23:59:59Z' }); // 11-21 08:59:59 KST
    const { watchKey } = await seed(ctx, { date: TOMORROW, deadlines: ['14:30'] });
    for (let i = 0; i < 7; i += 1) await countRate(ctx, 'arm', watchKey);
    const oldKey = dailyCounterKey(ctx, 'arm', watchKey);
    const newKey = dailyCounterKey(ctx, 'arm', watchKey, Date.parse('2026-11-21T00:00:02Z'));
    assert.notEqual(oldKey, newKey);
    const inner = ctx.scheduler.schedule;
    let during = null;
    ctx.scheduler.schedule = async (args) => {
      during = await ctx.kv.exec([['GET', oldKey], ['GET', newKey]]);
      ctx.clock.set('2026-11-21T00:00:02Z');
      return ok ? inner(args) : { ok: false };
    };
    const result = await armPending(ctx, watchKey, [TOMORROW]);
    const after = await ctx.kv.exec([['GET', oldKey], ['GET', newKey]]);
    return { ctx, watchKey, result, during, after };
  }

  // 실패: 옛 창의 계수기가 발행 전 값으로 돌아가고, 새 창에 -1 짜리 계수기가 생기지 않는다
  const failed = await acrossMidnight(false);
  assert.deepEqual(failed.result, { armed: 0, failed: 1 });
  assert.deepEqual(failed.during, ['8', null]);
  assert.deepEqual(failed.after, ['7', null]);
  // 실패는 지금 창의 armFail 에 센다(실패 한도 처리는 그대로다)
  assert.equal(await dailyCount(failed.ctx, 'armFail', failed.watchKey), '1');
  // 새 창의 첫 발행은 1 부터 센다
  failed.ctx.scheduler.schedule = async () => ({ ok: true, messageId: 'm-next' });
  assert.deepEqual(await armPending(failed.ctx, failed.watchKey, [TOMORROW]), { armed: 1, failed: 0 });
  assert.equal(await dailyCount(failed.ctx, 'arm', failed.watchKey), '1');

  // 성공: 자리는 잡은 창에 남고 새 창에는 세지 않는다
  const sent = await acrossMidnight(true);
  assert.deepEqual(sent.result, { armed: 1, failed: 0 });
  assert.deepEqual(sent.after, ['8', null]);
});

test('armPending: 자리를 돌려주다 저장소가 실패하면 KvError 를 던지고, 그 자리 1건은 그날 창에 남는다', async () => {
  const isUnavailable = (err) => err instanceof KvError && err.code === 'KV_UNAVAILABLE';
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '18:00'] });
  const inner = ctx.kv;
  ctx.scheduler.fail = true;
  failKvWhen(ctx, (batch) => hasCommand(batch, 'DECR'));
  // 다른 저장소 장애와 같이 그대로 던진다(마감 올리기와 하루 1회 예약은 처리기가 503 으로 바꾼다). 남은 마감은 시도하지 않는다
  await assert.rejects(armPending(ctx, watchKey, [TODAY]), isUnavailable);
  assert.equal(ctx.scheduler.calls.length, 1);
  // 하루 1회 예약도 그대로 던진다
  await assert.rejects(armIndexedDates(ctx, [TODAY]), isUnavailable);
  assert.equal(ctx.scheduler.calls.length, 2);
  ctx.kv = inner;
  // 돌려주지 못한 자리가 호출마다 1건씩 남았다. 실패 계수(armFail)와 걸림 표시는 쓰지 않았다
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '2');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), null);
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, {});
  // 저장소와 예약 업체가 돌아오면 다음 호출이 건다. 남은 자리만큼 그날 덜 걸 뿐이다
  ctx.scheduler.fail = false;
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 2, failed: 0 });
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '4');

  // 한도를 넘겨 센 것을 되돌리다 실패해도 던진다. 계수기는 한도를 넘은 값으로 남고 그 창은 막힌 채다(더 걸지 않는 방향)
  const over = testCtx();
  const o = await seed(over);
  for (let i = 0; i < 120; i += 1) await countRate(over, 'arm', o.watchKey);
  const overInner = over.kv;
  failKvWhen(over, (batch) => hasCommand(batch, 'DECR'));
  await assert.rejects(armPending(over, o.watchKey, [TODAY]), isUnavailable);
  over.kv = overInner;
  assert.equal(await dailyCount(over, 'arm', o.watchKey), '121');
  assert.deepEqual(await armPending(over, o.watchKey, [TODAY]), { armed: 0, failed: 1 });
  assert.equal(await dailyCount(over, 'arm', o.watchKey), '121');
  assert.equal(over.scheduler.calls.length, 0);
});

test('armPending: 자리를 못 잡은 호출은 그 뒤 다른 호출이 자리를 돌려줘도 이번 호출에서는 다시 잡지 않는다(보호자 먼저)', async () => {
  /**
   * 계수기 119. 호출 X(오늘 14:30)가 마지막 자리를 잡고 발행하는 동안, 환자 구독이 있는 호출 Y(내일)가 보호자 첫 마감에서
   * 자리를 못 잡는다. Y 가 넘겨 센 것을 되돌린 바로 뒤 X 의 발행이 실패해 자리가 돌아온다. Y 가 그 자리를 다시 잡으면
   * 보호자 마감을 건너뛰고 뒤 마감이나 환자 예약만 걸게 된다.
   */
  async function run(deadlines) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await replaceDays(ctx, watchKey, [{ date: TOMORROW, deadlines }]);
    for (let i = 0; i < 119; i += 1) await countRate(ctx, 'arm', watchKey);
    let enterX;
    const xPublishing = new Promise((resolve) => {
      enterX = resolve;
    });
    let releaseX;
    const yCapped = new Promise((resolve) => {
      releaseX = resolve;
    });
    const inner = ctx.scheduler.schedule;
    ctx.scheduler.schedule = async (args) => {
      if (args.body.d !== TODAY) return inner(args);
      ctx.scheduler.calls.push(args);
      enterX();
      await yCapped;
      return { ok: false };
    };
    const x = armPending(ctx, watchKey, [TODAY]);
    await xPublishing;
    // X 는 환자 구독이 없을 때 읽었다. Y 부터 환자 줄도 본다
    const { subscription } = subscriptionFixture();
    await writeSub(ctx, watchKey, { subId: newSubId(), ...subscription, lang: 'ko' }, '2026-11-25', { role: SUB_ROLE.PATIENT });
    // Y 의 첫 되돌리기(DECR) 배치가 끝나면 X 를 실패로 끝내고, X 가 자리를 돌려줄 때까지 Y 를 붙잡는다
    let undone = false;
    const kvInner = ctx.kv;
    ctx.kv = {
      async exec(batch) {
        const out = await kvInner.exec(batch);
        if (!undone && hasCommand(batch, 'DECR')) {
          undone = true;
          releaseX();
          await x;
        }
        return out;
      },
    };
    const y = await armPending(ctx, watchKey, [TOMORROW]);
    assert.deepEqual(await x, { armed: 0, failed: 1 });
    return { ctx, watchKey, y };
  }

  for (const deadlines of [['10:00'], ['10:00', '11:00']]) {
    const { ctx, watchKey, y } = await run(deadlines);
    // Y 는 발행을 시도하지 않았다. 보호자·환자 모두 걸림 표시가 없다
    assert.deepEqual(y, { armed: 0, failed: deadlines.length * 2 }, deadlines.join(','));
    assert.deepEqual(
      ctx.scheduler.calls.filter((c) => c.body.d === TOMORROW),
      [],
    );
    const day = await readDay(ctx, watchKey, TOMORROW);
    assert.deepEqual(day.armed, {});
    assert.deepEqual(day.patientArmed, {});
    // 돌아온 자리는 남아 있어 다음 호출이 보호자 첫 마감부터 건다
    assert.equal(await dailyCount(ctx, 'arm', watchKey), '119');
  }
});

test('armPending: 자리를 잡는 배치가 저장소에서 실행된 뒤 응답을 잃으면 KvError 를 던지고, 그 자리 1건은 그날 창에 남는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const key = dailyCounterKey(ctx, 'arm', watchKey);
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      const out = await inner.exec(batch);
      // 저장소는 실행했지만 응답이 오지 않는다(시간 초과 등)
      if (batch.some((c) => c[0] === 'INCR' && c[1] === key)) throw new KvError('KV_UNAVAILABLE');
      return out;
    },
  };
  await assert.rejects(armPending(ctx, watchKey, [TODAY]), KvError);
  ctx.kv = inner;
  assert.equal(ctx.scheduler.calls.length, 0);
  assert.equal(await dailyCount(ctx, 'arm', watchKey), '1');
  assert.equal(await dailyCount(ctx, 'armFail', watchKey), null);
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, {});
});

test('armIndexedDates: 하루 발행 한도는 지켜보기마다 따로 센다', async () => {
  const ctx = testCtx();
  const capped = await seed(ctx, { deadlines: ['14:30', '15:00'] });
  const other = await seed(ctx, { watchId: OTHER_WATCH_ID, deadlines: ['14:30', '15:00'] });
  for (let i = 0; i < 120; i += 1) await hitRate(ctx, 'arm', capped.watchKey);
  assert.deepEqual(await armIndexedDates(ctx, [TODAY]), { watches: 2, armed: 2, failed: 2 });
  assert.deepEqual(
    ctx.scheduler.calls.map((c) => c.body.k),
    [other.watchKey, other.watchKey],
  );
});

test('armIndexedDates: 색인의 지켜보기를 돌며 걸고, 날짜 기록이 없는 항목은 색인에서 뺀다', async () => {
  const ctx = testCtx();
  const a = await seed(ctx, { deadlines: ['14:30', '18:00'] });
  await replaceDays(ctx, a.watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  // 날짜 기록이 사라졌는데 색인에 남은 항목
  const ghost = watchKeyOf(OTHER_WATCH_ID, SECRET);
  await ctx.kv.exec([['SADD', ctx.keys.index(TODAY), ghost]]);
  assert.ok((await indexMembers(ctx, TODAY)).includes(ghost));

  const r = await armIndexedDates(ctx, [TODAY, TOMORROW]);
  assert.deepEqual(r, { watches: 1, armed: 3, failed: 0 });
  assert.deepEqual(
    ctx.scheduler.calls.map((c) => `${c.body.d} ${c.body.t}`).sort(),
    ['2026-11-20 14:30', '2026-11-20 18:00', '2026-11-21 10:00'],
  );
  assert.ok(ctx.scheduler.calls.every((c) => c.body.k === a.watchKey));
  assert.deepEqual(await indexMembers(ctx, TODAY), [a.watchKey]);
  // 다시 돌려도 더 걸지 않는다
  assert.deepEqual(await armIndexedDates(ctx, [TODAY, TOMORROW]), { watches: 1, armed: 0, failed: 0 });
});

test('armIndexedDates: 한 지켜보기의 실패가 나머지를 막지 않고, KvError 는 던진다', async () => {
  const ctx = testCtx();
  const a = await seed(ctx);
  const b = await seed(ctx, { watchId: OTHER_WATCH_ID, deadlines: ['16:00'] });
  const inner = ctx.scheduler.schedule;
  ctx.scheduler.schedule = async (args) => {
    if (args.body.k === a.watchKey) throw new Error('어댑터 실패');
    return inner(args);
  };
  assert.deepEqual(await armIndexedDates(ctx, [TODAY]), { watches: 2, armed: 1, failed: 1 });
  assert.equal((await readDay(ctx, b.watchKey, TODAY)).armed['16:00'], 'm1');

  failKvWhen(ctx, (batch) => hasCommand(batch, 'SMEMBERS'));
  await assert.rejects(armIndexedDates(ctx, [TODAY]), KvError);
});

test('armIndexedDates: 한 지켜보기의 저장소 쓰기가 KvError 가 아닌 오류로 던져도 failed 로 세고 다른 지켜보기는 건다', async () => {
  const ctx = testCtx();
  const a = await seed(ctx);
  const b = await seed(ctx, { watchId: OTHER_WATCH_ID, deadlines: ['16:00'] });
  const aDay = ctx.keys.day(a.watchKey, TODAY);
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      // a 의 걸림 표시를 쓰는 배치만 예상 못 한 오류로 실패한다(예약은 이미 걸린 뒤다)
      if (batch.some((c) => c[0] === 'HSET' && c[1] === aDay)) throw new Error('예상 못 한 오류');
      return inner.exec(batch);
    },
  };
  assert.deepEqual(await armIndexedDates(ctx, [TODAY]), { watches: 2, armed: 1, failed: 1 });
  assert.deepEqual((await readDay(ctx, a.watchKey, TODAY)).armed, {});
  assert.deepEqual(Object.keys((await readDay(ctx, b.watchKey, TODAY)).armed), ['16:00']);
});

test('armIndexedDates: 지켜보기 레코드가 없거나 출국일 뒤 날짜면 걸지 않고 색인에서 뺀다', async () => {
  // 지켜보기 레코드가 먼저 사라지고 날짜 기록과 색인만 남은 경우
  const gone = testCtx();
  const g = await seed(gone, { deadlines: ['14:30'] });
  await gone.kv.exec([['DEL', gone.keys.watch(g.watchKey)]]);
  assert.deepEqual(await armIndexedDates(gone, [TODAY]), { watches: 0, armed: 0, failed: 0 });
  assert.equal(gone.scheduler.calls.length, 0);
  assert.deepEqual(await indexMembers(gone, TODAY), []);

  // 출국일(2026-11-25) 뒤 날짜의 기록. 출국일 당일은 건다
  const after = testCtx();
  const w = await seed(after, { deadlines: null });
  await replaceDays(after, w.watchKey, [
    { date: '2026-11-25', deadlines: ['09:00'] },
    { date: '2026-11-26', deadlines: ['09:00'] },
  ]);
  after.clock.set('2026-11-24T15:30:00Z'); // 2026-11-25 00:30 KST
  assert.deepEqual(await armIndexedDates(after, ['2026-11-25', '2026-11-26']), { watches: 1, armed: 1, failed: 0 });
  assert.deepEqual(
    after.scheduler.calls.map((c) => c.body.d),
    ['2026-11-25'],
  );
  assert.deepEqual(await indexMembers(after, '2026-11-26'), []);
  assert.deepEqual(await indexMembers(after, '2026-11-25'), [w.watchKey]);
});

test('armIndexedDates: 지켜보기 레코드는 한 번 부를 때 watchKey 마다 한 번만 읽는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await replaceDays(ctx, watchKey, [{ date: TOMORROW, deadlines: ['10:00'] }]);
  const watchReads = [];
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      for (const c of batch) if (c[0] === 'GET' && c[1] === ctx.keys.watch(watchKey)) watchReads.push(c);
      return inner.exec(batch);
    },
  };
  assert.deepEqual(await armIndexedDates(ctx, [TODAY, TOMORROW]), { watches: 1, armed: 2, failed: 0 });
  assert.equal(watchReads.length, 1);
});

test('armIndexedDates: 시작에서 45초가 지나면 남은 마감은 시도하지도 세지도 않고 partial 로 알린다(최종 검토 M5)', async () => {
  assert.equal(CRON_BUDGET_MS, 45_000);
  /** 발행 하나가 10초 걸리는 느린 예약 업체로 바꾸고 원래 것을 돌려준다 */
  const slowScheduler = (target) => {
    const original = target.scheduler.schedule;
    target.scheduler.schedule = async (args) => {
      target.clock.set(new Date(target.now() + 10_000).toISOString());
      return original(args);
    };
    return original;
  };
  const ctx = testCtx();
  const a = await seed(ctx, { deadlines: ['14:30', '15:00', '16:00', '17:00'] });
  const b = await seed(ctx, { watchId: OTHER_WATCH_ID, deadlines: ['14:30', '15:00', '16:00', '17:00'] });
  const inner = slowScheduler(ctx);
  const first = await armIndexedDates(ctx, [TODAY, TOMORROW]);
  // 0·10·20·30·40초에 시작한 다섯 건은 걸고, 50초에 멈춘다. 멈춘 뒤의 마감은 failed 로도 세지 않는다
  assert.deepEqual(first, { watches: 2, armed: 5, failed: 0, partial: true });
  assert.equal(ctx.scheduler.calls.length, 5);
  const armedPerWatch = [];
  for (const { watchKey } of [a, b]) armedPerWatch.push(Object.keys((await readDay(ctx, watchKey, TODAY)).armed).length);
  assert.deepEqual(armedPerWatch.sort(), [1, 4]);
  // 다음 실행이 남은 것을 건다
  ctx.scheduler.schedule = inner;
  assert.deepEqual(await armIndexedDates(ctx, [TODAY, TOMORROW]), { watches: 2, armed: 3, failed: 0 });
  // 마감 올리기(armPending)에는 시간 예산이 없다
  const slow = testCtx();
  const s = await seed(slow, { deadlines: ['14:30', '15:00', '16:00', '17:00', '18:00', '19:00'] });
  slowScheduler(slow);
  assert.deepEqual(await armPending(slow, s.watchKey, [TODAY]), { armed: 6, failed: 0 });
});

test('cancelMessages 는 예약 업체가 실패해도 던지지 않는다', async () => {
  const ctx = testCtx();
  const seen = [];
  ctx.scheduler.cancel = async (id) => {
    seen.push(id);
    if (id === 'm1') throw new Error('어댑터 실패');
    return false;
  };
  assert.equal(await cancelMessages(ctx, ['m1', 'm2', 'm2']), undefined);
  assert.deepEqual(seen.sort(), ['m1', 'm2']);
  ctx.scheduler.cancel = () => {
    throw new Error('동기 실패');
  };
  assert.equal(await cancelMessages(ctx, ['m3']), undefined);
  assert.equal(await cancelMessages(ctx, []), undefined);
  assert.equal(await cancelMessages(ctx, null), undefined);
  // 기본 기록기로는 그대로 취소된다
  const plain = testCtx();
  await cancelMessages(plain, ['m7', 'm8']);
  assert.deepEqual(plain.scheduler.cancelled.sort(), ['m7', 'm8']);
});

// ---- 예약 처리 ----

test('processDue: 확인이 없으면 한 번 보낸다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z'); // 14:40 KST
  const r = await processDue(ctx, due(watchKey));
  assert.deepEqual(r, { outcome: DUE_OUTCOME.SENT, retry: false, statusClass: '2xx' });
  assert.equal(ctx.push.sent.length, 1);
  const body = sentBody(ctx);
  assert.equal(body.body, translate(PUSH_TEXT_KEY[PUSH_KIND.OVERDUE], 'ko', { time: '14:30' }));
  // tag 끝의 8자는 그 지켜보기의 보호자 구독 id 를 줄인 값이다
  const { subId } = await readSub(ctx, watchKey);
  assert.equal(body.tag, `sh-watch-2026-11-20-14:30-${watchTagPart(subId)}`);
  assert.match(body.tag, /^sh-watch-2026-11-20-14:30-[0-9a-f]{8}$/);
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).pushed, ['14:30']);
  // 결과에 식별 값·날짜·시각·태그의 구분 값이 없다
  const blob = JSON.stringify(r);
  for (const raw of [watchKey, TODAY, '14:30', subId, watchTagPart(subId), 'sh-watch']) assert.ok(!blob.includes(raw), raw);
  // 구독 id 원문과 구분 값은 암호화되는 payload 의 tag 말고는 나가지 않는다: Topic, 예약 본문, 중복 제거 id 에 없다
  const outside = JSON.stringify([ctx.push.sent[0].topic, ctx.push.sent[0].subscription, ctx.scheduler.calls]);
  for (const raw of [subId, watchTagPart(subId)]) assert.ok(!outside.includes(raw), raw);
  assert.ok(!ctx.push.sent[0].payload.includes(subId), 'payload 에 구독 id 원문이 있다');
});

test('processDue: 한 기기에서 구독한 두 지켜보기의 같은 분 마감 푸시는 tag 가 달라 서로 갈아 끼우지 않는다', async () => {
  const ctx = testCtx();
  const first = await seed(ctx, { sub: null });
  const second = await seed(ctx, { watchId: OTHER_WATCH_ID, sub: null });
  // 같은 휴대폰의 브라우저 구독 하나로 두 환자를 구독했다(구독 id 는 지켜보기마다 다르다)
  const { subscription } = subscriptionFixture();
  await writeSub(ctx, first.watchKey, { subId: newSubId(), ...subscription, lang: 'ko' }, '2026-11-25');
  await writeSub(ctx, second.watchKey, { subId: newSubId(), ...subscription, lang: 'ko' }, '2026-11-25');
  ctx.clock.set('2026-11-20T05:40:00Z'); // 14:40 KST
  assert.equal((await processDue(ctx, due(first.watchKey))).outcome, DUE_OUTCOME.SENT);
  assert.equal((await processDue(ctx, due(second.watchKey))).outcome, DUE_OUTCOME.SENT);
  assert.equal(ctx.push.sent.length, 2);
  assert.deepEqual(ctx.push.sent[0].subscription, ctx.push.sent[1].subscription, '같은 기기로 갔다');
  const [tagA, tagB] = [sentBody(ctx, 0).tag, sentBody(ctx, 1).tag];
  assert.equal(tagA, await tagOfSub(ctx, first.watchKey));
  assert.equal(tagB, await tagOfSub(ctx, second.watchKey));
  assert.notEqual(tagA, tagB, '두 환자의 마감 지남이 알림 칸에 따로 남는다');
  // 날짜·시각 부분은 같다: 다른 것은 끝의 구분 값뿐이다
  assert.equal(tagA.slice(0, -9), tagB.slice(0, -9));
  assert.equal(tagA.slice(0, -9), 'sh-watch-2026-11-20-14:30');
});

test('복귀 확인: 같은 구독이면 마감 지남과 tag 가 같아 갈아 끼우고, 다른 환자의 마감 지남은 건드리지 않는다', async () => {
  const ctx = testCtx();
  const first = await seed(ctx, { sub: null });
  const second = await seed(ctx, { watchId: OTHER_WATCH_ID, sub: null });
  const { subscription } = subscriptionFixture();
  await writeSub(ctx, first.watchKey, { subId: newSubId(), ...subscription, lang: 'ko' }, '2026-11-25');
  await writeSub(ctx, second.watchKey, { subId: newSubId(), ...subscription, lang: 'ko' }, '2026-11-25');
  ctx.clock.set('2026-11-20T05:40:00Z');
  await processDue(ctx, due(first.watchKey));
  await processDue(ctx, due(second.watchKey));
  // 첫 환자가 '돌아왔어요'를 눌렀다
  assert.equal(await pushConfirmedOnce(ctx, first.watchKey, TODAY, '14:30'), 'SENT');
  assert.equal(ctx.push.sent.length, 3);
  const [overdueA, overdueB, confirmedA] = [0, 1, 2].map((i) => sentBody(ctx, i));
  assert.equal(confirmedA.body, translate(PUSH_TEXT_KEY[PUSH_KIND.CONFIRMED], 'ko', { time: '14:30' }));
  assert.equal(confirmedA.tag, overdueA.tag, '같은 환자의 마감 지남을 갈아 끼운다');
  assert.equal(confirmedA.tag.slice(-8), watchTagPart((await readSub(ctx, first.watchKey)).subId));
  assert.notEqual(confirmedA.tag, overdueB.tag, '다른 환자의 마감 지남 줄은 남는다');
});

test('복귀 확인: 마감 지남을 보낸 뒤 다시 구독하면 구독 id 가 바뀌어 복귀 확인의 tag 가 달라진다(받아들인 동작)', async () => {
  // 서버는 같은 주소의 다시 구독에도 구독 id 를 새로 만든다(guardian.js subscribeGuardian). 그래서 마감 지남과 복귀 확인 사이에
  // 다시 구독이 끼면 복귀 확인이 마감 지남 줄을 갈아 끼우지 못하고 두 줄이 된다. 알림이 늘어나는 방향이라 받아들였다
  // (docs/engineering-notes.md). 다시 구독 뒤에도 tag 를 유지하려면 저장이나 계약을 바꿔야 한다
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { sub: null });
  const { subscription } = subscriptionFixture();
  const first = await subscribeGuardian(ctx, { watchId: IDS.watchId, subscription, lang: 'ko' });
  assert.equal(first.ok, true);
  ctx.clock.set('2026-11-20T05:40:00Z');
  assert.equal((await processDue(ctx, due(watchKey))).outcome, DUE_OUTCOME.SENT);
  const overdue = sentBody(ctx, 0);
  assert.equal(overdue.tag, watchNotificationTag(TODAY, '14:30', watchTagPart(first.subId)));

  // 같은 기기가 다시 구독한다(언어 바뀜의 다시 맞추기, 다시 켜기, 다시 받기)
  const second = await subscribeGuardian(ctx, { watchId: IDS.watchId, subscription, lang: 'en' });
  assert.equal(second.ok, true);
  assert.notEqual(second.subId, first.subId);
  assert.equal(ctx.push.sent.length, 1, '같은 기기라 기기 바뀜 알림은 없다');

  ctx.clock.set('2026-11-20T05:45:00Z');
  const back = await markBack(ctx, { watchId: IDS.watchId, writeToken: IDS.writeToken, date: TODAY, by: '14:30' });
  assert.equal(back.ok, true);
  assert.equal(ctx.push.sent.length, 2);
  const confirmed = sentBody(ctx, 1);
  assert.equal(confirmed.body, translate(PUSH_TEXT_KEY[PUSH_KIND.CONFIRMED], 'en', { time: '14:30' }));
  assert.equal(confirmed.tag, watchNotificationTag(TODAY, '14:30', watchTagPart(second.subId)));
  assert.notEqual(confirmed.tag, overdue.tag, '두 줄이 된다(유실은 아니다)');
});

test('processDue: 같은 예약이 두 번 와도 한 번만 보낸다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SENT');
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: DUE_OUTCOME.SKIP_DUP, retry: false });
  assert.equal(ctx.push.sent.length, 1);
});

test('processDue: 동시에 두 번 불러도 한 번만 보낸다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  const results = await Promise.all([processDue(ctx, due(watchKey)), processDue(ctx, due(watchKey))]);
  assert.deepEqual(results.map((r) => r.outcome).sort(), ['SENT', 'SKIP_DUP']);
  assert.ok(results.every((r) => r.retry === false));
  assert.equal(ctx.push.sent.length, 1);
});

test('processDue: 판정표의 건너뛰기', async () => {
  const cases = [
    {
      expect: 'SKIP_OFF',
      async prepare(ctx) {
        const { watchKey } = await seed(ctx);
        ctx.enabled = false;
        return due(watchKey);
      },
    },
    {
      expect: 'SKIP_NO_WATCH',
      async prepare() {
        return due(watchKeyOf(OTHER_WATCH_ID, SECRET));
      },
    },
    {
      expect: 'SKIP_NO_WATCH',
      async prepare() {
        return due('형식이-틀린-키');
      },
    },
    {
      expect: 'SKIP_CHANGED', // 마감이 빠짐
      async prepare(ctx) {
        const { watchKey } = await seed(ctx, { deadlines: ['18:00'] });
        return due(watchKey);
      },
    },
    {
      expect: 'SKIP_CHANGED', // 날짜 기록이 없음
      async prepare(ctx) {
        const { watchKey } = await seed(ctx, { deadlines: null });
        return due(watchKey);
      },
    },
    {
      expect: 'SKIP_CHANGED', // 형식이 틀린 시각
      async prepare(ctx) {
        const { watchKey } = await seed(ctx);
        return due(watchKey, '25:00');
      },
    },
    {
      expect: 'SKIP_CONFIRMED',
      async prepare(ctx) {
        const { watchKey } = await seed(ctx);
        await setDayField(ctx, watchKey, TODAY, DAY_FIELD.confirmed('14:30'), '1');
        await setDayField(ctx, watchKey, TODAY, DAY_FIELD.muted, '1'); // 위 줄이 먼저다
        return due(watchKey);
      },
    },
    {
      expect: 'SKIP_MUTED',
      async prepare(ctx) {
        const { watchKey } = await seed(ctx);
        await setDayField(ctx, watchKey, TODAY, DAY_FIELD.muted, '1');
        return due(watchKey);
      },
    },
    {
      expect: 'SKIP_EARLY',
      at: '2026-11-20T05:39:00Z', // 14:39:00 KST
      async prepare(ctx) {
        return due((await seed(ctx)).watchKey);
      },
    },
    {
      expect: 'SKIP_LATE',
      at: '2026-11-20T06:30:00Z', // 15:30 KST
      async prepare(ctx) {
        return due((await seed(ctx)).watchKey);
      },
    },
    {
      expect: 'SKIP_NO_SUB',
      async prepare(ctx) {
        return due((await seed(ctx, { sub: null })).watchKey);
      },
    },
  ];
  for (const c of cases) {
    const ctx = testCtx();
    const input = await c.prepare(ctx);
    ctx.clock.set(c.at ?? '2026-11-20T05:40:00Z');
    const r = await processDue(ctx, input);
    // 일찍 온 예약만 다시 부르게 한다(걸림 표시가 남아 다른 경로가 다시 걸지 않기 때문이다)
    assert.deepEqual(r, { outcome: c.expect, retry: c.expect === 'SKIP_EARLY' }, c.expect);
    assert.equal(ctx.push.sent.length, 0, c.expect);
    // 권리를 얻기 전에 멈췄으므로 보냄 표시가 남지 않는다
    if (input.watchKey.length === 43) {
      const day = await readDay(ctx, input.watchKey, TODAY);
      assert.deepEqual(day?.pushed ?? [], [], c.expect);
      assert.deepEqual(day?.claimed ?? [], [], c.expect);
    }
  }
});

test('processDue: 일찍 온 예약은 retry 가 참이고 걸림 표시를 남긴다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set('2026-11-20T05:39:00Z'); // 14:39:00 KST, 보낼 시각 1분 전
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_EARLY', retry: true });
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, { '14:30': 'm1' });
  // 예약 업체가 다시 부르면 보낸다
  ctx.clock.set('2026-11-20T05:40:00Z');
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SENT');
});

test('processDue: 마감 + 9분 30초부터는 보낸다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:39:29Z');
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_EARLY', retry: true });
  assert.equal(fireAtMs(TODAY, '14:30') - EARLY_TOLERANCE_MS, Date.parse('2026-11-20T05:39:30Z'));
  ctx.clock.set('2026-11-20T05:39:30Z');
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SENT');
  // 늦은 한도 1초 전까지 보낸다
  const late = testCtx();
  const seeded = await seed(late);
  late.clock.set('2026-11-20T06:29:59Z');
  assert.equal((await processDue(late, due(seeded.watchKey))).outcome, 'SENT');
});

test('processDue: 자정 경계, 어제 23:55 마감은 다음 날 00:05 에 보낸다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['23:55'] });
  ctx.clock.set('2026-11-20T15:05:00Z'); // 11-21 00:05 KST
  assert.deepEqual(await processDue(ctx, due(watchKey, '23:55')), { outcome: 'SENT', retry: false, statusClass: '2xx' });
  assert.equal(sentBody(ctx).tag, await tagOfSub(ctx, watchKey, '23:55'));
  assert.match(sentBody(ctx).tag, /^sh-watch-2026-11-20-23:55-[0-9a-f]{8}$/, '날짜는 마감의 날짜다');
});

test('processDue: 푸시 서비스가 RETRY 면 권리를 돌려놓고 retry 가 참이다. 다시 부르면 보낸다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  ctx.push.outcome = 'RETRY';
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'RETRY', retry: true, statusClass: '5xx' });
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).pushed, []);
  ctx.push.outcome = 'SENT';
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SENT');
  assert.equal(ctx.push.sent.length, 2);
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SKIP_DUP');
});

test('processDue: GONE 이면 구독을 지우고 다시 부르지 않게 한다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  ctx.push.outcome = 'GONE';
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SUB_GONE', retry: false, statusClass: '404/410' });
  assert.equal(await readSub(ctx, watchKey), null);
  assert.equal(ctx.push.sent.length, 1);
});

test('processDue: REJECTED 는 다시 부르지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  ctx.push.outcome = 'REJECTED';
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SEND_REJECTED', retry: false, statusClass: '4xx' });
  assert.notEqual(await readSub(ctx, watchKey), null);
});

test('processDue: 하루 한도를 넘으면 SKIP_CAP 이고 다시 부르지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  for (let i = 0; i < 20; i += 1) await hitRate(ctx, 'push', watchKey);
  ctx.clock.set('2026-11-20T05:40:00Z');
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_CAP', retry: false });
  assert.equal(ctx.push.sent.length, 0);
});

test('processDue: 권리를 얻은 뒤 구독이 사라지면 SKIP_NO_SUB 다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      const out = await inner.exec(batch);
      if (hasCommand(batch, 'HSETNX')) await inner.exec([['DEL', ctx.keys.sub(watchKey)]]);
      return out;
    },
  };
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_NO_SUB', retry: false });
  assert.equal(ctx.push.sent.length, 0);
});

test('processDue: 다시 올린 뒤 빠진 마감의 예약이 늦게 와도 보내지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['14:30', '18:00'] });
  await armPending(ctx, watchKey, [TODAY]);
  const { removedMessageIds } = await replaceDays(ctx, watchKey, [{ date: TODAY, deadlines: ['18:00'] }]);
  assert.deepEqual(removedMessageIds, ['m1']);
  ctx.clock.set('2026-11-20T05:40:00Z');
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_CHANGED', retry: false });
  assert.equal(ctx.push.sent.length, 0);
});

test('processDue: 저장소 장애는 KvError 를 던지고, 권리를 얻은 뒤였으면 권리를 돌려놓는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  failKvWhen(ctx, () => true);
  await assert.rejects(processDue(ctx, due(watchKey)), KvError);

  // 권리(HSETNX)를 얻은 뒤 횟수 보기(계수기 GET)에서 저장소가 실패: 던지고, 권리는 돌려놓아 다시 부르면 보낸다
  const after = testCtx();
  const seeded = await seed(after);
  after.clock.set('2026-11-20T05:40:00Z');
  const inner = after.kv;
  let failOnce = true;
  after.kv = {
    async exec(batch) {
      if (failOnce && isRateRead(batch)) {
        failOnce = false;
        throw new KvError('KV_UNAVAILABLE');
      }
      return inner.exec(batch);
    },
  };
  await assert.rejects(processDue(after, due(seeded.watchKey)), KvError);
  assert.equal(after.push.sent.length, 0);
  assert.deepEqual((await readDay(after, seeded.watchKey, TODAY)).pushed, []);
  assert.deepEqual((await readDay(after, seeded.watchKey, TODAY)).claimed, []);
  assert.equal((await processDue(after, due(seeded.watchKey))).outcome, 'SENT');
});

test('processDue: 푸시 어댑터가 던지면 RETRY 로 보고 권리를 돌려놓는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  ctx.push.send = async () => {
    throw new Error('어댑터 실패');
  };
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'RETRY', retry: true, statusClass: 'network' });
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).pushed, []);
});

test('processDue: 출국일 뒤 날짜의 예약은 SKIP_CHANGED 이고, 출국일 당일은 보낸다', async () => {
  // seed 의 출국일은 2026-11-25 다
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { date: '2026-11-26' });
  ctx.clock.set('2026-11-26T05:40:00Z');
  assert.deepEqual(await processDue(ctx, due(watchKey, '14:30', '2026-11-26')), { outcome: 'SKIP_CHANGED', retry: false });
  assert.equal(ctx.push.sent.length, 0);
  assert.deepEqual((await readDay(ctx, watchKey, '2026-11-26')).claimed, []);

  const last = testCtx();
  const seeded = await seed(last, { date: '2026-11-25' });
  last.clock.set('2026-11-25T05:40:00Z');
  assert.equal((await processDue(last, due(seeded.watchKey, '14:30', '2026-11-25'))).outcome, 'SENT');
});

test('processDue: 앞에서 읽은 뒤 권리를 얻기 전에 확인이 들어오면 보내지 않고 권리를 돌려놓는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set('2026-11-20T05:40:00Z');
  const dayKey = ctx.keys.day(watchKey, TODAY);
  beforeExec(ctx, async (batch, inner) => {
    // 환자의 '돌아왔어요'가 첫 읽기와 권리 얻기 사이에 c: 를 쓴다
    if (isClaim(batch)) await inner.exec([['HSET', dayKey, DAY_FIELD.confirmed('14:30'), '1']]);
  });
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_CONFIRMED', retry: false });
  assert.equal(ctx.push.sent.length, 0);
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual(day.confirmed, ['14:30']);
  assert.deepEqual([day.pushed, day.claimed], [[], []], 'p: 가 남지 않는다');
});

test('processDue: 권리를 얻는 사이 함께 있음이 켜지거나 마감이 빠지면 권리를 돌려놓고 걸림 표시를 지운다', async () => {
  const cases = [
    { expect: 'SKIP_MUTED', field: DAY_FIELD.muted, value: '1' },
    { expect: 'SKIP_CHANGED', field: DAY_FIELD.deadlines, value: JSON.stringify(['18:00']) },
  ];
  for (const c of cases) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    ctx.clock.set('2026-11-20T05:40:00Z');
    const dayKey = ctx.keys.day(watchKey, TODAY);
    beforeExec(ctx, async (batch, inner) => {
      if (isClaim(batch)) await inner.exec([['HSET', dayKey, c.field, c.value]]);
    });
    assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: c.expect, retry: false }, c.expect);
    assert.equal(ctx.push.sent.length, 0, c.expect);
    const day = await readDay(ctx, watchKey, TODAY);
    assert.deepEqual([day.pushed, day.claimed, day.armed], [[], [], {}], c.expect);
  }
});

test('processDue: 날짜 기록이 지워진 뒤 권리를 얻으면 만든 기록을 지우고 SKIP_CHANGED 다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  const dayKey = ctx.keys.day(watchKey, TODAY);
  beforeExec(ctx, async (batch, inner) => {
    // 빈 목록 업로드가 첫 읽기와 권리 얻기 사이에 날짜 기록을 지운다
    if (isClaim(batch)) await inner.exec([['DEL', dayKey]]);
  });
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_CHANGED', retry: false });
  assert.equal(await readDay(ctx, watchKey, TODAY), null, 'p: 하나짜리 기록이 남지 않는다');
});

test('processDue: SKIP_CHANGED(빠진 마감)·SKIP_MUTED·SKIP_NO_SUB·SUB_GONE 은 걸림 표시를 지워 다시 걸 수 있게 한다', async () => {
  const subGoneAfterClaim = (ctx, watchKey) => {
    const inner = ctx.kv;
    ctx.kv = {
      async exec(batch) {
        const out = await inner.exec(batch);
        if (isClaim(batch)) await inner.exec([['DEL', ctx.keys.sub(watchKey)]]);
        return out;
      },
    };
  };
  const cases = [
    {
      name: 'SKIP_CHANGED',
      async prepare(ctx, watchKey) {
        // 걸림 표시만 남고 마감은 빠진 상태(하루 1회 예약과 업로드가 엇갈린 경우)
        await replaceDays(ctx, watchKey, [{ date: TODAY, deadlines: ['18:00'] }]);
        await setDayField(ctx, watchKey, TODAY, DAY_FIELD.armed('14:30'), 'm1');
      },
    },
    { name: 'SKIP_MUTED', prepare: (ctx, watchKey) => setDayField(ctx, watchKey, TODAY, DAY_FIELD.muted, '1') },
    { name: 'SKIP_NO_SUB', prepare: (ctx, watchKey) => ctx.kv.exec([['DEL', ctx.keys.sub(watchKey)]]) },
    { name: 'SKIP_NO_SUB', prepare: (ctx, watchKey) => subGoneAfterClaim(ctx, watchKey) },
    {
      name: 'SUB_GONE',
      prepare(ctx) {
        ctx.push.outcome = 'GONE';
      },
    },
  ];
  for (const c of cases) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, { '14:30': 'm1' });
    await c.prepare(ctx, watchKey);
    ctx.clock.set('2026-11-20T05:40:00Z');
    assert.equal((await processDue(ctx, due(watchKey))).outcome, c.name);
    const day = await readDay(ctx, watchKey, TODAY);
    assert.equal(Object.hasOwn(day.armed, '14:30'), false, c.name);
    assert.deepEqual([day.pushed, day.claimed], [[], []], c.name);
  }
});

test('processDue: 걸림을 지우는 순간 이유가 사라졌으면 retry 가 참이고, 다시 부르면 한 번 보낸다(검토 M2)', async () => {
  const isClearArmed = (batch) => batch.some((c) => c[0] === 'HDEL' && c.includes(DAY_FIELD.armed('14:30')));
  const cases = [
    {
      name: 'SKIP_CHANGED',
      async prepare(ctx, watchKey) {
        await replaceDays(ctx, watchKey, [{ date: TODAY, deadlines: ['18:00'] }]);
        await setDayField(ctx, watchKey, TODAY, DAY_FIELD.armed('14:30'), 'm1');
      },
      // 업로드가 14:30 을 다시 넣었다(목록을 쓴 뒤 다시 걸기가 읽는다)
      race: (ctx, watchKey, inner) =>
        inner.exec([['HSET', ctx.keys.day(watchKey, TODAY), DAY_FIELD.deadlines, JSON.stringify(['14:30', '18:00'])]]),
    },
    {
      name: 'SKIP_MUTED',
      prepare: (ctx, watchKey) => setDayField(ctx, watchKey, TODAY, DAY_FIELD.muted, '1'),
      race: (ctx, watchKey, inner) => inner.exec([['HDEL', ctx.keys.day(watchKey, TODAY), DAY_FIELD.muted]]),
    },
    {
      name: 'SKIP_NO_SUB',
      prepare: (ctx, watchKey) => ctx.kv.exec([['DEL', ctx.keys.sub(watchKey)]]),
      race: (ctx, watchKey) =>
        writeSub({ ...ctx }, watchKey, { subId: newSubId(), ...subscriptionFixture().subscription, lang: 'ko' }, '2026-11-25'),
    },
    {
      name: 'SUB_GONE',
      statusClass: '404/410',
      prepare(ctx) {
        ctx.push.outcome = 'GONE';
      },
      async race(ctx, watchKey, inner) {
        ctx.push.outcome = 'SENT';
        await writeSub({ ...ctx, kv: inner }, watchKey, { subId: newSubId(), ...subscriptionFixture().subscription, lang: 'ko' }, '2026-11-25');
      },
    },
  ];
  for (const c of cases) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    await c.prepare(ctx, watchKey);
    ctx.clock.set('2026-11-20T05:40:00Z');
    let raced = false;
    const inner = beforeExec(ctx, async (batch, kv) => {
      if (!raced && isClearArmed(batch)) {
        raced = true;
        await c.race({ ...ctx, kv }, watchKey, kv);
      }
    });
    const statusClass = c.statusClass ? { statusClass: c.statusClass } : {};
    assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: c.name, retry: true, ...statusClass }, c.name);
    assert.equal(raced, true, c.name);
    ctx.kv = inner;
    const day = await readDay(ctx, watchKey, TODAY);
    assert.deepEqual([day.pushed, day.claimed, day.armed], [[], [], {}], c.name);
    // 예약 업체가 다시 부른다
    const before = ctx.push.sent.length;
    assert.equal((await processDue(ctx, due(watchKey))).outcome, DUE_OUTCOME.SENT, c.name);
    assert.equal(ctx.push.sent.length, before + 1, c.name);
  }
});

test('processDue: 권리를 얻은 뒤 함께 있음으로 끝내는 순간 꺼졌으면 권리와 걸림을 함께 돌려놓고 다시 부르게 한다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set('2026-11-20T05:40:00Z');
  const dayKey = ctx.keys.day(watchKey, TODAY);
  const inner = beforeExec(ctx, async (batch, kv) => {
    if (isClaim(batch)) await kv.exec([['HSET', dayKey, DAY_FIELD.muted, '1']]);
    if (batch.some((c) => c[0] === 'HDEL' && c.includes(DAY_FIELD.armed('14:30')))) {
      // 권리(p:)와 걸림(a:)을 한 HDEL 로 지운다
      assert.deepEqual(batch[0], ['HDEL', dayKey, DAY_FIELD.pushed('14:30'), DAY_FIELD.armed('14:30')]);
      await kv.exec([['HDEL', dayKey, DAY_FIELD.muted]]);
    }
  });
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: DUE_OUTCOME.SKIP_MUTED, retry: true });
  ctx.kv = inner;
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.pushed, day.claimed, day.armed, day.muted], [[], [], {}, false]);
  assert.equal((await processDue(ctx, due(watchKey))).outcome, DUE_OUTCOME.SENT);
});

test('processDue: 보내는 사이 새 구독이 들어와 옛 구독이 GONE 이면 새 구독을 지우지 않고 권리만 돌려놓아 다시 부르게 한다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  await armPending(ctx, watchKey, [TODAY]);
  ctx.clock.set('2026-11-20T05:40:00Z');
  const fresh = { subId: newSubId(), ...subscriptionFixture().subscription, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/new', lang: 'ko' };
  const send = ctx.push.send.bind(ctx.push);
  let swapped = false;
  ctx.push.send = async (input) => {
    if (!swapped) {
      swapped = true;
      await writeSub(ctx, watchKey, fresh, '2026-11-25');
      ctx.push.sent.push(input);
      return { outcome: 'GONE', statusClass: '404/410' };
    }
    return send(input);
  };
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: DUE_OUTCOME.RETRY, retry: true, statusClass: '404/410' });
  assert.equal((await readSub(ctx, watchKey)).subId, fresh.subId);
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.pushed, day.claimed, day.armed], [[], [], { '14:30': 'm1' }]);
  assert.equal((await processDue(ctx, due(watchKey))).outcome, DUE_OUTCOME.SENT);
  assert.equal(ctx.push.sent.at(-1).subscription.endpoint, fresh.endpoint);
});

test('processDue: 일찍 온 예약은 확인됨·함께 있음보다 먼저 보고 걸림을 남긴 채 다시 부르게 한다(검토 M1)', async () => {
  for (const field of [DAY_FIELD.confirmed('14:30'), DAY_FIELD.muted]) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    await setDayField(ctx, watchKey, TODAY, field, '1');
    ctx.clock.set('2026-11-20T05:30:00Z'); // 14:30 KST, 10분 일찍
    assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: DUE_OUTCOME.SKIP_EARLY, retry: true }, field);
    assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, { '14:30': 'm1' }, field);
  }
  // 목록에서 빠진 마감은 일찍 와도 걸림을 지우고 끝낸다
  const ctx = testCtx();
  const { watchKey } = await seed(ctx, { deadlines: ['18:00'] });
  await setDayField(ctx, watchKey, TODAY, DAY_FIELD.armed('14:30'), 'm9');
  ctx.clock.set('2026-11-20T05:30:00Z');
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: DUE_OUTCOME.SKIP_CHANGED, retry: false });
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, {});
});

test('processDue: 보내지 못한 RETRY·SKIP_CAP·SEND_REJECTED 는 보냄 표시를 남기지 않고 걸림 표시는 남긴다', async () => {
  const cases = [
    {
      name: 'RETRY',
      retry: true,
      prepare(ctx) {
        ctx.push.outcome = 'RETRY';
      },
    },
    {
      name: 'SEND_REJECTED',
      retry: false,
      prepare(ctx) {
        ctx.push.outcome = 'REJECTED';
      },
    },
    {
      name: 'SKIP_CAP',
      retry: false,
      async prepare(ctx, watchKey) {
        for (let i = 0; i < 20; i += 1) await countRate(ctx, 'push', watchKey);
      },
    },
  ];
  for (const c of cases) {
    const ctx = testCtx();
    const { watchKey } = await seed(ctx);
    await armPending(ctx, watchKey, [TODAY]);
    await c.prepare(ctx, watchKey);
    ctx.clock.set('2026-11-20T05:40:00Z');
    const r = await processDue(ctx, due(watchKey));
    assert.equal(r.outcome, c.name);
    assert.equal(r.retry, c.retry, c.name);
    const day = await readDay(ctx, watchKey, TODAY);
    assert.deepEqual([day.pushed, day.claimed], [[], []], c.name);
    assert.deepEqual(day.armed, { '14:30': 'm1' }, c.name);
  }
});

test('processDue: 하루 1회 예약과 업로드가 엇갈려 남은 걸림 표시는 SKIP_CHANGED 가 지우고, 마감을 다시 넣으면 다시 건다', async () => {
  // 검토 시나리오 S6
  const ctx = testCtx({ at: '2026-11-19T15:30:00Z' }); // 11-20 00:30 KST
  const { watchKey } = await seed(ctx);
  const inner = ctx.scheduler.schedule;
  ctx.scheduler.schedule = async (args) => {
    // 예약 업체 왕복 중에 환자 앱이 14:30 을 뺀 목록을 올린다. 아직 a: 가 없어 취소할 id 가 없다
    const res = await inner(args);
    const { removedMessageIds } = await replaceDays(ctx, watchKey, [{ date: TODAY, deadlines: ['18:00'] }]);
    assert.deepEqual(removedMessageIds, []);
    return res;
  };
  await armIndexedDates(ctx, [TODAY]);
  ctx.scheduler.schedule = inner;
  const raced = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual(raced.deadlines, ['18:00']);
  assert.deepEqual(raced.armed, { '14:30': 'm1' }, '빠진 마감에 걸림 표시가 남았다');

  ctx.clock.set('2026-11-20T05:40:00Z');
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_CHANGED', retry: false });
  assert.deepEqual((await readDay(ctx, watchKey, TODAY)).armed, {});

  ctx.clock.set('2026-11-20T05:42:00Z');
  await replaceDays(ctx, watchKey, [{ date: TODAY, deadlines: ['14:30', '18:00'] }]);
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 2, failed: 0 });
  const rearmed = ctx.scheduler.calls.filter((c) => c.body.t === '14:30');
  assert.equal(rearmed.length, 2);
  assert.equal(rearmed[1].notBeforeMs, ctx.now());
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SENT');
});

test('하루 푸시 한도: RETRY 는 한도를 쓰지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  ctx.push.outcome = 'RETRY';
  for (let i = 0; i < 25; i += 1) {
    assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'RETRY', retry: true, statusClass: '5xx' }, `${i + 1}번째`);
  }
  assert.equal(await peekRate(ctx, 'push', watchKey), true);
  ctx.push.outcome = 'SENT';
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SENT');
  assert.equal(ctx.push.sent.length, 26);
});

test('하루 푸시 한도: SENT 20건 뒤의 다음 푸시는 SKIP_CAP 이고 보내지 않는다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  const input = { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '18:00' };
  for (let i = 0; i < 20; i += 1) assert.equal((await pushToGuardian(ctx, watchKey, input)).outcome, 'SENT');
  assert.equal(await peekRate(ctx, 'push', watchKey), false);
  ctx.clock.set('2026-11-20T05:40:00Z');
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SKIP_CAP', retry: false });
  assert.equal(ctx.push.sent.length, 20);
});

test('하루 푸시 한도: 보낸 뒤 세기가 실패해도 SENT 이고 p: 는 s 다', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  failKvWhen(ctx, (batch) => hasCommand(batch, 'INCR'));
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SENT', retry: false, statusClass: '2xx' });
  assert.equal(ctx.push.sent.length, 1);
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.pushed, day.claimed], [['14:30'], []]);
  // pushToGuardian 도 세기 실패로 던지지 않는다
  assert.equal(
    (await pushToGuardian(ctx, watchKey, { kind: PUSH_KIND.OVERDUE, date: TODAY, time: '18:00' })).outcome,
    'SENT',
  );
});

test('processDue: 보낸 뒤 보냄 표시를 쓰지 못해도 SENT 다(이미 나갔다)', async () => {
  const ctx = testCtx();
  const { watchKey } = await seed(ctx);
  ctx.clock.set('2026-11-20T05:40:00Z');
  failKvWhen(ctx, (batch) => batch.some((c) => c[0] === 'HSET' && c[2] === DAY_FIELD.pushed('14:30')));
  assert.deepEqual(await processDue(ctx, due(watchKey)), { outcome: 'SENT', retry: false, statusClass: '2xx' });
  // 's' 를 쓰지 못해 보내는 중으로 남는다. 다시 걸지 않고, 다시 와도 보내지 않는다
  const day = await readDay(ctx, watchKey, TODAY);
  assert.deepEqual([day.pushed, day.claimed], [[], ['14:30']]);
  assert.deepEqual(await armPending(ctx, watchKey, [TODAY]), { armed: 0, failed: 0 });
  assert.equal((await processDue(ctx, due(watchKey))).outcome, 'SKIP_DUP');
  assert.equal(ctx.push.sent.length, 1);
});

test('DUE_OUTCOME 은 판정표의 결과 목록이다', () => {
  assert.deepEqual(Object.keys(DUE_OUTCOME).sort(), [
    'RETRY',
    'SEND_REJECTED',
    'SENT',
    'SKIP_CAP',
    'SKIP_CHANGED',
    'SKIP_CONFIRMED',
    'SKIP_DUP',
    'SKIP_EARLY',
    'SKIP_LATE',
    'SKIP_MUTED',
    'SKIP_NO_SUB',
    'SKIP_NO_WATCH',
    'SKIP_OFF',
    'SUB_GONE',
  ]);
  for (const [k, v] of Object.entries(DUE_OUTCOME)) assert.equal(k, v);
  assert.ok(Object.isFrozen(DUE_OUTCOME));
});
