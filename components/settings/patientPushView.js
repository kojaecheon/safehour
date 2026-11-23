// 설정 '서버 알림' 절의 '앱이 닫혀 있어도 마감 알림 받기' 항목 표시 규칙
// (docs/superpowers/plans/2026-11-18-server-push-patient-device.md Task 7, 정한 값 11·12·18·21·22·23)
//
//   patientPushViewModel({ enabled, checked, watchState, state, readOnly, mainOn, lastAction })
//     → { visible, itemState, showSwitch, switchOn, canToggle, locked, action, iosStepKeys, lineKeys, consentKeys, safetyKeys,
//         resultKey, resultAlert, hiddenResultKey }
//   PATIENT_IOS_STEP_KEYS      아이폰 Safari 탭의 설치 안내 네 단계(A-3 단계 1~3 + 넷째 단계)
//   PATIENT_PUSH_RESULT_LINE   실행기 결과(PUSH_RESULT)의 환자 쪽 값 → 결과 줄 문구 키
//   PATIENT_ACTION_LABEL       버튼(PUSH_ACTION.RENEW, RELOAD) → 버튼 이름 키
//   PATIENT_PAIR_KEYS          두 언어로 그리는 줄(settings safety 블록의 문장)
//
// 정한 것
//   - 보이는 조건: 서버 알림 스위치가 켜져 있고(enabled) 지켜보기가 ON 일 때, 또는 이 계정에 켜진(끄는 중 포함) 환자 기록이 있을 때.
//     켜진 기록이 있는데 스위치가 꺼졌다고 서버가 답했으면(checked 이고 enabled 가 아님) PAUSED 줄과 끄기만 있다. 서버가 답하지
//     못했으면 쉬고 있다고 말하지 않는다(A-2 절의 멈춤 줄과 같은 기준). 지켜보기가 ON 이 아니면 끄는 중일 때만 보인다.
//   - 기기 알림 스위치(prefs.notifications)가 꺼졌는데 켜진 기록이 남아 있으면(다시 맞추기가 끄기 전) 켜진 것으로 그리지 않는다
//     (A-3 mainOn 과 같다, 부모를 끄면 자식도 꺼진다). 켜기를 누르면 기기 알림 스위치도 켠다(정한 값 12).
//   - 상태 순서: 켜진 기록이 있으면 쉼(PAUSED), 다시 켜기(RENEW_NEEDED), 받는 중(ON). 없으면 켜는 중(WORKING), 지원 판별(차단,
//     아이폰 둘, 지원 안 됨), 준비 확인 실패(SW_NOT_READY), 켤 수 있음(AVAILABLE). 끄는 중인데 지금 켤 수 없으면(스위치 꺼짐,
//     지켜보기 없음) 스위치는 꺼진 채 막힌다.
//   - 끄는 중이면 끄는 중 줄(settings.patientPushOffPending)을 결과와 무관하게 상태 줄 끝에 둔다. 끄는 중에 일하는 것은 켜는 중이
//     아니므로 WORKING 으로 그리지 않는다.
//   - 보기 전용이면 스위치를 막고 다시 켜기를 숨긴다. 안내 줄은 절이 이미 보인다(settings.readOnlyNote·settings.offlineNote).
//     같은 줄을 두 번 그리지 않으므로 보기 전용 결과 줄(READ_ONLY)도 그리지 않는다. 쓰기 가능해진 뒤라면 지난 결과다.
//   - 보관 줄, 법률 검토 전 줄(consentKeys)과 도착 비보장 줄(safetyKeys)은 보이는 동안 늘 있다(설계서 5.5, 배지 없음).
//   - 결과 줄은 A-3 과 같은 규칙으로 지금 상태와 맞을 때만 보인다(검토 I1): 켜짐은 받는 중에서만, 끄기 완료와 이 휴대폰에서만 끔
//     (OFF_LOCAL)은 스위치가 꺼졌고 끄는 중이 아닐 때만, 권한 잃음은 스위치가 꺼졌을 때만, 끄는 중은 끄는 중일 때만, 실패는 받는
//     중(ON)이 아닐 때만. 상태 줄과 같은 문구면 한 번만 보인다. 모르는 값은 줄이 없다.
//   - 이 휴대폰에서만 끔(OFF_LOCAL)은 해지를 서버가 받지 않아(400) 기록만 지운 것이다. 서버에서 지웠다고 말하지 않고, 남은 서버
//     구독의 알림이 올 수 있어 alert 로 알린다. 다시 맞추기가 남긴 것도 같다(전체 검토 보안 Low 1).
//   - 서버 꺼짐(OFF)은 켜기·다시 켜기가 돌려받은 결과일 때만 실패 줄이다(화면을 연 뒤 서버 스위치가 꺼진 때, 절은 아직 켜져 있다고
//     보일 수 있다). 바탕 길은 OFF 를 남기지 않는다. 쉼 상태 줄(settings.patientPushPaused)은 절의 멈춤 줄 뒤에 붙는 짧은 줄이라
//     결과 줄로 쓰지 않는다.
//   - GONE 은 다시 맞추기(동작 기록 없음)와 다시 켜기가 켜진 기록을 그대로 둔 채 남긴다. 그래서 받는 중(ON)에도 보인다. 켜기가 남긴
//     GONE 은 기록을 쓰지 않으므로, 그 뒤 받는 중이면 다른 곳에서 켠 것이라 지난 결과다.
//   - 화면이 시작한 끄기가 끄기 완료나 이 휴대폰에서만 끔으로 끝나 항목이 숨으면(쉼에서 끔 등) 항목 안에 결과 줄을 그릴 자리가
//     없다. 그 줄을 hiddenResultKey 로 주고 화면이 절의 상태 칸에 둔다(포커스도 그리로 옮긴다).
//   - 실패 문구는 켜기 기준이다. 화면이 끄기를 시작했는데 기록이 켜진 채 실패하면(기록 쓰기 실패 등) 끄기 실패 줄을 쓴다
//     (lastAction, A-3 actionForResult 와 같은 맞추기).
//   - 실패는 role="alert", 나머지는 role="status" 로 알린다(resultAlert).
//
// React·저장소·네트워크를 쓰지 않는 순수 함수다. node --test 가 읽으므로 상대 경로로만 불러온다.

