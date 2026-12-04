// 기기 저장소의 환자 마감 알림 기록 patientPush
// (docs/superpowers/plans/2026-11-18-server-push-patient-device.md Task 4, '공용 모양', 정한 값 7·16·17·19, Review Focus 5)
//
// 이 파일이 고정하는 것
//   - patientPush 는 계정 이름공간 레코드 { watchId, lang, endpointHash, vapidKey, pendingOff } 이고 허용 목록 필드만 남는다.
//     endpoint 원문, p256dh, auth, 쓰기 토큰은 들어와도 버린다. 형식이 틀리면 null 로 읽는다(일부만 살리지 않는다)
//   - writePatientPush 는 쓰기 가능할 때만(보기 전용 예외를 늘리지 않는다). 읽기는 보기 전용에서도 된다
//   - null 이 아닌 기록은 같은 계정의 guardianWatch 가 ON 이고 watchId 가 같을 때만 쓴다(아니면 NO_GUARDIAN_WATCH)
//   - endpointHash 자리에 그 지켜보기의 쓰기 토큰이 오면 INVALID 다(둘은 형식이 같아 형식 검사로는 가려지지 않는다)
//   - 지켜보기를 지우는 길 다섯(끄기, 체류 삭제, 동의 철회, 출국 7일 뒤 자동 삭제, 내 정보 지우기)이 patientPush 를 지우고, 서버 삭제
//     대기에는 지켜보기 삭제 { watchId, writeToken } 하나만 남긴다(환자 구독은 DELETE /api/watch 가 함께 지운다).
//     retireWatchOf 는 서버 삭제 대기를 쓴 뒤 patientPush 를 지운다(환자 기록 주제를 받은 쪽이 대기를 읽으면 이미 들어 있다).
//     지켜보기 레코드 없이 남은 patientPush 도 지운다
//   - writeGuardianWatch 가 null, 다른 쓰기 토큰, 다른 watchId, ON 이 아닌 상태를 쓰면 patientPush 를 같은 동기 구간에 지운다
//     (지켜보기 주제를 알릴 때 이미 없다). 지켜보기 쓰기가 저장소 실패로 실패해도 지운다. 같은 토큰으로 다시 쓰면 남긴다
//   - 계정이 다르면 섞이지 않는다
//   - '켜진 환자 기록' 판정은 isPatientPushOn 하나다. 알림 실행기의 sharedBackTag, 실행기의 켜짐·마지막 사용자 판단·구독 고르기,
//     저장소의 다른 계정 확인이 모두 이 함수를 쓰고, 자리마다 다른 것(지켜보기를 보는가)은 인자로 드러난다(전체 검토 b)
//
// 저장소는 메모리, 시계와 fetch 는 주입한다. 외부 호출은 없다.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEVICE_KEY,
  RECORD,
  SCHEMA_VERSION,
  STORE_ERROR,
  STORE_PREFIX,
  TOPICS,
  accountRecordKey,
  createMemoryStorage,
  createStore,
  isPatientPushOn,
  normalizePatientPush,
} from '../lib/store/index.js';
import { WATCH_PATHS } from '../src/guardian/watchRequests.js';
import { makeStay } from './stay-fixtures.js';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const ACCOUNT_A = 'acct_patient_push_a_0001';
const ACCOUNT_B = 'acct_patient_push_b_0002';
const HOUR = 3600_000;
/** 2026-10-02 12:00 KST: 테스트 체류(10-01 ~ 10-08) 중간 */
const T0 = Date.parse('2026-10-02T12:00:00+09:00');

/** 테스트 전용 구독 endpoint(기록에 남으면 안 되는 원문)와 두 키 */
const ENDPOINT = 'https://push.example.test/send/patient-endpoint-0001';
const P256DH = createECDH('prime256v1').generateKeys().toString('base64url');
const AUTH = 'AAECAwQFBgcICQoLDA0ODw';
/** 서버 VAPID 공개키 모양(P-256 비압축 점 65바이트, 채움 없는 base64url) */
const VAPID_KEY = createECDH('prime256v1').generateKeys().toString('base64url');
const ENDPOINT_HASH = createHash('sha256').update(ENDPOINT).digest('base64url');

const watchIdOf = (n) => `W${String(n).padStart(21, '0')}`;
const writeTokenOf = (n) => `T${String(n).padStart(42, '0')}`;
const idsOf = (n) => ({ watchId: watchIdOf(n), writeToken: writeTokenOf(n) });

