// 보호자 구독 다시 맞추기와 상태 조회 시각 (docs/superpowers/plans/2026-11-15-server-push-guardian-ui.md 정한 값 8·14, Task 5)
//
//   planReconcile(input)   구독 기록과 지금 상태 → { retire, repost, renewNeeded }
//   planPatientReconcile(input)  환자 마감 알림 기록과 지금 상태 → { action, renewNeeded }
//                          (docs/superpowers/plans/2026-11-18-server-push-patient-device.md 정한 값 18, Task 6)
//   statusTimes(input)     오늘 남은 마감 → 상태 조회 시각(ms) 목록
//   liveWatchIdsOf(copies) 살아 있는 사본의 watchId (겹침 입력)
//   movedWatchIdsOf(record) 상태 조회가 subscriptionActive 거짓이라 한 watchId (MOVED, 다른 기기가 구독을 가져감)
//   todayDeadlinesOf(copy, date)  그 날짜 환자 복귀 마감 시각 (겹침 입력)
//
// 다시 맞추기 규칙(정한 값 8)
//   - 살아 있는 사본 어디에도 없는 watchId 의 구독: retire
//   - 기기 알림 스위치가 꺼졌거나 권한이 granted 가 아님: 모두 retire
//   - MOVED(상태 조회가 subscriptionActive 거짓이라 한 구독)는 다시 POST 와 renewNeeded 에서 뺀다. 다시 POST 하면 서버가 구독을
//     바꿔 다른 휴대폰에 '기기가 바뀌었어요'를 보내고 구독을 되찾는다. MOVED 는 '이 휴대폰에서 다시 받기'(takeOver)로만 푼다(정한 값 9)
//   - 남은 구독(MOVED 제외)이 없거나 설정의 키를 모르면(설정 꺼짐, 못 읽음) 다시 POST 와 renewNeeded 를 정하지 않는다(끄기만 한다)
//   - 설정의 VAPID 키가 남은 구독 어느 하나의 키와 다르거나, 브라우저 구독의 키를 읽을 수 있고 설정과 다르거나, 브라우저 구독이
//     없음: renewNeeded 이고 다시 POST 하지 않는다. 저절로 구독하지 않는다(결정 19, Safari 는 구독에 사용자 동작이 필요하다).
//     브라우저 구독은 기기에 하나라(정한 값 7) 한 구독이라도 옛 키면 다시 켜기다
//   - 그 밖에 endpoint 해시가 다르거나 언어가 바뀐 구독(gone 이 아닌 것): 같은 브라우저 구독으로 다시 POST. 이 휴대폰은 MOVED 를
//     상태 조회로만 알므로 실행기는 보내기 전에 그 지켜보기의 상태를 먼저 묻고 이 계획을 다시 세운다(guardianPush.js)
//
// 환자 마감 알림 다시 맞추기 규칙(정한 값 18). 기록은 이 계정의 patientPush 하나다. 설정·브라우저를 읽기 전(지역 단계)과 읽은 뒤로 나눈다
//   - 끄는 중(pendingOff)이면 해지를 다시 보낸다(UNREMIND). 설정 꺼짐, 기기 알림 스위치, 권한과 무관하다
//   - 기기 알림 스위치가 꺼졌거나 권한이 granted 가 아니면 끈다(OFF)
//   - 읽은 뒤: 켜진 같은 지켜보기(guardianWatch ON, 같은 watchId)가 아니거나 설정 키를 모르면 정하지 않는다. 설정 키가 기록과
//     다르거나, 브라우저 구독의 키를 읽을 수 있고 설정과 다르거나, 브라우저 구독이 없으면 renewNeeded 이고 다시 POST 하지 않는다
//     (저절로 구독하지 않는다). 그 밖에 endpoint 해시나 언어가 다르면 같은 브라우저 구독으로 다시 POST(REPOST)
//   - 환자 기록에는 MOVED 가 없다(서버가 환자 구독을 덮어쓰고 이전 기기에 알리지 않는다, 정한 값 2) 그래서 상태를 먼저 묻지 않는다
//
// 순수 함수다. 저장소·네트워크·브라우저 API 를 쓰지 않는다. 시각은 KST 도우미로만 계산한다.