import { PUSH_RESULT } from '../../lib/notify/guardianPush.js';
import { PUSH_SUPPORT } from '../../lib/notify/pushSupport.js';
import { PUSH_ACTION, PUSH_ITEM_STATE, PUSH_USER_ACTION } from '../guardian/guardianPushView.js';

/** 아이폰 Safari 탭의 설치 안내 네 단계(정한 값 22) */
export const PATIENT_IOS_STEP_KEYS = Object.freeze([
  'guardian.pushIosStep1',
  'guardian.pushIosStep2',
  'guardian.pushIosStep3',
  'settings.patientPushIosStep4',
]);

/** 늘 보이는 동의 줄: 보관(두 언어), 법률 검토 전 안내(정한 값 23) */
export const PATIENT_CONSENT_KEYS = Object.freeze(['settings.patientPushStored', 'conditions.consentLegalReview']);

/** 늘 보이는 안전 줄(두 언어): 도착 비보장(정한 값 23) */
export const PATIENT_SAFETY_KEYS = Object.freeze(['settings.patientPushNoGuarantee']);

/** 두 언어로 그리는 줄(settings safety 블록의 문장, 테스트가 묶는다) */
export const PATIENT_PAIR_KEYS = new Set([
  'settings.patientPushOn',
  'settings.patientPushOffDone',
  'settings.patientPushOffPending',
  'settings.patientPushPaused',
  'settings.patientPushPermissionLost',
  'settings.patientPushNoGuarantee',
  'settings.patientPushStored',
  'settings.patientPushRenewNeeded',
  'settings.patientPushOffLocal',
]);

/** 버튼 이름 */
export const PATIENT_ACTION_LABEL = Object.freeze({
  [PUSH_ACTION.RENEW]: 'settings.patientPushRenew',
  [PUSH_ACTION.RELOAD]: 'settings.patientPushReload',
});