function watchRecord(n = 1, overrides = {}) {
  return {
    ...idsOf(n),
    expiresOn: '2026-10-08',
    lastUploaded: { '2026-10-02': ['18:00'] },
    uploadPending: false,
    backQueue: [],
    confirmed: [],
    state: 'ON',
    ...overrides,
  };
}

/** 형식에 맞는 환자 마감 알림 기록 */
function patient(n = 1, overrides = {}) {
  return { watchId: watchIdOf(n), lang: 'ko', endpointHash: ENDPOINT_HASH, vapidKey: VAPID_KEY, pendingOff: false, ...overrides };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** 받은 요청을 쌓는 가짜 fetch. 로그아웃은 logoutStatus, 지켜보기 삭제는 deleteStatus 로 답한다. 그 밖은 404 */
function fakeFetch({ logoutStatus = 200, deleteStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, method: init.method, body });
    if (url === '/api/auth/logout') return json(logoutStatus, logoutStatus === 200 ? { ok: true } : { ok: false });
    if (url === WATCH_PATHS.watch && init.method === 'DELETE') {
      return json(deleteStatus, deleteStatus === 200 ? { ok: true } : { ok: false, errorCode: 'SAFEHOUR_SERVER_PUSH_UNAVAILABLE' });
    }
    return json(404, { ok: false });
  };
  return { calls, fetchImpl, serverCalls: () => calls.filter((c) => c.url !== '/api/auth/logout') };
}

function makeStore({ storage, clock, fake, locked = false }) {
  return createStore({ storage, now: () => clock.ms, fetchImpl: (...args) => fake.fetchImpl(...args), locked });
}

function signIn(store, clock, accountKey = ACCOUNT_A) {
  store.setOnline(true);
  store.setSession({ authenticated: true, accountKey, expiresAt: new Date(clock.ms + 12 * HOUR).toISOString() });
}

/** 메모리 저장소 + 로그인한 저장소 */
function setup(fakeOptions) {
  const storage = createMemoryStorage();
  const clock = { ms: T0 };
  const fake = fakeFetch(fakeOptions);
  const store = makeStore({ storage, clock, fake });
  signIn(store, clock);
  return { storage, clock, fake, store };
}

/** 지켜보기와 환자 마감 알림 기록이 켜진 저장소 */
function setupOn(fakeOptions) {
  const t = setup(fakeOptions);
  assert.deepEqual(t.store.writeGuardianWatch(watchRecord(1)), { ok: true });
  assert.deepEqual(t.store.writePatientPush(patient(1)), { ok: true });
  return t;
}

function storageKeys(storage) {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k) => k.startsWith(STORE_PREFIX));
}

function putRaw(storage, key, data) {
  storage.setItem(key, JSON.stringify({ schemaVersion: SCHEMA_VERSION, data }));
}

const patientKeyOf = (accountKey) => accountRecordKey(accountKey, RECORD.patientPush);

/** 고른 키의 setItem·removeItem 이 던지는 저장소(쓰기 막힘 흉내, store-guardian-watch 시험의 throwingStorage 와 같은 방식) */
function throwingStorage(shouldThrow) {
  const inner = createMemoryStorage();
  return {
    get length() {
      return inner.length;
    },
    key: (index) => inner.key(index),
    getItem: (key) => inner.getItem(key),
    setItem(key, value) {
      if (shouldThrow(key)) throw new Error('QuotaExceededError');
      inner.setItem(key, value);
    },
    removeItem(key) {
      if (shouldThrow(key)) throw new Error('SecurityError');
      inner.removeItem(key);
    },
    clear: () => inner.clear(),
  };
}

