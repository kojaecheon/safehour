// 서버 알림 키 유도, 구독 봉인, 횟수 제한 (lib/server/watch/keys.js · seal.js · limits.js)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  WATCH_ID_RE,
  WRITE_TOKEN_RE,
  SUB_ID_RE,
  WATCH_KEY_RE,
  watchKeyOf,
  ownerHashOf,
  writeHashOf,
  tokenMatches,
  idMatches,
  rateKeyOf,
  dedupIdOf,
  topicOf,
  newSubId,
  redisKeys,
} from '../lib/server/watch/keys.js';
import { sealJson, openJson } from '../lib/server/watch/seal.js';
import { WATCH_LIMITS, hitRate, releaseRate, reserveRate } from '../lib/server/watch/limits.js';
import { KvError } from '../lib/server/watch/kv.js';
import { IDS, SECRET, SEAL_KEY, testCtx } from './watch-fixtures.js';

const B64URL_43 = /^[A-Za-z0-9_-]{43}$/;

test('형식 정규식: 고정 값은 맞고 길이·문자가 틀리면 아니다', () => {
  assert.ok(WATCH_ID_RE.test(IDS.watchId));
  assert.ok(WRITE_TOKEN_RE.test(IDS.writeToken));
  assert.ok(SUB_ID_RE.test(newSubId()));
  assert.ok(WATCH_KEY_RE.test(watchKeyOf(IDS.watchId, SECRET)));
  assert.ok(!WATCH_ID_RE.test(`${IDS.watchId}a`));
  assert.ok(!WATCH_ID_RE.test(IDS.watchId.slice(1)));
  assert.ok(!WATCH_ID_RE.test(`${IDS.watchId.slice(1)}=`));
  assert.ok(!WRITE_TOKEN_RE.test(`${IDS.writeToken.slice(1)}/`));
  assert.ok(!WATCH_ID_RE.test(`${IDS.watchId}\n`));
});

test('같은 입력은 같은 키, 문맥이 다르면 다른 값이다', () => {
  const x = IDS.writeToken;
  assert.equal(watchKeyOf(x, SECRET), watchKeyOf(x, SECRET));
  assert.notEqual(watchKeyOf(x, SECRET), ownerHashOf(x, SECRET));
  assert.notEqual(watchKeyOf(x, SECRET), rateKeyOf({ bucket: x, subject: 'x' }, SECRET));
  for (const v of [watchKeyOf(x, SECRET), ownerHashOf(x, SECRET), writeHashOf(x)]) {
    assert.match(v, B64URL_43);
    assert.ok(!v.includes(x));
  }
  const slot = { watchKey: watchKeyOf(IDS.watchId, SECRET), date: '2026-11-20', time: '14:30' };
  assert.match(dedupIdOf(slot, SECRET), B64URL_43);
  assert.notEqual(dedupIdOf(slot, SECRET), topicOf(slot, SECRET));
  assert.notEqual(dedupIdOf(slot, SECRET).slice(0, 32), topicOf(slot, SECRET));
  assert.notEqual(dedupIdOf(slot, SECRET), dedupIdOf({ ...slot, time: '14:31' }, SECRET));
});

test('비밀이 다르면 키도 다르다', () => {
  const other = `${SECRET}x`;
  assert.notEqual(watchKeyOf(IDS.watchId, SECRET), watchKeyOf(IDS.watchId, other));
  assert.notEqual(ownerHashOf(IDS.accountKey, SECRET), ownerHashOf(IDS.accountKey, other));
  assert.notEqual(rateKeyOf({ bucket: 'create', subject: 'a' }, SECRET), rateKeyOf({ bucket: 'create', subject: 'a' }, other));
  const slot = { watchKey: 'K', date: '2026-11-20', time: '14:30' };
  assert.notEqual(dedupIdOf(slot, SECRET), dedupIdOf(slot, other));
  assert.notEqual(topicOf(slot, SECRET), topicOf(slot, other));
});

