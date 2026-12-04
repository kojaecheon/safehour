// 설정 '서버 알림' 절의 '앱이 닫혀 있어도 마감 알림 받기' 항목 (docs/superpowers/plans/2026-11-18-server-push-patient-device.md Task 7,
// 정한 값 11·12·21·22·23)
//
// 화면(components/settings/PatientPushItem.js)이 쓰는 순수 규칙(components/settings/patientPushView.js)과 문구를 고정한다.
//   - 보이는 조건: 서버 알림 스위치가 켜져 있고 지켜보기가 ON, 또는 이 계정에 켜진(끄는 중 포함) 환자 기록이 있을 때.
//     스위치가 꺼졌다고 서버가 답했는데 켜진 기록이 있으면 PAUSED 줄과 끄기만 있다
//   - 아이폰 Safari 탭은 설치 안내 네 단계(A-3 단계 1~3 + 넷째 단계), 옛 iOS 는 A-3 업데이트 안내 줄. 둘 다 스위치가 없다
//   - 보기 전용이면 스위치를 막고, 절이 이미 보이는 안내 줄(settings.readOnlyNote·settings.offlineNote)을 다시 그리지 않는다
//   - 보관 줄, 법률 검토 전 줄, 도착 비보장 줄은 보이는 동안 늘 있다. 끄는 중이면 끄는 중 줄이 결과와 무관하게 있다
//   - 실행기 결과(PUSH_RESULT)의 환자 쪽 값마다 결과 줄 문구가 있고, 지금 상태와 맞지 않는 옛 결과는 보이지 않는다(A-3 검토 I1)
//   - 표시 규칙은 저장소·실행기를 읽지 않는다. 실행기 훅(usePatientPush)을 부르는 화면 파일은 PatientPushItem.js 하나다

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PUSH_ACTION, PUSH_ITEM_STATE, PUSH_USER_ACTION } from '../components/guardian/guardianPushView.js';
import {
  PATIENT_ACTION_LABEL,
  PATIENT_CONSENT_KEYS,
  PATIENT_IOS_STEP_KEYS,
  PATIENT_PAIR_KEYS,
  PATIENT_PUSH_RESULT_LINE,
  PATIENT_SAFETY_KEYS,
  patientPushViewModel,
} from '../components/settings/patientPushView.js';
import { IDLE_PATIENT_STATE, PUSH_RESULT } from '../lib/notify/guardianPush.js';
import { PUSH_SUPPORT } from '../lib/notify/pushSupport.js';
import { LANGS } from '../src/i18n/index.js';
import { UI_TEXT } from '../src/i18n/messages/index.js';
import { messages as settingsMessages, safety as settingsSafety } from '../src/i18n/messages/settings.js';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const CONFIG_ON = Object.freeze({ enabled: true, vapidPublicKey: 'BPub', guardianLoginRequired: true });

/** 실행기가 환자 쪽에서 남기는 결과(계획 정한 값 21) */
const PATIENT_RESULTS = Object.freeze([
  PUSH_RESULT.ON,
  PUSH_RESULT.DENIED,
  PUSH_RESULT.UNSUPPORTED,
  PUSH_RESULT.SW_NOT_READY,
  PUSH_RESULT.FAILED,
  PUSH_RESULT.RATE_LIMITED,
  PUSH_RESULT.NETWORK,
  PUSH_RESULT.OFF,
  PUSH_RESULT.GONE,
  PUSH_RESULT.UNAVAILABLE,
  PUSH_RESULT.READ_ONLY,
  PUSH_RESULT.OFF_DONE,
  PUSH_RESULT.OFF_PENDING,
  PUSH_RESULT.PERMISSION_LOST,
  // 해지가 400 이라 이 휴대폰에서만 껐다(전체 검토 보안 Low 1). 환자 쪽에서만 나온다
  PUSH_RESULT.OFF_LOCAL,
]);

