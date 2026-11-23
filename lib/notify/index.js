// 기기 알림, 공개 진입점 (AX-319 · docs/business-rules.md '알림과 카드', lib/notify/AGENTS.md)
//
//   planNotifications(dayPlan, { nowMs })   하루 일정 → 알림 예약 (순수 함수)
//   notificationText(item, lang)             예약 항목 → { title, body, lang } (조건·병원·복약 정보 없음)
//   createNotifier({ store, deliver })       앱이 연 동안 예약 시각에 기기 알림·앱 안 배너를 낸다
//   deliverToDevice(item, { store })         설정·권한을 확인하고 기기 알림 한 장을 낸다 (권한 요청은 안 한다)
//   getNotifier()                            브라우저 기본 실행기 (서버에서는 null)
//   readPushSupport(win, { installed })      보호자 서버 알림 지원 판별 (Task 5, 순수 함수)
//   planReconcile(input), statusTimes(input) 보호자 구독 다시 맞추기와 상태 조회 시각 (순수 함수)
//   createGuardianPush({ store, ... })       보호자 서버 알림 구독 실행기
//   getGuardianPush()                        브라우저 기본 구독 실행기 (서버에서는 null). 화면 훅은 useGuardianPush.js
//   planPatientReconcile(input)              환자 마감 알림 다시 맞추기 (순수 함수, 2026-11-18 계획 Task 6)
//                                            실행기의 getPatientState·turnOnPatient·turnOffPatient, 화면 훅 usePatientPush
//
// 앱 안 배너 부품은 components/pwa/NotificationBanner.js 다.

export {
  NOTIFY_ITEM_FIELDS,
  NOTIFY_KIND,
  NOTIFY_TEXT_KEY,
  SAME_TIME_GRACE_MIN,
  planNotifications,
} from './schedule.js';
export { NOTIFY_TITLE_KEY, notificationText } from './text.js';
export { NOTIFIER_MAX_WAIT_MS, createNotifier } from './runtime.js';
export { NOTIFICATION_ICON, NOTIFICATION_OPEN_URL, deliverToDevice } from './device.js';
export { PUSH_SUPPORT, pushSupport, readPushSupport } from './pushSupport.js';
export { PATIENT_ACTION, planPatientReconcile, planReconcile, statusTimes } from './guardianPushPlan.js';
export { IDLE_PATIENT_STATE, IDLE_STATE, PATIENT_KEY, PUSH_RESULT, createGuardianPush } from './guardianPush.js';
export { getGuardianPush, getNotifier } from './client.js';
