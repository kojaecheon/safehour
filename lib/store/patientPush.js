// 환자 기기의 서버 알림 마감 알림 기록 모양: 계정 레코드 patientPush
// (docs/superpowers/plans/2026-11-18-server-push-patient-device.md '공용 모양', 정한 값 16·17·19, Task 4)
//
//   patientPush (safehour.v2.<계정 키>.patientPush)
//     { watchId, lang, endpointHash, vapidKey, pendingOff }
//     watchId:      환자 구독을 건 지켜보기(같은 계정 guardianWatch 의 watchId)
//     lang:         구독 때 보낸 언어
//     endpointHash: 구독 endpoint 의 SHA-256(채움 없는 base64url 43자), vapidKey 는 구독 때 쓴 VAPID 공개키(공개 값).
//                   둘의 형식은 보호자 구독 기록(guardianPush.js)의 같은 필드와 같다
//     pendingOff:   끄는 중(서버 해지가 아직 닿지 않았다). 참이면 이 기기 브라우저 구독의 사용자로 세지 않는다
//
// - 허용 목록 필드만 새로 만들어 담는다. 구독 endpoint 원문, p256dh, auth, 쓰기 토큰과 모르는 필드는 들어와도 버린다
//   (쓰기 토큰은 guardianWatch 에만 있다. 해지는 그 토큰으로 보낸다)
// - 형식이 틀리면 null 이다(일부만 살리지 않는다)
//
// 순수 함수다. 저장소·네트워크·브라우저 API 를 쓰지 않는다.

import { LANGS } from '../../src/i18n/index.js';
import { WATCH_ID_RE } from '../../src/guardian/watchRequests.js';
import { ENDPOINT_HASH_RE, VAPID_KEY_RE } from './guardianPush.js';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const matches = (re, value) => typeof value === 'string' && re.test(value);

/**
 * patientPush 레코드. 형식이 틀리면 null.
 * @param {unknown} value
 * @returns {{ watchId: string, lang: string, endpointHash: string, vapidKey: string, pendingOff: boolean } | null}
 */
export function normalizePatientPush(value) {
  if (!isPlainObject(value)) return null;
  const { watchId, lang, endpointHash, vapidKey, pendingOff } = value;
  if (!matches(WATCH_ID_RE, watchId) || !LANGS.includes(lang)) return null;
  if (!matches(ENDPOINT_HASH_RE, endpointHash) || !matches(VAPID_KEY_RE, vapidKey)) return null;
  if (typeof pendingOff !== 'boolean') return null;
  return { watchId, lang, endpointHash, vapidKey, pendingOff };
}