import { WATCH_ID_RE } from '../../src/guardian/watchRequests.js';
import { LANGS } from '../../src/i18n/index.js';
import { DEFAULTS } from '../../src/stay/defaults.js';
import { isClockTime, isDateString, kstInstantMs } from '../../src/stay/time.js';

/** 상태 조회: 마감 몇 ms 전에 묻는가 */
export const STATUS_BEFORE_MS = 60_000;

/** 환자 마감 알림 다시 맞추기에서 할 일(planPatientReconcile 의 action) */
export const PATIENT_ACTION = Object.freeze({
  NONE: 'NONE',
  /** 끄는 중인 기록의 해지를 다시 보낸다 */
  UNREMIND: 'UNREMIND',
  /** 기기 알림 스위치나 권한이 꺼져 끈다 */
  OFF: 'OFF',
  /** 같은 브라우저 구독으로 다시 POST /api/watch/remind */
  REPOST: 'REPOST',
});

const MINUTE_MS = 60_000;
const isWatchId = (value) => typeof value === 'string' && WATCH_ID_RE.test(value);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * 상태 조회가 subscriptionActive 거짓이라 한 watchId (MOVED). 구독이 있는지는 보지 않는다.
 * @param {{ status?: Array<{ watchId: string, active: boolean|null }> } | null} record
 * @returns {Set<string>}
 */
export function movedWatchIdsOf(record) {
  const status = Array.isArray(record?.status) ? record.status : [];
  return new Set(status.filter((item) => item?.active === false && isWatchId(item.watchId)).map((item) => item.watchId));
}

/**
 * @param {object} input
 * @param {{ subs?: Array<{ watchId: string, lang: string, endpointHash: string, vapidKey: string }>, gone?: string[],
 *   status?: Array<{ watchId: string, active: boolean|null }> } | null} input.record  status 의 active 거짓은 MOVED 다
 * @param {Iterable<string>} input.liveWatchIds  살아 있는 사본의 watchId
 * @param {boolean} input.mainOn  기기 알림 스위치(prefs.notifications)
 * @param {string|null|undefined} input.permission  Notification.permission
 * @param {{ endpointHash: string, vapidKey?: string } | null} input.browser  브라우저 구독(없으면 null)
 * @param {string|null} input.configKey  설정의 VAPID 공개키(꺼짐이거나 못 읽으면 null)
 * @param {string} input.lang  지금 언어
 * @returns {{ retire: string[], repost: string[], renewNeeded: boolean }}
 */
export function planReconcile({ record, liveWatchIds, mainOn, permission, browser, configKey, lang } = {}) {
  const subs = Array.isArray(record?.subs) ? record.subs : [];
  const live = new Set(liveWatchIds instanceof Set || Array.isArray(liveWatchIds) ? liveWatchIds : []);
  const allOff = mainOn !== true || permission !== 'granted';
  const retire = subs.filter((sub) => allOff || !live.has(sub.watchId)).map((sub) => sub.watchId);
  const moved = movedWatchIdsOf(record);
  const kept = allOff ? [] : subs.filter((sub) => live.has(sub.watchId) && !moved.has(sub.watchId));
  if (kept.length === 0 || typeof configKey !== 'string' || configKey === '') return { retire, repost: [], renewNeeded: false };

  const browserKeyDiffers = typeof browser?.vapidKey === 'string' && browser.vapidKey !== configKey;
  if (!browser || browserKeyDiffers || kept.some((sub) => sub.vapidKey !== configKey)) return { retire, repost: [], renewNeeded: true };

  const gone = new Set(Array.isArray(record?.gone) ? record.gone : []);
  const currentLang = LANGS.includes(lang) ? lang : null;
  const repost = kept
    .filter((sub) => !gone.has(sub.watchId))
    .filter((sub) => sub.endpointHash !== browser.endpointHash || (currentLang !== null && sub.lang !== currentLang))
    .map((sub) => sub.watchId);
  return { retire, repost, renewNeeded: false };
}