test('값 경계가 섞이지 않는다', () => {
  assert.notEqual(rateKeyOf({ bucket: 'ab', subject: 'c' }, SECRET), rateKeyOf({ bucket: 'a', subject: 'bc' }, SECRET));
  assert.notEqual(
    dedupIdOf({ watchKey: 'ab', date: 'c', time: 'd' }, SECRET),
    dedupIdOf({ watchKey: 'a', date: 'bc', time: 'd' }, SECRET),
  );
  assert.notEqual(
    topicOf({ watchKey: 'a', date: 'bc', time: 'd' }, SECRET),
    topicOf({ watchKey: 'a', date: 'b', time: 'cd' }, SECRET),
  );
});

test('topicOf 는 32자 base64url 이다', () => {
  const t = topicOf({ watchKey: watchKeyOf(IDS.watchId, SECRET), date: '2026-11-20', time: '14:30' }, SECRET);
  assert.match(t, /^[A-Za-z0-9_-]{32}$/);
  assert.ok(!t.includes('2026') && !t.includes('14:30'));
});

test('newSubId 는 22자 base64url 이고 매번 다르다', () => {
  const a = newSubId();
  const b = newSubId();
  assert.match(a, SUB_ID_RE);
  assert.notEqual(a, b);
});

test('tokenMatches 는 맞는 토큰만 참이고 길이가 달라도 던지지 않는다', () => {
  const hash = writeHashOf(IDS.writeToken);
  assert.equal(tokenMatches(IDS.writeToken, hash), true);
  assert.equal(tokenMatches(`${IDS.writeToken.slice(0, -1)}A`, hash), false);
  assert.equal(tokenMatches('short', hash), false);
  assert.equal(tokenMatches(IDS.writeToken, 'short'), false);
  assert.equal(tokenMatches(IDS.writeToken, ''), false);
  assert.equal(tokenMatches(null, hash), false);
  assert.equal(tokenMatches(IDS.writeToken, undefined), false);
  assert.equal(tokenMatches(42, hash), false);
});

test('idMatches 는 같은 문자열만 참이고 길이가 다르거나 문자열이 아니면 거짓이다', () => {
  assert.equal(idMatches('abc', 'abc'), true);
  assert.equal(idMatches('abc', 'abd'), false);
  assert.equal(idMatches('abc', 'abcd'), false);
  assert.equal(idMatches('', ''), false);
  assert.equal(idMatches(null, 'abc'), false);
  assert.equal(idMatches('abc', 42), false);
  // 바이트 길이가 같아도 문자 수가 다른 경우를 던지지 않고 거짓으로 본다
  assert.equal(idMatches('é', 'ab'), false);
  // 문자 수는 같고 바이트 수가 다른 경우: 바이트 길이 확인이 timingSafeEqual 앞에서 거른다
  assert.equal(idMatches('é', 'a'), false);
});

test('rateKeyOf 는 항목·주체가 빈 문자열이 아닌 문자열일 때만 받는다', () => {
  for (const bad of [
    { bucket: 'create', subject: '' },
    { bucket: '', subject: 'x' },
    { bucket: 'create', subject: null },
    { bucket: 'create', subject: 42 },
    { bucket: undefined, subject: 'x' },
  ]) {
    assert.throws(() => rateKeyOf(bad, SECRET), TypeError);
  }
});

test('redisKeys 는 환경 이름을 접두사에 넣는다', () => {
  const k = redisKeys('prev');
  assert.equal(k.day('K', '2026-11-20'), 'sh:prev:d:K:2026-11-20');
  assert.equal(k.watch('K'), 'sh:prev:w:K');
  assert.equal(k.sub('K'), 'sh:prev:s:K');
  assert.equal(k.owner('O'), 'sh:prev:o:O');
  assert.equal(k.index('2026-11-20'), 'sh:prev:x:2026-11-20');
  assert.equal(k.rate('R', 12), 'sh:prev:r:R:12');
  assert.equal(redisKeys('prod').watch('K'), 'sh:prod:w:K');
  assert.equal(redisKeys('dev').watch('K'), 'sh:dev:w:K');
  assert.throws(() => redisKeys('staging'), TypeError);
});