/** 실행기 결과의 환자 쪽 값(정한 값 21) → 결과 줄 문구 키. 빠지면 테스트가 깨진다 */
export const PATIENT_PUSH_RESULT_LINE = Object.freeze({
  [PUSH_RESULT.ON]: 'settings.patientPushOn',
  [PUSH_RESULT.DENIED]: 'settings.patientPushDenied',
  [PUSH_RESULT.UNSUPPORTED]: 'settings.patientPushUnsupported',
  [PUSH_RESULT.SW_NOT_READY]: 'settings.patientPushSwNotReady',
  [PUSH_RESULT.FAILED]: 'settings.patientPushFailed',
  [PUSH_RESULT.RATE_LIMITED]: 'settings.patientPushRateLimited',
  [PUSH_RESULT.NETWORK]: 'settings.patientPushNetwork',
  [PUSH_RESULT.OFF]: 'settings.patientPushServerOff',
  [PUSH_RESULT.GONE]: 'settings.patientPushGone',
  [PUSH_RESULT.UNAVAILABLE]: 'settings.patientPushUnavailable',
  // 절이 같은 안내 줄을 이미 보여 그리지 않는다(위 정한 것)
  [PUSH_RESULT.READ_ONLY]: 'settings.readOnlyNote',
  [PUSH_RESULT.OFF_DONE]: 'settings.patientPushOffDone',
  [PUSH_RESULT.OFF_PENDING]: 'settings.patientPushOffPending',
  [PUSH_RESULT.PERMISSION_LOST]: 'settings.patientPushPermissionLost',
  [PUSH_RESULT.OFF_LOCAL]: 'settings.patientPushOffLocal',
});

/** 화면이 끄기를 시작했는데 켜진 채 실패했을 때의 줄(A-3 보호자 항목과 같은 문구) */
const OFF_FAILED_KEY = 'guardian.pushOffFailed';
const OFF_PENDING_KEY = 'settings.patientPushOffPending';

/** 숨은 항목이 절의 상태 칸에 남기는 끄기 결과: 끄기 완료, 이 휴대폰에서만 끔 */
const HIDDEN_OFF_RESULTS = new Set([PUSH_RESULT.OFF_DONE, PUSH_RESULT.OFF_LOCAL]);

/** 켜기·다시 켜기의 실패와 막힘. 받는 중(ON)이 아닐 때만 맞다(서버 꺼짐과 GONE 은 resultFits 의 예외) */
const FAILURE_RESULTS = new Set([
  PUSH_RESULT.DENIED,
  PUSH_RESULT.UNSUPPORTED,
  PUSH_RESULT.SW_NOT_READY,
  PUSH_RESULT.FAILED,
  PUSH_RESULT.RATE_LIMITED,
  PUSH_RESULT.NETWORK,
  PUSH_RESULT.GONE,
  PUSH_RESULT.UNAVAILABLE,
  PUSH_RESULT.OFF,
]);

/** 서버 꺼짐(OFF)을 돌려받는 사용자 동작 */
const TURN_ON_ACTIONS = new Set([PUSH_USER_ACTION.ON, PUSH_USER_ACTION.RENEW]);

/** 실패나 경고라서 role="alert" 로 알리는 결과 */
const ALERT_RESULTS = new Set([...FAILURE_RESULTS, PUSH_RESULT.PERMISSION_LOST, PUSH_RESULT.OFF_LOCAL]);

const STATE_LINES = Object.freeze({
  IOS_NEEDS_INSTALL: Object.freeze(['guardian.pushIosTitle']),
  IOS_TOO_OLD: Object.freeze(['guardian.pushIosOld']),
  UNSUPPORTED: Object.freeze(['settings.patientPushUnsupported']),
  DENIED: Object.freeze(['settings.patientPushDenied']),
  SW_NOT_READY: Object.freeze(['settings.patientPushSwNotReady']),
  AVAILABLE: Object.freeze([]),
  WORKING: Object.freeze(['guardian.pushWorking']),
  ON: Object.freeze(['settings.patientPushOn']),
  PAUSED: Object.freeze(['settings.patientPushPaused']),
  RENEW_NEEDED: Object.freeze(['settings.patientPushRenewNeeded']),
});