/**
 * 환자 마감 알림 기록 하나의 다시 맞추기(위 규칙).
 * @param {object} input
 * @param {{ watchId: string, lang: string, endpointHash: string, vapidKey: string, pendingOff: boolean } | null} input.record
 *   이 계정의 patientPush
 * @param {{ watchId: string, state: string } | null} input.watch  이 계정의 guardianWatch(watchId 와 state 만 본다)
 * @param {boolean} input.mainOn  기기 알림 스위치(prefs.notifications)
 * @param {string|null|undefined} input.permission  Notification.permission
 * @param {{ endpointHash: string|null, vapidKey?: string } | null} input.browser  null 이면 설정·브라우저를 읽기 전(UNREMIND, OFF 만
 *   정한다). endpointHash 가 null 이면 브라우저 구독이 없다. vapidKey 는 읽을 수 있을 때만
 * @param {string|null} input.configKey  설정의 VAPID 공개키(꺼짐이거나 못 읽으면 null)
 * @param {string} input.lang  지금 언어
 * @returns {{ action: 'NONE'|'UNREMIND'|'OFF'|'REPOST', renewNeeded: boolean }}
 */
export function planPatientReconcile({ record, watch, mainOn, permission, browser, configKey, lang } = {}) {
  const none = { action: PATIENT_ACTION.NONE, renewNeeded: false };
  if (!isPlainObject(record) || !isWatchId(record.watchId)) return none;
  if (record.pendingOff === true) return { action: PATIENT_ACTION.UNREMIND, renewNeeded: false };
  if (mainOn !== true || permission !== 'granted') return { action: PATIENT_ACTION.OFF, renewNeeded: false };
  if (!isPlainObject(browser)) return none;
  // 같은 계정의 켜진 같은 지켜보기에만 붙는다(저장소가 지키지만 다시 본다). 아니면 그 토큰으로 다시 POST 하지 않는다
  if (watch?.state !== 'ON' || watch.watchId !== record.watchId) return none;
  if (typeof configKey !== 'string' || configKey === '') return none;

  const browserKeyDiffers = typeof browser.vapidKey === 'string' && browser.vapidKey !== configKey;
  if (typeof browser.endpointHash !== 'string' || browserKeyDiffers || record.vapidKey !== configKey) {
    return { action: PATIENT_ACTION.NONE, renewNeeded: true };
  }
  const currentLang = LANGS.includes(lang) ? lang : null;
  if (record.endpointHash !== browser.endpointHash || (currentLang !== null && record.lang !== currentLang)) {
    return { action: PATIENT_ACTION.REPOST, renewNeeded: false };
  }
  return none;
}

/**
 * 오늘 남은 마감마다 마감 60초 전과 마감 + (유예 + 1)분. 지금 이후만, 겹치지 않게, 이른 것부터.
 * @param {{ deadlines: string[], date: string, nowMs: number, graceMin?: number }} input
 *   graceMin 이 숫자가 아니면 DEFAULTS.notifications.serverPushGraceMin
 * @returns {number[]}
 */
export function statusTimes({ deadlines, date, nowMs, graceMin } = {}) {
  if (!Array.isArray(deadlines) || !isDateString(date) || !Number.isFinite(nowMs)) return [];
  const grace = Number.isFinite(graceMin) && graceMin >= 0 ? graceMin : DEFAULTS.notifications.serverPushGraceMin;
  const times = new Set();
  for (const by of deadlines) {
    if (!isClockTime(by)) continue;
    const at = kstInstantMs(date, by);
    for (const time of [at - STATUS_BEFORE_MS, at + (grace + 1) * MINUTE_MS]) {
      if (time > nowMs) times.add(time);
    }
  }
  return [...times].sort((a, b) => a - b);
}

/**
 * 사본 목록 → 형식에 맞는 watchId (겹치지 않게, 처음 나온 차례)
 * @param {Array<{ snapshot?: { watchId?: string } }> | null} copies
 * @returns {string[]}
 */
export function liveWatchIdsOf(copies) {
  if (!Array.isArray(copies)) return [];
  const ids = [];
  for (const copy of copies) {
    const watchId = copy?.snapshot?.watchId;
    if (isWatchId(watchId) && !ids.includes(watchId)) ids.push(watchId);
  }
  return ids;
}

/**
 * 사본 하나의 그 날짜 환자 복귀 마감 시각(HH:MM). 형식이 틀린 것은 뺀다.
 * @returns {string[]}
 */
export function todayDeadlinesOf(copy, date) {
  const days = copy?.snapshot?.days;
  if (!Array.isArray(days)) return [];
  const day = days.find((item) => item?.date === date);
  const returns = Array.isArray(day?.patientReturn) ? day.patientReturn : [];
  return returns.map((item) => item?.by).filter((by) => isClockTime(by));
}