describe('patientPush 기록', () => {
  test('patientPush 는 다섯 필드만 담고 endpoint 원문, p256dh, auth, writeToken 이 들어와도 버린다', () => {
    assert.equal(RECORD.patientPush, 'patientPush');
    assert.ok(TOPICS.includes(RECORD.patientPush), '구독 주제다(이름이 같다)');
    const { storage, store } = setup();
    store.writeGuardianWatch(watchRecord(1));
    const topics = [];
    store.subscribe(RECORD.patientPush, (event) => topics.push(event));

    const leaky = {
      ...patient(1),
      endpoint: ENDPOINT,
      keys: { p256dh: P256DH, auth: AUTH },
      p256dh: P256DH,
      auth: AUTH,
      writeToken: writeTokenOf(1),
      expirationTime: null,
    };
    const normalized = normalizePatientPush(leaky);
    assert.deepEqual(normalized, patient(1));
    assert.deepEqual(Object.keys(normalized).sort(), ['endpointHash', 'lang', 'pendingOff', 'vapidKey', 'watchId']);
    assert.notEqual(normalized, leaky, '새로 만들어 담는다');

    assert.deepEqual(store.writePatientPush(leaky), { ok: true });
    const raw = storage.getItem(patientKeyOf(ACCOUNT_A));
    for (const secret of [ENDPOINT, P256DH, AUTH, writeTokenOf(1)]) assert.ok(!raw.includes(secret), secret);
    assert.deepEqual(store.readPatientPush(), patient(1));
    assert.ok(Object.isFrozen(store.readPatientPush()));
    assert.equal(store.readPatientPush(), store.readPatientPush(), '바뀌지 않았으면 같은 참조다');
    assert.deepEqual(topics, [{ topic: 'patientPush', accountKey: ACCOUNT_A }]);

    // 같은 기록이면 쓰지도 알리지도 않는다. 끄는 중(pendingOff)으로 바꾸면 쓴다
    assert.deepEqual(store.writePatientPush(patient(1)), { ok: true });
    assert.equal(topics.length, 1);
    assert.deepEqual(store.writePatientPush(patient(1, { pendingOff: true })), { ok: true });
    assert.equal(store.readPatientPush().pendingOff, true);
    assert.equal(topics.length, 2);

    // null 은 지운다. 없을 때는 그대로 성공하고 알리지 않는다
    assert.deepEqual(store.writePatientPush(null), { ok: true });
    assert.equal(storage.getItem(patientKeyOf(ACCOUNT_A)), null);
    assert.equal(store.readPatientPush(), null);
    assert.equal(topics.length, 3);
    assert.deepEqual(store.writePatientPush(null), { ok: true });
    assert.equal(topics.length, 3);
    // 기기 기록만 지운다. 서버 해지·삭제 대기는 실행기(끄기)와 지켜보기 삭제가 맡는다
    assert.deepEqual(store.readPendingServerDelete(), []);
  });

  test('형식이 틀리면 null 로 읽는다(모르는 언어, 22자가 아닌 watchId, 불리언이 아닌 pendingOff, 해시 형식)', () => {
    const bad = {
      '모르는 언어': patient(1, { lang: 'fr' }),
      '언어 없음': patient(1, { lang: undefined }),
      '21자 watchId': patient(1, { watchId: 'W'.padEnd(21, '0') }),
      '23자 watchId': patient(1, { watchId: 'W'.padEnd(23, '0') }),
      '문자열 pendingOff': patient(1, { pendingOff: 'false' }),
      '숫자 pendingOff': patient(1, { pendingOff: 0 }),
      'pendingOff 없음': patient(1, { pendingOff: undefined }),
      '42자 해시': patient(1, { endpointHash: ENDPOINT_HASH.slice(1) }),
      '채움 있는 해시': patient(1, { endpointHash: createHash('sha256').update(ENDPOINT).digest('base64') }),
      'endpoint 원문을 해시 자리에': patient(1, { endpointHash: ENDPOINT }),
      'VAPID 키 형식': patient(1, { vapidKey: 'x' }),
      'VAPID 키 없음': patient(1, { vapidKey: undefined }),
      'null': null,
      '문자열': 'x',
      '목록': [patient(1)],
    };
    const { storage, store } = setup();
    store.writeGuardianWatch(watchRecord(1));
    for (const [name, value] of Object.entries(bad)) {
      assert.equal(normalizePatientPush(value), null, name);
      putRaw(storage, patientKeyOf(ACCOUNT_A), value);
      assert.equal(store.readPatientPush(), null, `${name}: 읽기`);
      storage.removeItem(patientKeyOf(ACCOUNT_A));
      if (value === null) continue;
      assert.deepEqual(store.writePatientPush(value), { ok: false, code: STORE_ERROR.INVALID }, `${name}: 쓰기`);
      assert.equal(storage.getItem(patientKeyOf(ACCOUNT_A)), null, `${name}: 쓰지 않는다`);
    }
    // 다른 판의 봉투는 읽지 않는다
    storage.setItem(patientKeyOf(ACCOUNT_A), JSON.stringify({ schemaVersion: 1, data: patient(1) }));
    assert.equal(store.readPatientPush(), null);
  });

  test('보기 전용이면 writePatientPush 는 READ_ONLY 이고 읽기는 된다', () => {
    const { storage, clock, fake, store } = setupOn();
    const topics = [];
    store.subscribe(RECORD.patientPush, (event) => topics.push(event.topic));
    const next = patient(1, { lang: 'en' });

    // 오프라인
    store.setOnline(false);
    assert.deepEqual(store.writePatientPush(next), { ok: false, code: STORE_ERROR.READ_ONLY });
    assert.deepEqual(store.writePatientPush(null), { ok: false, code: STORE_ERROR.READ_ONLY });
    assert.deepEqual(store.readPatientPush(), patient(1), '보기 전용에서도 읽힌다');
    // 세션 만료
    store.setOnline(true);
    clock.ms += 13 * HOUR;
    assert.equal(store.getStatus().reason, 'SESSION_EXPIRED');
    assert.deepEqual(store.writePatientPush(next), { ok: false, code: STORE_ERROR.READ_ONLY });
    // 세션 없음
    store.setSession(null);
    assert.equal(store.getStatus().reason, 'NO_SESSION');
    assert.deepEqual(store.writePatientPush(next), { ok: false, code: STORE_ERROR.READ_ONLY });
    assert.deepEqual(store.writePatientPush(null), { ok: false, code: STORE_ERROR.READ_ONLY });
    assert.deepEqual(store.readPatientPush(), patient(1), '마지막 로그인 계정의 기록이 그대로다');
    assert.deepEqual(topics, []);

    // 잠긴 인스턴스(서버 렌더링)는 읽지도 쓰지도 않는다
    const locked = makeStore({ storage, clock, fake, locked: true });
    assert.equal(locked.readPatientPush(), null);
    assert.deepEqual(locked.writePatientPush(patient(1)), { ok: false, code: STORE_ERROR.READ_ONLY });
    assert.deepEqual(locked.writePatientPush(null), { ok: false, code: STORE_ERROR.READ_ONLY });
    assert.ok(storage.getItem(patientKeyOf(ACCOUNT_A)) !== null);
  });

  test('지켜보기가 없거나 REPLACED 거나 watchId 가 다르면 NO_GUARDIAN_WATCH 이고 쓰지 않는다', () => {
    const NO_WATCH = { ok: false, code: STORE_ERROR.NO_GUARDIAN_WATCH };
    const { storage, store } = setup();
    const topics = [];
    store.subscribe(RECORD.patientPush, (event) => topics.push(event.topic));

    // 지켜보기 없음
    assert.deepEqual(store.writePatientPush(patient(1)), NO_WATCH);
    // 형식이 깨진 지켜보기는 없는 것으로 본다
    putRaw(storage, accountRecordKey(ACCOUNT_A, RECORD.guardianWatch), { ...watchRecord(1), state: 'OFF' });
    assert.deepEqual(store.writePatientPush(patient(1)), NO_WATCH);
    // REPLACED
    storage.removeItem(accountRecordKey(ACCOUNT_A, RECORD.guardianWatch));
    store.writeGuardianWatch(watchRecord(1, { state: 'REPLACED' }));
    assert.deepEqual(store.writePatientPush(patient(1)), NO_WATCH);
    // watchId 가 다르다
    store.writeGuardianWatch(watchRecord(2));
    assert.deepEqual(store.writePatientPush(patient(1)), NO_WATCH);
    assert.deepEqual(store.writePatientPush(patient(1, { pendingOff: true })), NO_WATCH, '끄는 중 기록도 같다');
    assert.equal(storage.getItem(patientKeyOf(ACCOUNT_A)), null);
    assert.deepEqual(topics, []);

    // 형식이 틀리면 지켜보기와 상관없이 INVALID
    assert.deepEqual(store.writePatientPush(patient(2, { lang: 'fr' })), { ok: false, code: STORE_ERROR.INVALID });
    // 켜진 같은 지켜보기면 쓴다
    assert.deepEqual(store.writePatientPush(patient(2)), { ok: true });
    assert.deepEqual(store.readPatientPush(), patient(2));
    assert.deepEqual(topics, ['patientPush']);
  });

  test('endpointHash 자리에 쓰기 토큰이 오면 INVALID 이고 쓰지 않는다', () => {
    const INVALID = { ok: false, code: STORE_ERROR.INVALID };
    const { storage, store } = setup();
    store.writeGuardianWatch(watchRecord(1));
    const topics = [];
    store.subscribe(RECORD.patientPush, (event) => topics.push(event.topic));

    const swapped = patient(1, { endpointHash: writeTokenOf(1) });
    assert.deepEqual(normalizePatientPush(swapped), swapped, '형식만으로는 가려지지 않는다(둘 다 base64url 43자)');
    assert.deepEqual(store.writePatientPush(swapped), INVALID);
    assert.deepEqual(store.writePatientPush({ ...swapped, pendingOff: true }), INVALID, '끄는 중 기록도 같다');
    assert.equal(storage.getItem(patientKeyOf(ACCOUNT_A)), null);
    assert.deepEqual(topics, []);

    // 저장된 기록이 있어도 덮지 않는다
    assert.deepEqual(store.writePatientPush(patient(1)), { ok: true });
    assert.deepEqual(store.writePatientPush(swapped), INVALID);
    assert.deepEqual(store.readPatientPush(), patient(1));
    assert.ok(!storage.getItem(patientKeyOf(ACCOUNT_A)).includes(writeTokenOf(1)), '쓰기 토큰이 기록에 남지 않는다');
    assert.deepEqual(topics, ['patientPush']);
  });
});