test('patientSub 키는 sh:<ns>:sp:<wk> 이고 watch·sub·day·owner·index·rate 키와 겹치지 않는다', () => {
  const k = redisKeys('prev');
  assert.equal(k.patientSub('K'), 'sh:prev:sp:K');
  assert.equal(redisKeys('prod').patientSub('K'), 'sh:prod:sp:K');
  const wk = watchKeyOf(IDS.watchId, SECRET);
  const patient = k.patientSub(wk);
  const others = [k.watch(wk), k.sub(wk), k.day(wk, '2026-11-20'), k.owner(wk), k.index('2026-11-20'), k.rate(wk, 12)];
  // 종류 칸(sh:<ns>:<종류>:)이 다른 키와 달라, 어떤 값을 넣어도 같은 이름이 나오지 않는다
  const kind = (key) => key.split(':')[2];
  assert.equal(kind(patient), 'sp');
  for (const other of others) {
    assert.notEqual(patient, other);
    assert.notEqual(kind(other), 'sp');
  }
});

test('dedupIdOf·topicOf: role 없이 부른 값은 바꾸기 전 고정값과 같고 patient 는 다르며 길이가 같다', () => {
  const slot = { watchKey: 'K', date: '2026-11-20', time: '14:30' };
  // 역할을 더하기 전 코드로 만든 값이다. 보호자 값이 바뀌면 이미 걸린 예약과 중복 제거 id 가 달라 두 번 걸린다
  const GUARDIAN_DEDUP = 'c4tiMSsqTwcCcsqx0tYCjmJHf-bjh-rit92lHw95Hq0';
  const GUARDIAN_TOPIC = 'Ke2gLsHl0TYbkQfqFxvPqCosuMiWAd2d';
  assert.equal(dedupIdOf(slot, SECRET), GUARDIAN_DEDUP);
  assert.equal(dedupIdOf({ ...slot, role: 'guardian' }, SECRET), GUARDIAN_DEDUP);
  assert.equal(topicOf(slot, SECRET), GUARDIAN_TOPIC);
  assert.equal(topicOf({ ...slot, role: 'guardian' }, SECRET), GUARDIAN_TOPIC);
  const patientDedup = dedupIdOf({ ...slot, role: 'patient' }, SECRET);
  const patientTopic = topicOf({ ...slot, role: 'patient' }, SECRET);
  // 환자 값도 고정한다. 문맥 문자열이 바뀌면 이미 걸린 환자 예약과 중복 제거 id 가 어긋난다
  assert.equal(patientDedup, 'cnXeKr70xhoDojUoSBBT_kVUXyXayTFV52QzVPyx-cY');
  assert.equal(patientTopic, '8A55yrUc34icKxzCvipV7mGfgORqRXBF');
  assert.notEqual(patientDedup, GUARDIAN_DEDUP);
  assert.notEqual(patientTopic, GUARDIAN_TOPIC);
  assert.match(patientDedup, B64URL_43);
  assert.match(patientTopic, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(patientDedup.slice(0, 32), patientTopic);
  // 모르는 역할은 보호자 값으로 떨어지지 않고 던진다
  for (const role of ['other', null, 'Patient']) {
    assert.throws(() => dedupIdOf({ ...slot, role }, SECRET), TypeError);
    assert.throws(() => topicOf({ ...slot, role }, SECRET), TypeError);
  }
});

test('봉인을 풀면 원래 값이고, 한 글자라도 바뀌면 null 이다', () => {
  const value = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: 'P', auth: 'A', lang: 'ko' };
  const sealed = sealJson(value, SEAL_KEY);
  assert.match(sealed, /^v1\.[A-Za-z0-9_-]+$/);
  assert.ok(!sealed.includes('fcm.googleapis') && !sealed.includes('send'));
  assert.deepEqual(openJson(sealed, [SEAL_KEY]), value);
  // 같은 값도 봉인할 때마다 다르다(iv 가 무작위)
  assert.notEqual(sealJson(value, SEAL_KEY), sealed);
  const body = sealed.slice(3);
  // 마지막 글자는 버려지는 비트를 품을 수 있어 빼고, 바이트 단위 변경으로 iv·암호문·태그 끝까지 본다
  for (const i of [0, 5, Math.floor(body.length / 2), body.length - 2]) {
    const ch = body[i] === 'A' ? 'B' : 'A';
    const tampered = `v1.${body.slice(0, i)}${ch}${body.slice(i + 1)}`;
    assert.equal(openJson(tampered, [SEAL_KEY]), null);
  }
  const raw = Buffer.from(body, 'base64url');
  for (const i of [0, 11, 12, raw.length - 17, raw.length - 16, raw.length - 1]) {
    const copy = Buffer.from(raw);
    copy[i] ^= 0x01;
    assert.equal(openJson(`v1.${copy.toString('base64url')}`, [SEAL_KEY]), null);
  }
});