const STATE_ACTION = Object.freeze({
  SW_NOT_READY: PUSH_ACTION.RELOAD,
  RENEW_NEEDED: PUSH_ACTION.RENEW,
});

/** 켜기 스위치가 있는 상태 */
const SWITCH_STATES = new Set(['AVAILABLE', 'WORKING', 'ON', 'PAUSED', 'RENEW_NEEDED']);
/** 켜진 기록이 있는 상태(스위치 켜짐, 누르면 끈다) */
const ON_STATES = new Set(['ON', 'PAUSED', 'RENEW_NEEDED']);

const HIDDEN_MODEL = Object.freeze({
  visible: false,
  itemState: PUSH_ITEM_STATE.HIDDEN,
  showSwitch: false,
  switchOn: false,
  canToggle: false,
  locked: false,
  action: null,
  iosStepKeys: Object.freeze([]),
  lineKeys: Object.freeze([]),
  consentKeys: Object.freeze([]),
  safetyKeys: Object.freeze([]),
  resultKey: null,
  resultAlert: false,
  hiddenResultKey: null,
});

/** 켜진 기록이 없을 때 켤 수 있는 자리의 상태 */
function offStateOf(state, offPending) {
  // 끄는 중에 일하는 것(끄기, 해지 다시 보내기)은 켜는 중이 아니다
  if (state.busy === true && !offPending) return PUSH_ITEM_STATE.WORKING;
  switch (state.support) {
    case PUSH_SUPPORT.READY:
      break;
    case PUSH_SUPPORT.DENIED:
      return PUSH_ITEM_STATE.DENIED;
    case PUSH_SUPPORT.IOS_NEEDS_INSTALL:
      return PUSH_ITEM_STATE.IOS_NEEDS_INSTALL;
    case PUSH_SUPPORT.IOS_TOO_OLD:
      return PUSH_ITEM_STATE.IOS_TOO_OLD;
    default:
      return PUSH_ITEM_STATE.UNSUPPORTED;
  }
  if (state.swReady === false) return PUSH_ITEM_STATE.SW_NOT_READY;
  return PUSH_ITEM_STATE.AVAILABLE;
}

/** 숨은 항목의 모델. 화면이 시작한 끄기가 끄기 완료나 이 휴대폰에서만 끔으로 끝났으면 절에 남길 줄을 함께 준다 */
function hiddenModel(lastResult, lastAction) {
  if (lastAction !== PUSH_USER_ACTION.OFF || !HIDDEN_OFF_RESULTS.has(lastResult)) return HIDDEN_MODEL;
  return { ...HIDDEN_MODEL, hiddenResultKey: PATIENT_PUSH_RESULT_LINE[lastResult] };
}

/**
 * 결과 줄이 지금 상태에 맞는가(A-3 검토 I1 과 같은 규칙, 위 정한 것)
 * @param {string | null | undefined} lastResult
 * @param {{ itemState: string, switchOn: boolean, offPending: boolean, lastAction: string | null }} view
 */
function resultFits(lastResult, { itemState, switchOn, offPending, lastAction }) {
  if (lastResult === PUSH_RESULT.ON) return itemState === PUSH_ITEM_STATE.ON;
  if (lastResult === PUSH_RESULT.OFF_DONE || lastResult === PUSH_RESULT.OFF_LOCAL) return !switchOn && !offPending;
  if (lastResult === PUSH_RESULT.PERMISSION_LOST) return !switchOn;
  if (lastResult === PUSH_RESULT.OFF_PENDING) return offPending;
  // 서버 꺼짐은 켜기·다시 켜기가 돌려받았을 때만(바탕 길은 남기지 않는다)
  if (lastResult === PUSH_RESULT.OFF) return TURN_ON_ACTIONS.has(lastAction) && itemState !== PUSH_ITEM_STATE.ON;
  // 켜진 기록을 그대로 둔 채 남은 GONE(다시 맞추기, 다시 켜기)은 받는 중에도 맞다
  if (lastResult === PUSH_RESULT.GONE && lastAction !== PUSH_USER_ACTION.ON) return true;
  if (FAILURE_RESULTS.has(lastResult)) return itemState !== PUSH_ITEM_STATE.ON;
  // READ_ONLY 는 절의 안내 줄이 같은 말을 한다. 모르는 값은 맞지 않는다
  return false;
}