describe('지켜보기 수명을 따라 지움', () => {
  test('지켜보기를 지우는 길 다섯이 모두 patientPush 를 지우고 서버 삭제 대기에는 { watchId, writeToken } 하나만 남긴다', async () => {
    // 실제 코드의 길: 끄기·체류 삭제·동의 철회·자동 삭제는 retireWatchOf(체류 삭제와 자동 삭제는 purgeStayData 안에서)를 거치고,
    // 내 정보 지우기는 접두사 아래 키를 통째로 지운다
    const paths = [
      ['서버 알림 끄기(retireGuardianWatch)', ({ store }) => assert.deepEqual(store.retireGuardianWatch(), { ok: true })],
      ['체류 삭제(deleteStay)', ({ store }) => assert.deepEqual(store.deleteStay(), { ok: true })],
      ['민감정보 동의 철회(withdrawSensitiveConsent)', ({ store }) => assert.equal(store.withdrawSensitiveConsent().ok, true)],
      [
        '출국 7일 뒤 자동 삭제(onAppOpen, 로그인 없이)',
        ({ store, clock }) => {
          clock.ms = Date.parse('2026-10-15T08:00:00+09:00');
          assert.equal(store.getStatus().authenticated, false);
          assert.equal(store.onAppOpen().autoDeletedAccounts, 1);
        },
      ],
      ['내 정보 지우기(deleteAllMyData)', async ({ store }) => assert.equal((await store.deleteAllMyData()).ok, true)],
    ];
    for (const [name, run] of paths) {
      const t = setupOn({ deleteStatus: 503 });
      t.store.writeStay(makeStay());
      const topics = [];
      t.store.subscribe(RECORD.patientPush, (event) => topics.push(event.topic));

      await run(t);
      assert.equal(t.storage.getItem(patientKeyOf(ACCOUNT_A)), null, `${name}: 기록이 저장소에 없다`);
      assert.equal(t.store.readPatientPush(), null, name);
      assert.equal(t.store.readGuardianWatch(), null, name);
      assert.ok(topics.includes('patientPush'), `${name}: 주제를 알린다`);
      assert.deepEqual(t.store.readPendingServerDelete(), [idsOf(1)], `${name}: 대기에는 지켜보기 삭제 하나만`);
      await t.store.retryPendingServerDelete();
      // 서버로는 DELETE /api/watch { watchId, writeToken } 만 나간다(환자 구독 해지를 따로 보내지 않는다)
      const sent = t.fake.serverCalls();
      assert.ok(sent.length > 0, name);
      for (const call of sent) {
        assert.equal(`${call.method} ${call.url}`, `DELETE ${WATCH_PATHS.watch}`, name);
        assert.deepEqual(call.body, idsOf(1), name);
      }
      assert.ok(!t.storage.getItem(DEVICE_KEY.pendingServerDelete).includes(ENDPOINT_HASH), name);
    }
  });

  test('retireWatchOf 는 서버 삭제 대기를 쓴 뒤 patientPush 를 지운다(주제 리스너가 대기를 읽으면 이미 들어 있다)', () => {
    const paths = [
      ['서버 알림 끄기(retireGuardianWatch)', ({ store }) => assert.deepEqual(store.retireGuardianWatch(), { ok: true })],
      ['체류 삭제(deleteStay)', ({ store }) => assert.deepEqual(store.deleteStay(), { ok: true })],
      ['민감정보 동의 철회(withdrawSensitiveConsent)', ({ store }) => assert.equal(store.withdrawSensitiveConsent().ok, true)],
    ];
    for (const [name, run] of paths) {
      const t = setupOn({ deleteStatus: 503 });
      t.store.writeStay(makeStay());
      const seen = [];
      t.store.subscribe(RECORD.patientPush, () => seen.push(t.store.readPendingServerDelete()));

      run(t);
      // 체류 삭제는 끝에 모든 주제를 한 번 더 알린다. 첫 알림이 retireWatchOf 안의 것이다
      assert.ok(seen.length > 0, name);
      for (const pending of seen) assert.deepEqual(pending, [idsOf(1)], `${name}: 환자 기록 주제를 알릴 때 대기에 지켜보기 삭제가 있다`);
      assert.equal(t.store.readPatientPush(), null, name);
    }
  });

  test('지켜보기 레코드 없이 남은 patientPush 도 retireWatchOf 를 거치는 길이 지운다', () => {
    const paths = [
      ['서버 알림 끄기(retireGuardianWatch)', ({ store }) => assert.deepEqual(store.retireGuardianWatch(), { ok: true })],
      [
        '출국 7일 뒤 자동 삭제(onAppOpen, 로그인 없이)',
        ({ store, clock }) => {
          clock.ms = Date.parse('2026-10-15T08:00:00+09:00');
          assert.equal(store.getStatus().authenticated, false);
          assert.equal(store.onAppOpen().autoDeletedAccounts, 1);
        },
      ],
    ];
    for (const [name, run] of paths) {
      const t = setup();
      t.store.writeStay(makeStay());
      putRaw(t.storage, patientKeyOf(ACCOUNT_A), patient(1));
      assert.equal(t.store.readGuardianWatch(), null);
      assert.deepEqual(t.store.readPatientPush(), patient(1));
      const topics = [];
      t.store.subscribe(RECORD.patientPush, (event) => topics.push(event.topic));

      run(t);
      assert.equal(t.storage.getItem(patientKeyOf(ACCOUNT_A)), null, `${name}: 기록이 저장소에 없다`);
      assert.equal(t.store.readPatientPush(), null, name);
      assert.ok(topics.includes('patientPush'), `${name}: 주제를 알린다`);
      assert.deepEqual(t.store.readPendingServerDelete(), [], `${name}: 지운 지켜보기가 없으니 대기도 없다`);
    }
  });

  test('writeGuardianWatch 가 토큰을 바꾸거나 REPLACED 로 쓰면 patientPush 를 지우고, 같은 토큰으로 다시 쓰면 남긴다', () => {
    /** 지켜보기 주제를 알릴 때 환자 기록이 어땠는지 함께 남긴다(같은 동기 구간에 지웠는가) */
    function watchOn() {
      const t = setupOn();
      const seen = [];
      t.store.subscribe(RECORD.guardianWatch, () => seen.push(t.store.readPatientPush()));
      const topics = [];
      t.store.subscribe(RECORD.patientPush, (event) => topics.push(event.topic));
      return { ...t, seen, topics };
    }

    // 같은 토큰으로 다시 쓰기(마감 올리기 결과, 올리지 못함 표시)와 대기열 쓰기는 남긴다
    const same = watchOn();
    assert.deepEqual(same.store.writeGuardianWatch(watchRecord(1, { lastUploaded: { '2026-10-02': ['18:00', '20:00'] } })), { ok: true });
    assert.deepEqual(same.store.writeGuardianWatch(watchRecord(1, { uploadPending: true })), { ok: true });
    assert.deepEqual(same.store.writeBackQueue([{ date: '2026-10-02', by: '18:00', undo: false }]), { ok: true });
    assert.deepEqual(same.store.writeGuardianWatch(watchRecord(1, { uploadPending: true })), { ok: true }, '같은 값');
    assert.deepEqual(same.store.readPatientPush(), patient(1));
    assert.equal(same.seen.length, 3);
    assert.deepEqual(same.topics, []);
    // 형식이 틀린 쓰기는 아무것도 바꾸지 않는다
    assert.deepEqual(same.store.writeGuardianWatch({ ...watchRecord(1), writeToken: 'x' }), { ok: false, code: STORE_ERROR.INVALID });
    assert.deepEqual(same.store.readPatientPush(), patient(1));
    // 보기 전용이면 쓰지 않으니 지우지도 않는다
    same.store.setOnline(false);
    assert.deepEqual(same.store.writeGuardianWatch(null), { ok: false, code: STORE_ERROR.READ_ONLY });
    assert.deepEqual(same.store.readPatientPush(), patient(1));
    assert.deepEqual(same.topics, []);

    const drops = [
      ['다시 등록(같은 watchId, 새 토큰)', watchRecord(1, { writeToken: writeTokenOf(9) })],
      ['갈아 끼움(REPLACED)', watchRecord(1, { state: 'REPLACED' })],
      ['다른 watchId', watchRecord(2)],
      ['null', null],
    ];
    for (const [name, next] of drops) {
      const t = watchOn();
      assert.deepEqual(t.store.writeGuardianWatch(next), { ok: true }, name);
      assert.equal(t.store.readPatientPush(), null, name);
      assert.equal(t.storage.getItem(patientKeyOf(ACCOUNT_A)), null, name);
      assert.deepEqual(t.seen, [null], `${name}: 지켜보기 주제를 알릴 때 이미 없다`);
      assert.deepEqual(t.topics, ['patientPush'], name);
      // 서버 해지를 따로 보내지 않는다(다시 등록과 서버 지우기가 서버의 환자 구독을 지운다)
      assert.deepEqual(t.store.readPendingServerDelete(), [], name);
    }

    // 지켜보기 레코드 없이 남은 기록도 null 쓰기가 지운다
    const orphan = setup();
    putRaw(orphan.storage, patientKeyOf(ACCOUNT_A), patient(1));
    assert.deepEqual(orphan.store.writeGuardianWatch(null), { ok: true });
    assert.equal(orphan.storage.getItem(patientKeyOf(ACCOUNT_A)), null);
  });

  test('writeGuardianWatch 의 지켜보기 쓰기가 저장소 실패로 실패해도 patientPush 는 지운다', () => {
    const cases = [
      ['다시 등록(같은 watchId, 새 토큰)', watchRecord(1, { writeToken: writeTokenOf(9) })],
      ['갈아 끼움(REPLACED)', watchRecord(1, { state: 'REPLACED' })],
      ['다른 watchId', watchRecord(2)],
      ['null', null],
    ];
    const watchKey = accountRecordKey(ACCOUNT_A, RECORD.guardianWatch);
    for (const [name, next] of cases) {
      let blocked = false;
      const storage = throwingStorage((key) => blocked && key === watchKey);
      const clock = { ms: T0 };
      const store = makeStore({ storage, clock, fake: fakeFetch() });
      signIn(store, clock);
      assert.deepEqual(store.writeGuardianWatch(watchRecord(1)), { ok: true });
      assert.deepEqual(store.writePatientPush(patient(1)), { ok: true });
      const topics = [];
      store.subscribe('*', (event) => topics.push(event.topic));

      blocked = true;
      assert.deepEqual(store.writeGuardianWatch(next), { ok: false, code: STORE_ERROR.STORAGE_FAILED }, name);
      assert.equal(storage.getItem(patientKeyOf(ACCOUNT_A)), null, `${name}: 환자 기록은 지웠다`);
      assert.equal(store.readPatientPush(), null, name);
      assert.deepEqual(store.readGuardianWatch(), watchRecord(1), `${name}: 지켜보기는 그대로다`);
      assert.deepEqual(topics, ['patientPush'], `${name}: 환자 기록 주제만 알린다`);
    }
  });

  test('내 정보 지우기 뒤 접두사 아래에 patientPush 키가 없다', async () => {
    const { storage, clock, store } = setupOn({ deleteStatus: 503 });
    signIn(store, clock, ACCOUNT_B);
    store.writeGuardianWatch(watchRecord(2));
    store.writePatientPush(patient(2, { pendingOff: true }));
    assert.equal(storageKeys(storage).filter((key) => key.endsWith(`.${RECORD.patientPush}`)).length, 2);

    await store.deleteAllMyData();
    assert.deepEqual(storageKeys(storage).filter((key) => key.endsWith(`.${RECORD.patientPush}`)), []);
    const kept = [DEVICE_KEY.lang, DEVICE_KEY.logoutPending, DEVICE_KEY.pendingServerDelete];
    assert.deepEqual(storageKeys(storage).filter((key) => !kept.includes(key)), [], '언어, 로그아웃 보류, 서버 삭제 대기만 남는다');
    assert.deepEqual(
      store.readPendingServerDelete().map((item) => item.watchId).sort(),
      [watchIdOf(1), watchIdOf(2)],
    );
    for (const item of store.readPendingServerDelete()) assert.deepEqual(Object.keys(item).sort(), ['watchId', 'writeToken']);
  });

  test('계정이 다르면 patientPush 가 섞이지 않는다', () => {
    const { clock, store } = setupOn();
    const events = [];
    store.subscribe(RECORD.patientPush, (event) => events.push(event));

    signIn(store, clock, ACCOUNT_B);
    assert.equal(store.readPatientPush(), null, '다른 계정의 기록은 읽히지 않는다');
    assert.deepEqual(store.writePatientPush(patient(1)), { ok: false, code: STORE_ERROR.NO_GUARDIAN_WATCH }, 'A 의 지켜보기로는 쓰지 못한다');
    store.writeGuardianWatch(watchRecord(2));
    assert.deepEqual(store.writePatientPush(patient(2, { lang: 'en' })), { ok: true });
    assert.deepEqual(store.readPatientPush(), patient(2, { lang: 'en' }));

    signIn(store, clock, ACCOUNT_A);
    assert.deepEqual(store.readPatientPush(), patient(1));

    // B 의 지켜보기를 꺼도 A 의 기록은 그대로다
    signIn(store, clock, ACCOUNT_B);
    events.length = 0;
    assert.deepEqual(store.retireGuardianWatch(), { ok: true });
    assert.equal(store.readPatientPush(), null);
    assert.deepEqual(events, [{ topic: 'patientPush', accountKey: ACCOUNT_B }]);
    signIn(store, clock, ACCOUNT_A);
    assert.deepEqual(store.readPatientPush(), patient(1));
  });
});