test('이전 키로 봉인한 값도 열린다', () => {
  const oldKey = randomBytes(32);
  const newKey = randomBytes(32);
  const sealed = sealJson({ a: 1 }, oldKey);
  assert.deepEqual(openJson(sealed, [newKey, oldKey]), { a: 1 });
  assert.equal(openJson(sealed, [newKey]), null);
});

test('aad 가 다르면 열리지 않는다', () => {
  const sealed = sealJson({ a: 1 }, SEAL_KEY, 'watch-key-A');
  assert.deepEqual(openJson(sealed, [SEAL_KEY], 'watch-key-A'), { a: 1 });
  assert.equal(openJson(sealed, [SEAL_KEY], 'watch-key-B'), null);
  assert.equal(openJson(sealed, [SEAL_KEY]), null);
  // aad 없이 봉인한 값은 aad 없이만 열린다
  const plain = sealJson({ a: 1 }, SEAL_KEY);
  assert.deepEqual(openJson(plain, [SEAL_KEY]), { a: 1 });
  assert.equal(openJson(plain, [SEAL_KEY], 'watch-key-A'), null);
});

test('키가 틀리거나 형식이 아니면 null 이고 던지지 않는다', () => {
  const sealed = sealJson({ a: 1 }, SEAL_KEY);
  for (const bad of ['', 'v1.', 'v2.abc', 42, null, undefined, {}, 'v1.!!!!', `v2.${sealed.slice(3)}`]) {
    assert.equal(openJson(bad, [SEAL_KEY]), null);
  }
  assert.equal(openJson(sealed, [randomBytes(32)]), null);
  assert.equal(openJson(sealed, []), null);
  assert.equal(openJson(sealed, null), null);
  assert.equal(openJson(sealed, [Buffer.alloc(31)]), null);
  // 객체가 아닌 JSON 은 열지 않는다
  assert.equal(openJson(sealJson('text', SEAL_KEY), [SEAL_KEY]), null);
  assert.equal(openJson(sealJson(null, SEAL_KEY), [SEAL_KEY]), null);
});

// backBad·deadlinesBad·arm 은 서비스 검토(2026-11-15)에서, armFail 과 로그인 없는 보호자의 *Open 셋은 최종 검토(같은 날)에서 더했다.
// remind·remindBad·patientPush 는 환자 기기 푸시 계획(2026-11-18, 정한 값 4)에서 더했다
test('WATCH_LIMITS 는 계획의 값이고 고쳐지지 않는다', () => {
  assert.deepEqual(WATCH_LIMITS, {
    create: { limit: 10, windowSec: 3600 },
    deadlines: { limit: 60, windowSec: 3600 },
    deadlinesBad: { limit: 30, windowSec: 3600 },
    back: { limit: 50, windowSec: 86400 },
    backBad: { limit: 30, windowSec: 3600 },
    subscribe: { limit: 10, windowSec: 3600 },
    status: { limit: 120, windowSec: 3600 },
    mute: { limit: 30, windowSec: 3600 },
    subscribeOpen: { limit: 3, windowSec: 86400 },
    statusOpen: { limit: 30, windowSec: 3600 },
    muteOpen: { limit: 10, windowSec: 3600 },
    push: { limit: 20, windowSec: 86400 },
    arm: { limit: 120, windowSec: 86400 },
    armFail: { limit: 40, windowSec: 86400 },
    remind: { limit: 10, windowSec: 3600 },
    remindBad: { limit: 30, windowSec: 3600 },
    patientPush: { limit: 20, windowSec: 86400 },
    maxWatchesPerOwner: 3,
    maxRegistrations: 5,
    maxDays: 46,
    maxDeadlinesPerDay: 10,
  });
  assert.ok(Object.isFrozen(WATCH_LIMITS));
});