const NEW_MESSAGE_KEYS = Object.freeze([
  'settings.patientPushTitle',
  'settings.patientPushIosStep4',
  'settings.patientPushRenew',
  'settings.patientPushReload',
  'settings.patientPushDenied',
  'settings.patientPushUnsupported',
  'settings.patientPushSwNotReady',
  'settings.patientPushFailed',
  'settings.patientPushRateLimited',
  'settings.patientPushNetwork',
  'settings.patientPushUnavailable',
  'settings.patientPushGone',
  'settings.patientPushServerOff',
]);
const NEW_SAFETY_KEYS = Object.freeze([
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

/** 실행기 상태(getPatientState 모양). 기본은 지원됨, 설정 켜짐, 워커 준비됨, 기록 없음 */
function stateOf(over = {}) {
  return { ...IDLE_PATIENT_STATE, support: PUSH_SUPPORT.READY, config: CONFIG_ON, swReady: true, ...over };
}

/** 기본은 서버 스위치 켜짐(서버가 답함), 지켜보기 ON, 쓰기 가능 */
function view(over = {}, opts = {}) {
  return patientPushViewModel({ enabled: true, checked: true, watchState: 'ON', state: stateOf(over), readOnly: false, ...opts });
}

describe('항목이 보이는 조건 (정한 값 11)', () => {
  test('스위치 꺼짐이고 기록이 없으면 보이지 않는다', () => {
    for (const checked of [true, false]) {
      const model = view({}, { enabled: false, checked });
      assert.equal(model.visible, false);
      assert.equal(model.itemState, PUSH_ITEM_STATE.HIDDEN);
      assert.equal(model.showSwitch, false);
      assert.deepEqual(model.lineKeys, []);
      assert.deepEqual(model.iosStepKeys, []);
      assert.deepEqual(model.consentKeys, []);
      assert.deepEqual(model.safetyKeys, []);
      assert.equal(model.resultKey, null);
      assert.equal(model.action, null);
    }
    // 실행기 상태가 없으면(깨진 입력) 보이지 않는다
    assert.equal(patientPushViewModel({ enabled: true, checked: true, watchState: 'ON', state: null, readOnly: false }).visible, false);
    assert.equal(patientPushViewModel().visible, false);
  });

  test('지켜보기가 ON 이 아니면(REPLACED, NONE) 보이지 않는다', () => {
    for (const watchState of ['REPLACED', 'NONE', undefined]) {
      assert.equal(view({}, { watchState }).visible, false, String(watchState));
      assert.equal(view({ support: PUSH_SUPPORT.IOS_NEEDS_INSTALL }, { watchState }).visible, false, String(watchState));
    }
    assert.equal(view({}).visible, true);
    assert.equal(view({}).itemState, PUSH_ITEM_STATE.AVAILABLE);
    assert.equal(view({}).showSwitch, true);
    assert.equal(view({}).switchOn, false);
    assert.equal(view({}).canToggle, true);
  });

  test('스위치 꺼짐이고 켜진 기록이 있으면 PAUSED 줄과 끄기만 있다', () => {
    for (const renewNeeded of [false, true]) {
      const model = view({ on: true, renewNeeded }, { enabled: false, checked: true });
      assert.equal(model.visible, true);
      assert.equal(model.itemState, PUSH_ITEM_STATE.PAUSED);
      assert.deepEqual(model.lineKeys, ['settings.patientPushPaused']);
      assert.equal(model.showSwitch, true);
      assert.equal(model.switchOn, true, '스위치는 켜진 채이고 누르면 끈다');
      assert.equal(model.canToggle, true);
      assert.equal(model.action, null, '다시 켜기 버튼이 없다');
    }
    // 서버가 답하지 못했으면(오프라인 등) 쉬고 있다고 말하지 않는다. 켜진 기록은 그대로 보이고 끌 수 있다
    const unknown = view({ on: true }, { enabled: false, checked: false });
    assert.equal(unknown.itemState, PUSH_ITEM_STATE.ON);
    assert.deepEqual(unknown.lineKeys, ['settings.patientPushOn']);
    assert.equal(unknown.canToggle, true);
  });

  test('켜진 기록이 있으면 ON 이고 켜짐 줄이다', () => {
    const model = view({ on: true });
    assert.equal(model.itemState, PUSH_ITEM_STATE.ON);
    assert.deepEqual(model.lineKeys, ['settings.patientPushOn']);
    assert.equal(model.switchOn, true);
    assert.equal(model.canToggle, true);
  });

  test('끄는 중이면 결과와 무관하게 끄는 중 줄이 있고 스위치는 꺼져 있다', () => {
    const pending = view({ offPending: true, lastResult: PUSH_RESULT.ON });
    assert.equal(pending.visible, true);
    assert.equal(pending.switchOn, false);
    assert.ok(pending.lineKeys.includes('settings.patientPushOffPending'));
    assert.equal(pending.resultKey, null, '지난 켜짐 결과는 보이지 않는다');
    // 끄는 중 결과는 줄과 같아 한 번만 보인다
    assert.equal(view({ offPending: true, lastResult: PUSH_RESULT.OFF_PENDING }).resultKey, null);
    // 서버 스위치가 꺼졌어도 끄는 중이면 보인다(그 전까지 알림이 올 수 있다). 켤 수 없어 스위치는 막힌다
    for (const checked of [true, false]) {
      const paused = view({ offPending: true }, { enabled: false, checked });
      assert.equal(paused.visible, true);
      assert.deepEqual(paused.lineKeys, ['settings.patientPushOffPending']);
      assert.equal(paused.switchOn, false);
      assert.equal(paused.canToggle, false);
    }
    // 끄는 중이 끝나 결과가 OFF_PENDING 으로 남아 있어도 끄는 중 줄은 남지 않는다
    const done = view({ lastResult: PUSH_RESULT.OFF_PENDING });
    assert.ok(!done.lineKeys.includes('settings.patientPushOffPending'));
    assert.equal(done.resultKey, null);
  });
});

describe('아이폰과 지원 판별 (정한 값 22)', () => {
  test('아이폰 Safari 탭이면 설치 안내 네 단계이고 스위치가 없다', () => {
    assert.deepEqual(PATIENT_IOS_STEP_KEYS, [
      'guardian.pushIosStep1',
      'guardian.pushIosStep2',
      'guardian.pushIosStep3',
      'settings.patientPushIosStep4',
    ]);
    const model = view({ support: PUSH_SUPPORT.IOS_NEEDS_INSTALL });
    assert.equal(model.visible, true);
    assert.equal(model.itemState, PUSH_ITEM_STATE.IOS_NEEDS_INSTALL);
    assert.deepEqual(model.iosStepKeys, PATIENT_IOS_STEP_KEYS);
    assert.deepEqual(model.lineKeys, ['guardian.pushIosTitle']);
    assert.equal(model.showSwitch, false);
    assert.equal(model.canToggle, false);
    assert.equal(model.action, null);
    // 스위치가 꺼져 있으면 안내도 없다
    assert.equal(view({ support: PUSH_SUPPORT.IOS_NEEDS_INSTALL }, { enabled: false }).visible, false);
  });

  test('옛 iOS 홈 화면 앱이면 업데이트 안내이고 스위치가 없다', () => {
    const model = view({ support: PUSH_SUPPORT.IOS_TOO_OLD });
    assert.equal(model.itemState, PUSH_ITEM_STATE.IOS_TOO_OLD);
    assert.deepEqual(model.lineKeys, ['guardian.pushIosOld']);
    assert.deepEqual(model.iosStepKeys, []);
    assert.equal(model.showSwitch, false);
    assert.equal(model.canToggle, false);
  });

  test('차단, 지원 안 됨은 스위치 없이 그 줄이다', () => {
    const denied = view({ support: PUSH_SUPPORT.DENIED });
    assert.equal(denied.itemState, PUSH_ITEM_STATE.DENIED);
    assert.deepEqual(denied.lineKeys, ['settings.patientPushDenied']);
    assert.equal(denied.showSwitch, false);
    const unsupported = view({ support: PUSH_SUPPORT.UNSUPPORTED });
    assert.equal(unsupported.itemState, PUSH_ITEM_STATE.UNSUPPORTED);
    assert.deepEqual(unsupported.lineKeys, ['settings.patientPushUnsupported']);
    assert.equal(unsupported.showSwitch, false);
    // 서버 렌더링 상태(IDLE_PATIENT_STATE)는 지원 안 됨이다
    const idle = patientPushViewModel({ enabled: true, checked: true, watchState: 'ON', state: IDLE_PATIENT_STATE, readOnly: false });
    assert.equal(idle.itemState, PUSH_ITEM_STATE.UNSUPPORTED);
  });
});

describe('보기 전용과 잠금 (정한 값 12)', () => {
  test('보기 전용이면 스위치를 막고 안내 줄 키를 더하지 않는다', () => {
    const NOTES = ['settings.readOnlyNote', 'settings.offlineNote'];
    for (const over of [{}, { on: true }, { on: true, renewNeeded: true }, { offPending: true }]) {
      const writable = view(over);
      const readOnly = view({ ...over, lastResult: PUSH_RESULT.READ_ONLY }, { readOnly: true });
      assert.equal(readOnly.canToggle, false, JSON.stringify(over));
      assert.deepEqual(readOnly.lineKeys, writable.lineKeys, JSON.stringify(over));
      for (const key of NOTES) assert.ok(!readOnly.lineKeys.includes(key), `${JSON.stringify(over)}: ${key}`);
      assert.equal(readOnly.resultKey, null, '보기 전용 결과 줄은 절의 안내 줄과 같아 다시 그리지 않는다');
      assert.notEqual(readOnly.action, PUSH_ACTION.RENEW, '다시 켜기는 숨긴다');
    }
    // 쓰기 가능해진 뒤에 남은 보기 전용 결과도 보이지 않는다(지난 결과다)
    assert.equal(view({ lastResult: PUSH_RESULT.READ_ONLY }).resultKey, null);
    // readOnly 를 모르면 쓰기 불가로 본다
    assert.equal(view({}, { readOnly: undefined }).canToggle, false);
  });

  test('일하는 중이면 스위치와 버튼을 잠그고(포커스를 지키는 잠금) 상태 줄은 그대로다', () => {
    const on = view({ on: true, busy: true });
    assert.equal(on.itemState, PUSH_ITEM_STATE.ON);
    assert.deepEqual(on.lineKeys, ['settings.patientPushOn']);
    assert.equal(on.locked, true);
    assert.equal(on.canToggle, false);
    const renew = view({ on: true, renewNeeded: true, busy: true });
    assert.equal(renew.action, PUSH_ACTION.RENEW);
    assert.equal(renew.locked, true);
    // 켜는 중(기록 없음)은 WORKING
    const working = view({ busy: true });
    assert.equal(working.itemState, PUSH_ITEM_STATE.WORKING);
    assert.deepEqual(working.lineKeys, ['guardian.pushWorking']);
    assert.equal(working.showSwitch, true);
    assert.equal(working.switchOn, false);
    assert.equal(working.locked, true);
    // 끄는 중에 일하는 것은 켜는 중이라고 말하지 않는다
    const offing = view({ offPending: true, busy: true });
    assert.notEqual(offing.itemState, PUSH_ITEM_STATE.WORKING);
    assert.ok(!offing.lineKeys.includes('guardian.pushWorking'));
    assert.ok(offing.lineKeys.includes('settings.patientPushOffPending'));
    assert.equal(offing.locked, true);
    // 일하지 않으면 잠금이 없다
    assert.equal(view({ on: true }).locked, false);
  });
});

describe('늘 있는 줄 (정한 값 23)', () => {
  test('도착 비보장 줄, 보관 줄, 법률 검토 전 줄은 보이는 동안 늘 있다', () => {
    assert.deepEqual(PATIENT_CONSENT_KEYS, ['settings.patientPushStored', 'conditions.consentLegalReview']);
    assert.deepEqual(PATIENT_SAFETY_KEYS, ['settings.patientPushNoGuarantee']);
    const cases = [
      [{}, {}],
      [{ busy: true }, {}],
      [{ support: PUSH_SUPPORT.DENIED }, {}],
      [{ support: PUSH_SUPPORT.IOS_NEEDS_INSTALL }, {}],
      [{ support: PUSH_SUPPORT.IOS_TOO_OLD }, {}],
      [{ support: PUSH_SUPPORT.UNSUPPORTED }, {}],
      [{ swReady: false }, {}],
      [{ on: true }, {}],
      [{ on: true }, { enabled: false }],
      [{ on: true, renewNeeded: true }, {}],
      [{ offPending: true }, {}],
      [{ offPending: true }, { enabled: false }],
      [{ on: true }, { readOnly: true }],
      [{ lastResult: PUSH_RESULT.NETWORK }, {}],
    ];
    for (const [over, opts] of cases) {
      const model = view(over, opts);
      const label = JSON.stringify([over, opts]);
      assert.equal(model.visible, true, label);
      assert.deepEqual(model.consentKeys, [...PATIENT_CONSENT_KEYS], label);
      assert.deepEqual(model.safetyKeys, [...PATIENT_SAFETY_KEYS], label);
    }
  });
});

describe('버튼 (정한 값 18)', () => {
  test('renewNeeded 면 다시 켜기 버튼, SW_NOT_READY 면 새로 고침 버튼', () => {
    const renew = view({ on: true, renewNeeded: true });
    assert.equal(renew.itemState, PUSH_ITEM_STATE.RENEW_NEEDED);
    assert.equal(renew.action, PUSH_ACTION.RENEW);
    assert.deepEqual(renew.lineKeys, ['settings.patientPushRenewNeeded']);
    assert.equal(renew.switchOn, true);
    const reload = view({ swReady: false });
    assert.equal(reload.itemState, PUSH_ITEM_STATE.SW_NOT_READY);
    assert.equal(reload.action, PUSH_ACTION.RELOAD);
    assert.deepEqual(reload.lineKeys, ['settings.patientPushSwNotReady']);
    assert.equal(reload.showSwitch, false);
    // 버튼 이름
    assert.deepEqual(PATIENT_ACTION_LABEL, { [PUSH_ACTION.RENEW]: 'settings.patientPushRenew', [PUSH_ACTION.RELOAD]: 'settings.patientPushReload' });
    // 그 밖에는 버튼이 없다. 서비스 워커 준비 확인 전(null)은 켤 수 있다
    for (const over of [{}, { on: true }, { swReady: null }, { support: PUSH_SUPPORT.DENIED }]) assert.equal(view(over).action, null, JSON.stringify(over));
    assert.equal(view({ swReady: null }).itemState, PUSH_ITEM_STATE.AVAILABLE);
  });
});

describe('결과 줄 (정한 값 21, A-3 검토 I1 과 같은 규칙)', () => {
  test('PUSH_RESULT 의 환자 쪽 값마다 결과 줄 문구가 하나씩 있고 네 언어에 모두 있다', () => {
    assert.deepEqual(Object.keys(PATIENT_PUSH_RESULT_LINE).sort(), [...PATIENT_RESULTS].sort());
    for (const result of PATIENT_RESULTS) {
      const key = PATIENT_PUSH_RESULT_LINE[result];
      assert.equal(typeof key, 'string', result);
      for (const lang of LANGS) {
        assert.equal(typeof UI_TEXT[key]?.[lang], 'string', `${result} → ${key}.${lang}`);
        assert.ok(UI_TEXT[key][lang].trim().length > 0, `${result} → ${key}.${lang}`);
      }
    }
    assert.equal(PATIENT_PUSH_RESULT_LINE[PUSH_RESULT.READ_ONLY], 'settings.readOnlyNote');
    // 서버 꺼짐 결과는 켜기·다시 켜기의 실패 줄이다(쉼 상태 줄은 절의 멈춤 줄 뒤에 붙는 짧은 줄이라 혼자 읽히지 않는다, Task 7 검토)
    assert.equal(PATIENT_PUSH_RESULT_LINE[PUSH_RESULT.OFF], 'settings.patientPushServerOff');
  });

  test('실패는 alert, 켜짐·끄기·쉼은 status 로 보인다', () => {
    const shown = (over, opts) => {
      const model = view(over, opts);
      return model.resultKey === null ? null : { key: model.resultKey, alert: model.resultAlert };
    };
    for (const result of [
      PUSH_RESULT.DENIED,
      PUSH_RESULT.UNSUPPORTED,
      PUSH_RESULT.FAILED,
      PUSH_RESULT.RATE_LIMITED,
      PUSH_RESULT.NETWORK,
      PUSH_RESULT.GONE,
      PUSH_RESULT.UNAVAILABLE,
      PUSH_RESULT.SW_NOT_READY,
    ]) {
      assert.deepEqual(shown({ lastResult: result }), { key: PATIENT_PUSH_RESULT_LINE[result], alert: true }, result);
    }
    assert.deepEqual(shown({ lastResult: PUSH_RESULT.PERMISSION_LOST }), { key: 'settings.patientPushPermissionLost', alert: true });
    assert.deepEqual(shown({ lastResult: PUSH_RESULT.OFF_DONE }), { key: 'settings.patientPushOffDone', alert: false });
    // 서버 꺼짐 결과는 켜기·다시 켜기가 돌려받았을 때만 보인다(바탕 길은 남기지 않는다)
    assert.equal(shown({ lastResult: PUSH_RESULT.OFF }), null);
    assert.equal(shown({ on: true, lastResult: PUSH_RESULT.OFF }, { enabled: false }), null);
    // 켜짐 결과는 켜짐 줄과 같아 한 번만 보인다
    assert.equal(shown({ on: true, lastResult: PUSH_RESULT.ON }), null);
  });

  test('지금 상태와 맞지 않는 옛 결과는 보이지 않는다', () => {
    // 켜진 동안의 실패·끄기 결과(다른 탭이 켬, 다시 맞추기 뒤). GONE 은 다시 맞추기가 켜진 채 남기므로 여기에 없다(Task 7 검토)
    for (const result of [PUSH_RESULT.NETWORK, PUSH_RESULT.FAILED, PUSH_RESULT.OFF_DONE, PUSH_RESULT.PERMISSION_LOST]) {
      assert.equal(view({ on: true, lastResult: result }).resultKey, null, result);
    }
    // 꺼진 뒤의 켜짐 결과
    assert.equal(view({ lastResult: PUSH_RESULT.ON }).resultKey, null);
    // 끄는 중으로 바뀐 뒤의 끄기 완료 결과
    assert.equal(view({ offPending: true, lastResult: PUSH_RESULT.OFF_DONE }).resultKey, null);
    // 다시 켜기 실패는 다시 켜기 상태 옆에 보인다
    assert.equal(view({ on: true, renewNeeded: true, lastResult: PUSH_RESULT.NETWORK }).resultKey, 'settings.patientPushNetwork');
    // 상태 줄과 같은 결과는 한 번만
    assert.equal(view({ support: PUSH_SUPPORT.DENIED, lastResult: PUSH_RESULT.DENIED }).resultKey, null);
    assert.equal(view({ swReady: false, lastResult: PUSH_RESULT.SW_NOT_READY }).resultKey, null);
    // 모르는 값은 줄이 없다
    for (const result of [PUSH_RESULT.MUTE_ON, PUSH_RESULT.OFF_UNSENT, PUSH_RESULT.LOGIN_REQUIRED, 'NOPE', null]) {
      assert.equal(view({ lastResult: result }).resultKey, null, String(result));
    }
  });

  test('끄기가 실패해 켜진 채면 그 동작의 실패 줄이다(화면이 기록한 동작일 때만)', () => {
    const failed = view({ on: true, lastResult: PUSH_RESULT.FAILED }, { lastAction: PUSH_USER_ACTION.OFF });
    assert.equal(failed.resultKey, 'guardian.pushOffFailed');
    assert.equal(failed.resultAlert, true);
    // 동작 기록이 없으면(다시 맞추기의 결과) 켜진 동안 실패 줄은 없다
    assert.equal(view({ on: true, lastResult: PUSH_RESULT.FAILED }).resultKey, null);
    // 켜기 실패는 켜기 기준 문구 그대로다
    assert.equal(view({ lastResult: PUSH_RESULT.NETWORK }, { lastAction: PUSH_USER_ACTION.ON }).resultKey, 'settings.patientPushNetwork');
    // 끄기 결과(성공)는 동작별 문구를 쓰지 않는다
    assert.equal(view({ lastResult: PUSH_RESULT.OFF_DONE }, { lastAction: PUSH_USER_ACTION.OFF }).resultKey, 'settings.patientPushOffDone');
  });
});

describe('Task 7 검토 반영', () => {
  test('화면을 연 뒤 서버 스위치가 꺼져 켜기·다시 켜기가 서버 꺼짐으로 끝나면 결과 줄이 보인다', () => {
    const SERVER_OFF = 'settings.patientPushServerOff';
    // 켜기: 기록이 없어 켤 수 있는 자리로 돌아가고 실패 줄(alert)이 있다
    const on = view({ lastResult: PUSH_RESULT.OFF }, { lastAction: PUSH_USER_ACTION.ON });
    assert.equal(on.itemState, PUSH_ITEM_STATE.AVAILABLE);
    assert.equal(on.resultKey, SERVER_OFF);
    assert.equal(on.resultAlert, true);
    // 다시 켜기: 다시 켜기 상태 옆에 보인다
    const renew = view({ on: true, renewNeeded: true, lastResult: PUSH_RESULT.OFF }, { lastAction: PUSH_USER_ACTION.RENEW });
    assert.equal(renew.resultKey, SERVER_OFF);
    assert.equal(renew.resultAlert, true);
    // 받는 중(ON)에는 A-3 실패 묶음과 같이 보이지 않는다
    assert.equal(view({ on: true, lastResult: PUSH_RESULT.OFF }, { lastAction: PUSH_USER_ACTION.RENEW }).resultKey, null);
    // 동작 기록이 없거나 끄기면 보이지 않는다(바탕 길은 OFF 를 남기지 않는다)
    assert.equal(view({ lastResult: PUSH_RESULT.OFF }).resultKey, null);
    assert.equal(view({ lastResult: PUSH_RESULT.OFF }, { lastAction: PUSH_USER_ACTION.OFF }).resultKey, null);
  });

  test('쉼(PAUSED)에서 끄기가 끝나 항목이 숨으면 절의 상태 줄에 남길 끄기 완료 줄을 준다', () => {
    const hidden = view({ lastResult: PUSH_RESULT.OFF_DONE }, { enabled: false, checked: true, lastAction: PUSH_USER_ACTION.OFF });
    assert.equal(hidden.visible, false);
    assert.equal(hidden.itemState, PUSH_ITEM_STATE.HIDDEN);
    assert.equal(hidden.hiddenResultKey, 'settings.patientPushOffDone');
    assert.ok(PATIENT_PAIR_KEYS.has(hidden.hiddenResultKey), '두 언어로 그린다');
    // 항목 안의 결과 줄은 없다(숨은 항목은 그리지 않는다)
    assert.equal(hidden.resultKey, null);
    // 화면이 시작한 끄기가 아니거나(다시 맞추기) 끄기 완료가 아니면 남기지 않는다
    assert.equal(view({ lastResult: PUSH_RESULT.OFF_DONE }, { enabled: false, checked: true }).hiddenResultKey, null);
    assert.equal(
      view({ lastResult: PUSH_RESULT.OFF_PENDING }, { enabled: false, checked: true, lastAction: PUSH_USER_ACTION.OFF }).hiddenResultKey,
      null,
    );
    assert.equal(view({}, { enabled: false, checked: true }).hiddenResultKey, null);
    // 보이는 항목은 결과 줄을 스스로 보인다
    const shown = view({ lastResult: PUSH_RESULT.OFF_DONE }, { lastAction: PUSH_USER_ACTION.OFF });
    assert.equal(shown.visible, true);
    assert.equal(shown.hiddenResultKey, null);
    assert.equal(shown.resultKey, 'settings.patientPushOffDone');
  });

  test('해지가 400 이라 이 휴대폰에서만 끈 결과(OFF_LOCAL)는 서버에서 지웠다고 말하지 않고, 꺼진 자리와 숨은 항목에서 보인다(전체 검토 보안 Low 1)', () => {
    const LOCAL = 'settings.patientPushOffLocal';
    assert.equal(PATIENT_PUSH_RESULT_LINE[PUSH_RESULT.OFF_LOCAL], LOCAL);
    assert.ok(PATIENT_PAIR_KEYS.has(LOCAL), '두 언어로 그린다');
    // 남은 서버 구독의 알림이 올 수 있어 alert 로 알린다
    const shown = view({ lastResult: PUSH_RESULT.OFF_LOCAL }, { lastAction: PUSH_USER_ACTION.OFF });
    assert.deepEqual([shown.resultKey, shown.resultAlert, shown.switchOn], [LOCAL, true, false]);
    // 다시 맞추기(동작 기록 없음)가 남긴 것도 보인다
    assert.equal(view({ lastResult: PUSH_RESULT.OFF_LOCAL }).resultKey, LOCAL);
    // 켜진 뒤나 끄는 중으로 바뀐 뒤에는 지난 결과다
    assert.equal(view({ on: true, lastResult: PUSH_RESULT.OFF_LOCAL }).resultKey, null);
    assert.equal(view({ offPending: true, lastResult: PUSH_RESULT.OFF_LOCAL }).resultKey, null);
    // 쉼에서 끈 뒤 항목이 숨으면 절의 상태 칸에 남긴다
    const hidden = view({ lastResult: PUSH_RESULT.OFF_LOCAL }, { enabled: false, checked: true, lastAction: PUSH_USER_ACTION.OFF });
    assert.equal(hidden.visible, false);
    assert.equal(hidden.hiddenResultKey, LOCAL);
    assert.equal(view({ lastResult: PUSH_RESULT.OFF_LOCAL }, { enabled: false, checked: true }).hiddenResultKey, null);
    // 문구: 이 휴대폰에서 껐고 서버에서는 지우지 못했으며, 알림이 계속 오면 서버 알림을 끄라고 한다
    const line = settingsSafety[LOCAL];
    assert.equal(line.ko, '이 휴대폰에서 껐어요. 서버에서는 지우지 못했어요. 마감 알림이 계속 오면 서버 알림을 꺼 주세요.');
    assert.doesNotMatch(line.ko, /지웠어요/);
    assert.doesNotMatch(line.en, /\bwe deleted\b/i);
  });

  test('다시 맞추기가 남긴 GONE 은 받는 중(ON)에도 보인다. 켜기가 남긴 GONE 은 받는 중에는 지난 결과다', () => {
    const reconciled = view({ on: true, lastResult: PUSH_RESULT.GONE });
    assert.equal(reconciled.itemState, PUSH_ITEM_STATE.ON);
    assert.equal(reconciled.resultKey, 'settings.patientPushGone');
    assert.equal(reconciled.resultAlert, true);
    // 다시 켜기가 돌려받은 GONE 도 받는 중에 보인다(기록은 켜진 채 남는다)
    assert.equal(view({ on: true, lastResult: PUSH_RESULT.GONE }, { lastAction: PUSH_USER_ACTION.RENEW }).resultKey, 'settings.patientPushGone');
    // 켜기의 GONE 은 기록을 쓰지 않는다. 그 뒤 받는 중이면 다른 곳에서 켠 것이라 지난 결과다
    assert.equal(view({ on: true, lastResult: PUSH_RESULT.GONE }, { lastAction: PUSH_USER_ACTION.ON }).resultKey, null);
    // 받는 중이 아니면 예전 그대로 보인다
    assert.equal(view({ lastResult: PUSH_RESULT.GONE }, { lastAction: PUSH_USER_ACTION.ON }).resultKey, 'settings.patientPushGone');
  });

  test('기기 알림 스위치가 꺼져 있으면 켜진 기록이 있어도 켜진 것으로 그리지 않는다(A-3 mainOn)', () => {
    for (const over of [{ on: true }, { on: true, renewNeeded: true }]) {
      const model = view(over, { mainOn: false });
      const label = JSON.stringify(over);
      assert.equal(model.visible, true, label);
      assert.equal(model.itemState, PUSH_ITEM_STATE.AVAILABLE, label);
      assert.equal(model.switchOn, false, label);
      assert.ok(!model.lineKeys.includes('settings.patientPushOn'), label);
      assert.equal(model.action, null, `${label}: 다시 켜기 버튼이 없다`);
      assert.equal(model.canToggle, true, `${label}: 켜기를 누르면 기기 알림도 켠다(정한 값 12)`);
    }
    // 서버 스위치가 꺼졌으면 쉼으로도 그리지 않고 숨는다
    assert.equal(view({ on: true }, { enabled: false, checked: true, mainOn: false }).visible, false);
    // 끄는 중은 기기 알림 스위치와 무관하게 보인다(그 전까지 알림이 올 수 있다)
    assert.ok(view({ offPending: true }, { mainOn: false }).lineKeys.includes('settings.patientPushOffPending'));
    // 켜져 있거나 모르면(입력 없음) 예전 그대로다
    assert.equal(view({ on: true }, { mainOn: true }).itemState, PUSH_ITEM_STATE.ON);
    assert.equal(view({ on: true }).itemState, PUSH_ITEM_STATE.ON);
  });

  test('다시 켜기 필요 줄은 settings safety 블록의 문장이고 두 언어로 그린다', () => {
    const model = view({ on: true, renewNeeded: true });
    assert.deepEqual(model.lineKeys, ['settings.patientPushRenewNeeded']);
    assert.ok(PATIENT_PAIR_KEYS.has('settings.patientPushRenewNeeded'));
    assert.ok(settingsSafety['settings.patientPushRenewNeeded']);
    assert.equal(settingsMessages['settings.patientPushRenewNeeded'], undefined);
  });

  test('쉼 줄은 절의 멈춤 줄 뒤에서 이 휴대폰에 미치는 영향만 말하고, GONE 줄은 켜기와 무관하게 읽힌다', () => {
    const paused = settingsSafety['settings.patientPushPaused'];
    assert.equal(paused.ko, '그동안 앱이 닫혀 있으면 이 휴대폰에 마감 알림이 오지 않아요. 앱이 열려 있을 때 알림은 그대로 받아요.');
    // 절의 줄을 되풀이하지 않는다
    assert.doesNotMatch(paused.ko, /서버 알림/);
    assert.doesNotMatch(paused.en, /server alerts are paused/i);
    // 절 줄(settings.serverPushPaused)과 같은 말로 잇는다
    assert.match(settingsSafety['settings.serverPushPaused'].ko, /멈춰/);
    assert.match(paused.en, /^While they are paused,/);
    assert.match(paused.ja, /^その間、/);
    assert.match(paused.zh, /^在此期间，/);
    const gone = settingsMessages['settings.patientPushGone'];
    assert.doesNotMatch(gone.ko, /켜지 못/);
    assert.doesNotMatch(gone.en, /turn on/i);
    assert.doesNotMatch(gone.ja, /オンに/);
    assert.doesNotMatch(gone.zh, /开启/);
  });
});

describe('문구 (Global Constraints, 정한 값 22·23)', () => {
  test('safety 문장은 safety 블록, 버튼·안내·결과 줄은 messages 블록이고 네 언어가 있다', () => {
    for (const key of NEW_MESSAGE_KEYS) {
      assert.ok(settingsMessages[key], `${key} 는 messages 에 있다`);
      assert.equal(settingsSafety[key], undefined, `${key} 는 safety 가 아니다`);
    }
    for (const key of NEW_SAFETY_KEYS) {
      assert.ok(settingsSafety[key], `${key} 는 safety 에 있다`);
      assert.equal(settingsMessages[key], undefined, `${key} 는 messages 가 아니다`);
    }
    for (const key of [...NEW_MESSAGE_KEYS, ...NEW_SAFETY_KEYS]) {
      const entry = settingsMessages[key] ?? settingsSafety[key];
      for (const lang of LANGS) {
        assert.equal(typeof entry[lang], 'string', `${key}.${lang}`);
        assert.ok(entry[lang].trim().length > 0, `${key}.${lang}`);
      }
    }
    // 두 언어로 그리는 줄은 settings safety 블록의 새 문장들이다
    assert.deepEqual([...PATIENT_PAIR_KEYS].sort(), [...NEW_SAFETY_KEYS].sort());
  });

  test('새 문구에 안전합니다, safe, 환자, 병원이 없다', () => {
    for (const key of [...NEW_MESSAGE_KEYS, ...NEW_SAFETY_KEYS]) {
      const entry = settingsMessages[key] ?? settingsSafety[key];
      assert.doesNotMatch(entry.ko, /안전|환자|병원/, `${key}.ko`);
      assert.doesNotMatch(entry.en, /\bsafe\b|\bunsafe\b|patient|hospital|clinic/i, `${key}.en`);
      assert.doesNotMatch(entry.ja, /安全|患者|病院/, `${key}.ja`);
      assert.doesNotMatch(entry.zh, /安全|患者|医院/, `${key}.zh`);
      for (const lang of LANGS) assert.doesNotMatch(entry[lang], /[\u2013\u2014]/, `${key}.${lang} 에 엠대시·엔대시가 없다`);
    }
  });

  test('계획 정한 값 22·23 의 한국어 문장 그대로다', () => {
    assert.equal(settingsMessages['settings.patientPushTitle'].ko, '앱이 닫혀 있어도 마감 알림 받기');
    assert.equal(
      settingsMessages['settings.patientPushIosStep4'].ko,
      '홈 화면 앱은 Safari와 저장 공간이 따로라, 체류와 서버 알림을 홈 화면 앱에서 다시 설정한 뒤 이 항목을 켜세요.',
    );
    assert.equal(
      settingsSafety['settings.patientPushStored'].ko,
      '이 휴대폰의 알림 주소를 SafeHour 서버에 보관합니다. 이 알림이나 서버 알림을 끄면, 또는 출국 7일 뒤 지워집니다.',
    );
    assert.equal(settingsSafety['settings.patientPushNoGuarantee'].ko, '알림은 늦거나 오지 않을 수 있어요. 복귀 마감 시각은 직접 챙겨 주세요.');
  });
});

describe('화면 부품 (원문 구조로 고정, JSX 렌더러가 없다)', () => {
  const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const item = () => readFileSync(join(ROOT, 'components/settings/PatientPushItem.js'), 'utf8');

  /** from 뒤 첫 여는 중괄호부터 짝이 맞는 닫는 중괄호까지의 본문 */
  const bodyAt = (source, from) => {
    const open = source.indexOf('{', from);
    assert.ok(from >= 0 && open > from, '본문이 있다');
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) return source.slice(open + 1, i).trim();
      }
    }
    throw new Error('닫는 중괄호가 없다');
  };
  const bodyOf = (source, marker) => {
    const at = source.indexOf(marker);
    assert.ok(at >= 0, `${marker} 가 있다`);
    return bodyAt(source, at);
  };
  /** 누름 처리기 안에서 권한 요청·구독을 사용자 동작 밖으로 미루는 것 */
  const DEFER = /\bthen\b|\bawait\b|\bsetTimeout\b|\bqueueMicrotask\b|\bPromise\b|\brequestAnimationFrame\b/;

  test('스위치는 role="switch" 이고 이름은 항목 제목이며, 켜기·다시 켜기는 누름 안에서 곧바로 부른다', () => {
    const source = strip(item());
    assert.match(source, /type="checkbox"\s+role="switch"/);
    assert.match(source, /t\('settings\.patientPushTitle'\)/);
    assert.match(source, /switchControlProps\(\{ disabled: !model\.canToggle, locked: model\.locked \}\)/);
    // start 는 동작을 먼저 부르고(권한 요청이 사용자 동작 안에서 시작된다) 그다음 기록한다. 첫 문장이 run() 이다
    const start = bodyOf(source, 'function start(kind, run)');
    assert.match(start, /^const pending = run\(\);/, 'run() 이 본문 첫 동작이다');
    assert.ok(start.indexOf('run()') < start.indexOf('setStarted('), 'run() 이 setStarted 보다 먼저다');
    assert.doesNotMatch(start.slice(0, start.indexOf('run()')), DEFER);
    // 누름 처리기는 미루지 않고 첫 동작으로 start 를 부른다
    const onToggle = bodyOf(source, 'function onToggle(on)');
    assert.doesNotMatch(onToggle, DEFER);
    assert.match(onToggle, /^if \(on\) start\(PUSH_USER_ACTION\.ON, turnOn\);\s*else start\(PUSH_USER_ACTION\.OFF, turnOff\);$/);
    const onAction = bodyOf(source, 'function onAction()');
    assert.doesNotMatch(onAction, DEFER);
    assert.match(
      onAction,
      /^if \(model\.action === PUSH_ACTION\.RELOAD\) window\.location\.reload\(\);\s*else if \(model\.action === PUSH_ACTION\.RENEW\) start\(PUSH_USER_ACTION\.RENEW, renew\);$/,
    );
    // 스위치의 바뀜은 곧바로 onToggle 을 부르고, 버튼은 onAction 을 부른다
    assert.match(source, /onChange=\{\(event\) => \{\s*if \(control\.ignore\) return;\s*onToggle\(event\.target\.checked\);\s*\}\}/);
    assert.match(source, /<Button variant="secondary" loading=\{model\.locked\} onClick=\{onAction\}>/);
    // 동작은 start 로만 부른다. 효과(useEffect) 안에서 부르지 않는다
    assert.doesNotMatch(source, /void (turnOn|turnOff|renew)\(/);
    const effects = [...source.matchAll(/useEffect\(/g)];
    assert.ok(effects.length > 0);
    for (const match of effects) assert.doesNotMatch(bodyAt(source, match.index), /\b(turnOn|turnOff|renew|start)\b/);
  });

  test('막힘과 잠금, 결과 칸, 모델 입력이 원문에 있다', () => {
    const source = strip(item());
    // 절의 시트가 열려 있거나 절이 일하는 중이면 항목 전체를 막는다
    assert.match(source, /<section\s+className="settings-patient-push"[\s\S]*?inert=\{inert\}[\s\S]*?>/);
    // 잠금은 disabled 대신 aria-disabled 와 누름 막기(포커스를 지킨다)
    assert.match(source, /disabled=\{control\.disabled\}\s+aria-disabled=\{control\.ariaDisabled\}/);
    assert.match(source, /onClick=\{\(event\) => \{\s*if \(control\.blockClick\) event\.preventDefault\(\);\s*\}\}/);
    // 결과 줄은 실패면 alert 칸, 그 밖은 status 칸에만 들어간다
    assert.match(source, /role="status">\s*\{model\.resultKey && !model\.resultAlert && <Line k=\{model\.resultKey\} \/>\}/);
    assert.match(source, /role="alert">\s*\{model\.resultKey && model\.resultAlert && \(/);
    // 모델에 보기 전용, 기기 알림 스위치, 화면이 시작한 동작을 넘긴다
    const call = bodyOf(source, 'patientPushViewModel(');
    assert.match(call, /readOnly: status\?\.readOnly !== false,/);
    assert.match(call, /mainOn: prefs\?\.notifications === true,/);
    assert.match(call, /lastAction: actionForResult\(record, state\.lastResult\),/);
    assert.match(source, /const prefs = usePrefs\(\);/);
  });

  test('숨는 항목은 끄기 완료 줄을 절에 넘기고, 절은 그 줄을 상태 칸에 두며 포커스를 잃었으면 상태 칸으로 옮긴다', () => {
    const source = strip(item());
    assert.match(source, /onHidden\?\.\(model\.hiddenResultKey, /);
    const section = strip(readFileSync(join(ROOT, 'components/settings/ServerPushSection.js'), 'utf8'));
    const at = section.indexOf('<PatientPushItem');
    const tag = section.slice(at, section.indexOf('/>', at));
    assert.match(tag, /onHidden=\{itemHidden\}/);
    const handler = bodyOf(section, 'function itemHidden(');
    assert.match(handler, /setOutcome\(\{ key, pair: true \}\);/);
    assert.match(handler, /if \(lostFocus\) statusRef\.current\?\.focus\(\);/);
    // 상태 칸은 늘 있고(role="status") 포커스를 받을 수 있다
    assert.match(section, /<div role="status" className="settings-status" ref=\{statusRef\} tabIndex=\{-1\}>/);
  });

  test('상태 줄은 role="status", 결과 칸은 status 와 alert 둘이 늘 있다', () => {
    const source = strip(item());
    const body = source.slice(source.indexOf('if (!model.visible) return null;'));
    const jsx = body.slice(body.indexOf('\n  return ('));
    const depthAt = (tag) => {
      const at = jsx.indexOf(tag);
      assert.ok(at > 0, `${tag} 가 있다`);
      const before = jsx.slice(0, at);
      return (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length;
    };
    assert.equal(depthAt('className="settings-patient-push-lines" role="status"'), 0);
    assert.equal(depthAt('<div className="settings-patient-push-result" role="status">'), 0);
    assert.equal(depthAt('<div className="settings-patient-push-result is-alert" role="alert">'), 0);
    assert.equal(depthAt('<div className="settings-patient-push-consent">'), 0);
    assert.equal(depthAt('<div className="ui-callout has-icon settings-patient-push-safety" role="note">'), 0);
  });

  test('절은 상태 줄 아래에 항목을 두고 확인 시트가 열리거나 끄기·서버 지우기가 도는 동안 항목을 막는다. 동의 화면에는 두지 않는다', () => {
    const section = strip(readFileSync(join(ROOT, 'components/settings/ServerPushSection.js'), 'utf8'));
    const at = section.indexOf('<PatientPushItem');
    assert.ok(at > 0, '항목이 있다');
    assert.ok(at > section.indexOf('view.statePair ?'), '상태 줄 아래다');
    assert.ok(at < section.indexOf('<div className="settings-push-actions">'), '끄기 버튼 위다');
    const tag = section.slice(at, section.indexOf('/>', at));
    assert.match(tag, /inert=\{openSheet !== null \|\| busy !== null\}/);
    assert.match(tag, /enabled=\{config\.enabled\}/);
    assert.match(tag, /checked=\{config\.checked\}/);
    assert.match(tag, /watchState=\{watch\.state\}/);
    const create = readFileSync(join(ROOT, 'components/guardian/GuardianCreate.js'), 'utf8');
    assert.doesNotMatch(create, /PatientPushItem|usePatientPush/);
  });

  test('표시 규칙은 저장소·실행기를 불러오지 않고, usePatientPush 를 부르는 화면 파일은 PatientPushItem.js 하나다', () => {
    const rule = strip(readFileSync(join(ROOT, 'components/settings/patientPushView.js'), 'utf8'));
    for (const [, spec] of rule.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.ok(!/lib\/store|useGuardianPush|lib\/notify\/client|lib\/trip/.test(spec), spec);
    }
    const files = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith('.js')) files.push(path);
      }
    };
    walk(join(ROOT, 'components'));
    walk(join(ROOT, 'app'));
    const users = files.filter((file) => /\busePatientPush\b/.test(strip(readFileSync(file, 'utf8')))).map((file) => file.slice(ROOT.length + 1));
    assert.deepEqual(users, ['components/settings/PatientPushItem.js']);
  });
});