describe("'켜진 환자 기록' 판정 isPatientPushOn (전체 검토 b)", () => {
  test('지켜보기를 넘기면 끄는 중이 아니고 그 지켜보기가 ON 이며 watchId 가 같을 때만 참이다(알림 칸 태그 공유, 켜짐 표시)', () => {
    const watch = watchRecord(1);
    assert.equal(isPatientPushOn(patient(1), { watch }), true);
    assert.equal(isPatientPushOn(patient(1, { pendingOff: true }), { watch }), false, '끄는 중');
    assert.equal(isPatientPushOn(patient(1), { watch: watchRecord(2) }), false, '다른 watchId');
    for (const state of ['REPLACED', 'NONE']) assert.equal(isPatientPushOn(patient(1), { watch: watchRecord(1, { state }) }), false, state);
    for (const missing of [null, undefined]) assert.equal(isPatientPushOn(patient(1), { watch: missing }), false, String(missing));
    assert.equal(isPatientPushOn(patient(1)), false, '지켜보기를 넘기지 않으면 엄한 쪽(거짓)이다');
    for (const broken of [null, undefined, 'x', [], {}]) assert.equal(isPatientPushOn(broken, { watch }), false, JSON.stringify(broken));
    // 형식이 틀린 watchId 는 같아도 붙지 않는다(실행기의 isOnWatch 와 같다)
    assert.equal(isPatientPushOn(patient(1, { watchId: 'short' }), { watch: watchRecord(1, { watchId: 'short' }) }), false);
  });

  test('ignoreWatch 면 지켜보기를 보지 않고 끄는 중이 아닌가만 본다(브라우저 구독의 사용자 판단)', () => {
    assert.equal(isPatientPushOn(patient(1), { ignoreWatch: true }), true);
    assert.equal(isPatientPushOn(patient(1), { ignoreWatch: true, watch: watchRecord(2) }), true, '지켜보기가 달라도 센다');
    assert.equal(isPatientPushOn(patient(1, { pendingOff: true }), { ignoreWatch: true }), false);
    assert.equal(isPatientPushOn(patient(1, { pendingOff: undefined }), { ignoreWatch: true }), false, '불리언 거짓일 때만 켜짐');
    assert.equal(isPatientPushOn(null, { ignoreWatch: true }), false);
  });

  test('알림 실행기, 구독 실행기, 저장소가 따로 판정하지 않고 같은 함수를 쓴다', () => {
    for (const file of ['lib/notify/runtime.js', 'lib/notify/guardianPush.js', 'lib/store/store.js']) {
      const source = readFileSync(join(ROOT, file), 'utf8');
      assert.match(source, /\bisPatientPushOn\(/, `${file} 이 isPatientPushOn 을 부른다`);
      assert.doesNotMatch(source, /pendingOff\s*[!=]==\s*false/, `${file} 에 따로 된 켜짐 판정이 없다`);
    }
  });
});