test('hitRate 는 한도까지 참, 그다음은 거짓이고 창이 바뀌면 다시 참이다', async () => {
  const ctx = testCtx();
  for (let i = 0; i < 10; i += 1) assert.equal(await hitRate(ctx, 'subscribe', 'subject-a'), true, `${i + 1}번째`);
  assert.equal(await hitRate(ctx, 'subscribe', 'subject-a'), false);
  // 다른 주체와 다른 항목은 따로 센다
  assert.equal(await hitRate(ctx, 'subscribe', 'subject-b'), true);
  assert.equal(await hitRate(ctx, 'mute', 'subject-a'), true);
  ctx.clock.advanceMin(61);
  assert.equal(await hitRate(ctx, 'subscribe', 'subject-a'), true);
});

test('hitRate 는 창이 없거나 모르는 항목, 빈 주체면 저장소에 닿기 전에 던진다', async () => {
  const ctx = testCtx();
  let calls = 0;
  const inner = ctx.kv;
  ctx.kv = {
    async exec(commands) {
      calls += 1;
      return inner.exec(commands);
    },
  };
  await assert.rejects(hitRate(ctx, 'maxDays', 'x'), TypeError);
  await assert.rejects(hitRate(ctx, 'nope', 'x'), TypeError);
  await assert.rejects(hitRate(ctx, '__proto__', 'x'), TypeError);
  await assert.rejects(hitRate(ctx, 'create', ''), TypeError);
  await assert.rejects(hitRate(ctx, 'create', null), TypeError);
  await assert.rejects(hitRate(ctx, 'create', 42), TypeError);
  assert.equal(calls, 0);
});

test('hitRate 키에 주체가 그대로 들어가지 않는다', async () => {
  const ctx = testCtx();
  const seen = [];
  const inner = ctx.kv;
  ctx.kv = {
    async exec(commands) {
      for (const cmd of commands) seen.push(cmd);
      return inner.exec(commands);
    },
  };
  const subject = IDS.accountKey;
  await hitRate(ctx, 'create', subject);
  assert.equal(seen.length, 2);
  const [incr, expire] = seen;
  assert.equal(incr[0], 'INCR');
  assert.equal(expire[0], 'EXPIRE');
  assert.equal(expire[2], 3600 + 60);
  const window = Math.floor(ctx.now() / (3600 * 1000));
  assert.equal(incr[1], ctx.keys.rate(rateKeyOf({ bucket: 'create', subject }, SECRET), window));
  for (const cmd of seen) assert.ok(!JSON.stringify(cmd).includes(subject));
});

// ---- 먼저 세고 실패하면 되돌리기 (reserveRate·releaseRate) ----

const DAY_SEC = 86400;
/** 그 시각이 든 하루 창의 계수기 키 */
const dayCounter = (ctx, bucket, subject, ms = ctx.now()) =>
  ctx.keys.rate(rateKeyOf({ bucket, subject }, SECRET), Math.floor(ms / (DAY_SEC * 1000)));

/** kv 로 나간 배치를 쌓는다 */
function recordBatches(ctx) {
  const batches = [];
  const inner = ctx.kv;
  ctx.kv = {
    async exec(batch) {
      batches.push(batch.map((cmd) => [...cmd]));
      return inner.exec(batch);
    },
  };
  return { batches, inner };
}