/**
 * @param {object} args
 * @param {boolean} args.enabled  서버 알림 스위치(useServerPushConfig().enabled, 읽지 못하면 false)
 * @param {boolean} [args.checked]  서버가 답했는가(useServerPushConfig().checked)
 * @param {'ON'|'REPLACED'|'NONE'} args.watchState  useGuardianWatch().state
 * @param {object | null | undefined} args.state  실행기 상태(usePatientPush().state, IDLE_PATIENT_STATE 모양)
 * @param {boolean} args.readOnly  저장소 보기 전용(false 일 때만 쓰기 가능으로 본다)
 * @param {boolean} [args.mainOn]  기기 알림 스위치(prefs.notifications). false 면 켜진 기록을 켜진 것으로 그리지 않는다
 * @param {string | null} [args.lastAction]  지금 결과 줄을 만든 사용자 동작(actionForResult). 다시 맞추기의 결과면 null
 */
export function patientPushViewModel({ enabled, checked, watchState, state, readOnly, mainOn, lastAction = null } = {}) {
  if (!state || typeof state !== 'object') return HIDDEN_MODEL;
  const lastResult = state.lastResult;
  const on = state.on === true && mainOn !== false;
  const offPending = !on && state.offPending === true;
  const watchOn = watchState === 'ON';
  const serverOn = enabled === true;
  const paused = checked === true && !serverOn;
  if (!watchOn && !offPending) return hiddenModel(lastResult, lastAction);
  if (!on && !offPending && !serverOn) return hiddenModel(lastResult, lastAction);

  const canTurnOn = serverOn && watchOn;
  let itemState;
  if (on) itemState = paused ? PUSH_ITEM_STATE.PAUSED : state.renewNeeded === true ? PUSH_ITEM_STATE.RENEW_NEEDED : PUSH_ITEM_STATE.ON;
  else if (canTurnOn) itemState = offStateOf(state, offPending);
  // 끄는 중인데 지금은 켤 수 없다: 스위치는 꺼진 채 막힌다
  else itemState = PUSH_ITEM_STATE.AVAILABLE;

  const writable = readOnly === false;
  const busy = state.busy === true;
  const showSwitch = SWITCH_STATES.has(itemState);
  const switchOn = ON_STATES.has(itemState);
  const lineKeys = [...STATE_LINES[itemState]];
  if (offPending) lineKeys.push(OFF_PENDING_KEY);
  let action = STATE_ACTION[itemState] ?? null;
  // 보기 전용이면 다시 켜기를 할 수 없다(새로 고침은 된다)
  if (!writable && action === PUSH_ACTION.RENEW) action = null;

  let resultKey = null;
  let resultAlert = false;
  const offFailed = lastAction === PUSH_USER_ACTION.OFF && switchOn && (FAILURE_RESULTS.has(lastResult) || lastResult === PUSH_RESULT.READ_ONLY);
  if (offFailed) {
    resultKey = OFF_FAILED_KEY;
    resultAlert = true;
  } else if (resultFits(lastResult, { itemState, switchOn, offPending, lastAction })) {
    resultKey = PATIENT_PUSH_RESULT_LINE[lastResult] ?? null;
    resultAlert = ALERT_RESULTS.has(lastResult);
  }
  if (resultKey !== null && lineKeys.includes(resultKey)) {
    resultKey = null;
    resultAlert = false;
  }

  return {
    visible: true,
    itemState,
    showSwitch,
    switchOn,
    canToggle: showSwitch && writable && !busy && itemState !== PUSH_ITEM_STATE.WORKING && (switchOn || canTurnOn),
    locked: busy,
    action,
    iosStepKeys: itemState === PUSH_ITEM_STATE.IOS_NEEDS_INSTALL ? [...PATIENT_IOS_STEP_KEYS] : [],
    lineKeys,
    consentKeys: [...PATIENT_CONSENT_KEYS],
    safetyKeys: [...PATIENT_SAFETY_KEYS],
    resultKey,
    resultAlert,
    hiddenResultKey: null,
  };
}
