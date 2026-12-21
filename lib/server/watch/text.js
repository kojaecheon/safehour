// 서버 푸시 문구 (ADR-0012 · 계획 작업 5 · 환자 기기 푸시 계획 2026-11-18 정한 값 10·20)
//
// 보호자 기기와 환자 기기 잠금 화면에 그대로 뜨는 문구다. 규칙은 기기 알림(lib/notify/text.js)과 같다.
// - 본문은 notifications 이름공간의 안전 문구다. 언어는 safetyPair(lang, reviewed).primary 하나뿐이고
//   (ja·zh 는 검수 스위치가 꺼져 있으면 영어), 제목도 같은 언어로 쓴다.
// - 문구에 넣는 값은 마감 시각 {time}("HH:MM") 하나뿐이다. 장소·병원·조건 값은 받을 자리가 없다.
// - 마감 지남 문구는 '확인이 없다'는 사실만 쓴다. 돌아오지 않았다고 단정하지 않는다.
// - payload 는 { title, body, url, tag } 네 값뿐이다. 보호자 기기로 가는 셋은 url '/g', 환자 마감 알림(PATIENT_REMINDER)은
//   url '/today' 다. tag 의 날짜·시각은 암호화된 본문 안에만 있다. 환자 쪽 sh-back-<날짜>-<시각>은 같은 마감의 기기 마감 지남
//   알림과 알림 칸 한 줄로 맞추는 데 쓴다.
// - 보호자 마감 tag(마감 지남 OVERDUE, 복귀 확인 CONFIRMED)는 sh-watch-<날짜>-<시각>-<구분 값>이다. 구분 값은 보낼 때 읽은 그
//   지켜보기 보호자 구독의 subId 를 줄인 8자 16진수이고(src/guardian/watchTag.js, 보호자 기기 알림과 같은 함수), subId 원문은
//   payload 에 싣지 않는다. 같은 구독이면 확인 알림이 같은 마감의 마감 지남 알림을 갈아 끼우고, 한 기기에서 구독한 다른 환자의
//   같은 분 마감 알림과는 tag 가 달라 따로 남는다. subId 가 없거나 형식이 틀리면 구분 값 없는 옛 모양 sh-watch-<날짜>-<시각>으로
//   만든다(문구를 버리지 않는다). 기기 바뀜(sh-watch-device)과 환자 마감 알림(sh-back-)에는 구분 값을 붙이지 않는다.
// - 모르는 kind, 형식이 틀린 시각·날짜면 문구를 만들지 않는다(null). 키 이름이 알림으로 새지 않게.
//
// lib/server 아래에서 i18n 을 가져오는 예외 파일이다(test/i18n-languages.test.js 의 허용 목록).
// 표시 문구만 만들고 판정에는 쓰이지 않는다. i18n 입구(safetyPair·translate)만 가져오고 검수 스위치 값은
// 직접 읽지 않는다. 부르는 쪽이 ctx.reviewed 로 넘기고, 넘기지 않으면 safetyPair 의 기본값(이 빌드의 값)을 쓴다.

import { watchNotificationTag, watchTagPart } from '../../../src/guardian/watchTag.js';
import { safetyPair, translate } from '../../../src/i18n/index.js';
import { isClockTime, isDateString } from '../../../src/stay/time.js';
import { NOTIFY_TITLE_KEY } from '../../notify/text.js';

export const PUSH_KIND = Object.freeze({
  OVERDUE: 'OVERDUE',
  CONFIRMED: 'CONFIRMED',
  DEVICE_CHANGED: 'DEVICE_CHANGED',
  PATIENT_REMINDER: 'PATIENT_REMINDER',
});

export const PUSH_TEXT_KEY = Object.freeze({
  [PUSH_KIND.OVERDUE]: 'notifications.serverCompanionOverdue',
  [PUSH_KIND.CONFIRMED]: 'notifications.serverCompanionConfirmed',
  [PUSH_KIND.DEVICE_CHANGED]: 'notifications.serverDeviceChanged',
  [PUSH_KIND.PATIENT_REMINDER]: 'notifications.serverPatientReminder',
});

/** 알림을 누르면 열리는 화면: 보호자 화면과 환자의 오늘 화면 */
const GUARDIAN_URL = '/g';
const PATIENT_URL = '/today';
const DEVICE_TAG = 'sh-watch-device';

/** 보호자 마감 tag: 그 구독의 subId 를 줄인 구분 값을 끝에 붙인다. subId 가 없거나 형식이 틀리면 옛 모양이다 */
const guardianDeadlineTag = (date, time, subId) => watchNotificationTag(date, time, watchTagPart(subId));

/** 종류마다 여는 화면과 tag. tag 가 함수면 마감(날짜·시각)이 있어야 하는 종류다. subId 는 보호자 마감 tag 만 쓴다 */
const PUSH_TARGET = Object.freeze({
  [PUSH_KIND.OVERDUE]: Object.freeze({ url: GUARDIAN_URL, tag: guardianDeadlineTag }),
  [PUSH_KIND.CONFIRMED]: Object.freeze({ url: GUARDIAN_URL, tag: guardianDeadlineTag }),
  [PUSH_KIND.DEVICE_CHANGED]: Object.freeze({ url: GUARDIAN_URL, tag: DEVICE_TAG }),
  [PUSH_KIND.PATIENT_REMINDER]: Object.freeze({ url: PATIENT_URL, tag: (date, time) => `sh-back-${date}-${time}` }),
});

/**
 * @param {'OVERDUE'|'CONFIRMED'|'DEVICE_CHANGED'|'PATIENT_REMINDER'} kind
 * @param {{ date?: string, time?: string, lang?: string, subId?: string }} input  date·time 은 DEVICE_CHANGED 에서 쓰지 않는다.
 *   subId 는 보낼 구독의 id 이고 OVERDUE·CONFIRMED 의 tag 구분 값에만 쓴다(원문은 싣지 않는다)
 * @param {{ ja: boolean, zh: boolean }} [reviewed]  안전 문구 검수 스위치 (없으면 safetyPair 의 기본값)
 * @returns {string | null}  JSON { title, body, url, tag }
 */
export function pushPayload(kind, { date, time, lang, subId } = {}, reviewed) {
  if (typeof kind !== 'string' || !Object.hasOwn(PUSH_TEXT_KEY, kind)) return null;
  const target = PUSH_TARGET[kind];
  const withTime = typeof target.tag === 'function';
  if (withTime && (!isClockTime(time) || !isDateString(date))) return null;
  const textLang = safetyPair(lang, reviewed).primary;
  return JSON.stringify({
    title: translate(NOTIFY_TITLE_KEY, textLang),
    body: withTime ? translate(PUSH_TEXT_KEY[kind], textLang, { time }) : translate(PUSH_TEXT_KEY[kind], textLang),
    url: target.url,
    tag: withTime ? target.tag(date, time, subId) : target.tag,
  });
}