test('reserveRate 는 한도까지 자리를 주고, 넘으면 되돌린 뒤 null 이다', async () => {
  const ctx = testCtx();
  const subject = watchKeyOf(IDS.watchId, SECRET);
  const key = dayCounter(ctx, 'arm', subject);
  const { batches, inner } = recordBatches(ctx);
  for (let i = 0; i < WATCH_LIMITS.arm.limit; i += 1) {
    const slot = await reserveRate(ctx, 'arm', subject);
    // 자리는 규칙과 잡은 창의 키를 담은 얼린 값이다
    assert.deepEqual(slot, { rule: WATCH_LIMITS.arm, key }, `${i + 1}번째`);
    assert.ok(Object.isFrozen(slot));
  }
  assert.deepEqual(await inner.exec([['GET', key]]), ['120']);
  // 자리를 잡는 배치는 hitRate 와 같다(INCR + EXPIRE). 되돌리는 배치는 아직 없다
  assert.equal(batches.length, WATCH_LIMITS.arm.limit);
  for (const batch of batches) {
    assert.deepEqual(batch, [
      ['INCR', key],
      ['EXPIRE', key, DAY_SEC + 60],
    ]);
  }
  // 한도를 넘으면 방금 센 것을 되돌리고 null 이다. 계수기는 한도 값 그대로다
  batches.length = 0;
  assert.equal(await reserveRate(ctx, 'arm', subject), null);
  assert.equal(await reserveRate(ctx, 'arm', subject), null);
  assert.deepEqual(await inner.exec([['GET', key]]), ['120']);
  // 되돌리는 배치마다 같은 키의 EXPIRE 가 함께 간다
  assert.deepEqual(batches, [
    [
      ['INCR', key],
      ['EXPIRE', key, DAY_SEC + 60],
    ],
    [
      ['DECR', key],
      ['EXPIRE', key, DAY_SEC + 60],
    ],
    [
      ['INCR', key],
      ['EXPIRE', key, DAY_SEC + 60],
    ],
    [
      ['DECR', key],
      ['EXPIRE', key, DAY_SEC + 60],
    ],
  ]);
  // 다른 주체와 다른 항목은 따로 센다. 키에 주체가 그대로 들어가지 않는다
  assert.notEqual(await reserveRate(ctx, 'arm', 'subject-b'), null);
  assert.notEqual(await reserveRate(ctx, 'armFail', subject), null);
  assert.ok(!JSON.stringify(batches).includes(subject));
  // 창이 바뀌면 다시 자리를 준다
  ctx.clock.advanceMin(24 * 60);
  const next = await reserveRate(ctx, 'arm', subject);
  assert.equal(next.key, dayCounter(ctx, 'arm', subject));
  assert.notEqual(next.key, key);
});

test('releaseRate 는 잡은 자리 하나를 돌려주고, 돌려준 자리는 다시 잡을 수 있다', async () => {
  const ctx = testCtx();
  const subject = watchKeyOf(IDS.watchId, SECRET);
  const key = dayCounter(ctx, 'arm', subject);
  const slots = [];
  for (let i = 0; i < WATCH_LIMITS.arm.limit; i += 1) slots.push(await reserveRate(ctx, 'arm', subject));
  assert.equal(await reserveRate(ctx, 'arm', subject), null);
  const { batches, inner } = recordBatches(ctx);
  await releaseRate(ctx, slots[0]);
  // DECR 와 같은 키의 EXPIRE 가 한 배치로 간다
  assert.deepEqual(batches, [
    [
      ['DECR', key],
      ['EXPIRE', key, DAY_SEC + 60],
    ],
  ]);
  assert.deepEqual(await inner.exec([['GET', key]]), ['119']);
  assert.notEqual(await reserveRate(ctx, 'arm', subject), null);
  assert.equal(await reserveRate(ctx, 'arm', subject), null);
  assert.deepEqual(await inner.exec([['GET', key]]), ['120']);
  // hitRate 와 같은 계수기를 쓴다
  assert.equal(await hitRate(ctx, 'arm', subject), false);
});

test('releaseRate 는 잡은 창의 키를 줄이고, 지금 시각으로 키를 다시 계산하지 않는다', async () => {
  const ctx = testCtx({ at: '2026-11-20T23:59:59Z' }); // 하루 창(UTC)의 마지막 1초
  const subject = watchKeyOf(IDS.watchId, SECRET);
  const oldKey = dayCounter(ctx, 'arm', subject);
  const first = await reserveRate(ctx, 'arm', subject);
  const second = await reserveRate(ctx, 'arm', subject);
  assert.deepEqual([first.key, second.key], [oldKey, oldKey]);
  // 자리를 쥔 채 창이 바뀐다
  ctx.clock.set('2026-11-21T00:00:02Z');
  const newKey = dayCounter(ctx, 'arm', subject);
  assert.notEqual(newKey, oldKey);
  const { batches, inner } = recordBatches(ctx);
  await releaseRate(ctx, first);
  assert.deepEqual(batches, [
    [
      ['DECR', oldKey],
      ['EXPIRE', oldKey, DAY_SEC + 60],
    ],
  ]);
  // 옛 창의 계수기가 줄고, 새 창의 계수기(-1)는 생기지 않는다
  assert.deepEqual(await inner.exec([['GET', oldKey], ['GET', newKey]]), ['1', null]);
});

test('releaseRate 가 만든 키에도 만료가 걸린다', async () => {
  const ctx = testCtx();
  const subject = watchKeyOf(IDS.watchId, SECRET);
  const slot = await reserveRate(ctx, 'arm', subject);
  // 실제로는 일어나지 않는 경우다(자리는 발행 한 번 동안만 쥔다). 키가 사라진 뒤에 돌려줘도 만료 없는 키가 남지 않는지 본다
  ctx.clock.advanceMin((DAY_SEC + 60) / 60);
  assert.deepEqual(await ctx.kv.exec([['GET', slot.key]]), [null]);
  await releaseRate(ctx, slot);
  assert.deepEqual(await ctx.kv.exec([['GET', slot.key]]), ['-1']);
  ctx.clock.advanceMin((DAY_SEC + 60) / 60);
  assert.deepEqual(await ctx.kv.exec([['GET', slot.key]]), [null]);
});

test('reserveRate 는 모르는 항목이나 빈 주체면 저장소에 닿기 전에 던지고, 저장소 장애는 KvError 를 그대로 던진다', async () => {
  const ctx = testCtx();
  const { batches, inner } = recordBatches(ctx);
  await assert.rejects(reserveRate(ctx, 'maxDays', 'x'), TypeError);
  await assert.rejects(reserveRate(ctx, 'nope', 'x'), TypeError);
  await assert.rejects(reserveRate(ctx, 'arm', ''), TypeError);
  await assert.rejects(reserveRate(ctx, 'arm', null), TypeError);
  assert.equal(batches.length, 0);
  const isUnavailable = (err) => err instanceof KvError && err.code === 'KV_UNAVAILABLE';
  const failOn = (name) => ({
    async exec(batch) {
      if (batch.some((cmd) => cmd[0] === name)) throw new KvError('KV_UNAVAILABLE');
      return inner.exec(batch);
    },
  });
  // 세는 배치가 실패하면 자리를 주지 않고 던진다
  ctx.kv = failOn('INCR');
  await assert.rejects(reserveRate(ctx, 'arm', 'x'), isUnavailable);
  assert.deepEqual(await inner.exec([['GET', dayCounter(ctx, 'arm', 'x')]]), [null]);
  // 한도를 넘겨 되돌리는 배치가 실패해도 던진다. 계수기는 한도를 넘은 값으로 남는다(그 창은 막힌 채다)
  ctx.kv = inner;
  for (let i = 0; i < WATCH_LIMITS.arm.limit; i += 1) assert.notEqual(await reserveRate(ctx, 'arm', 'x'), null);
  ctx.kv = failOn('DECR');
  await assert.rejects(reserveRate(ctx, 'arm', 'x'), isUnavailable);
  assert.deepEqual(await inner.exec([['GET', dayCounter(ctx, 'arm', 'x')]]), ['121']);
  // 돌려주는 배치가 실패해도 던진다. 그 자리는 계수기에 남는다
  ctx.kv = inner;
  const slot = await reserveRate(ctx, 'arm', 'y');
  ctx.kv = failOn('DECR');
  await assert.rejects(releaseRate(ctx, slot), isUnavailable);
  assert.deepEqual(await inner.exec([['GET', slot.key]]), ['1']);
});

