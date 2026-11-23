'use client';

// 설정 '서버 알림' 절의 '앱이 닫혀 있어도 마감 알림 받기' 항목
// (docs/superpowers/plans/2026-11-18-server-push-patient-device.md Task 7, 정한 값 11·12·21·22·23)
//
//   <PatientPushItem status={status} enabled={config.enabled} checked={config.checked} watchState={watch.state} inert={…}
//                    onHidden={(key, lostFocus) => …} />
//
// 실행기 훅(usePatientPush)을 부르고 기기 설정(prefs.notifications)을 읽는 화면 파일은 이 파일 하나다. 무엇을 그릴지는
// patientPushViewModel 이 정한다.
//
// 정한 것
//   - 켜기와 다시 켜기는 누름 처리기 안에서 곧바로 부른다(사이에 await 나 상태 갱신이 없다). 권한 요청과 구독은 사용자 동작 안에서만
//     된다. 결과 줄은 실행기가 남긴 lastResult 로 그린다.
//   - 누름마다 어떤 동작(on, off, renew)을 시작했는지 기록하고, 끝나면 돌려받은 결과를 함께 적는다. 그 결과가 지금 lastResult 와
//     같을 때만 모델에 lastAction 으로 넘긴다(A-3 actionForResult). 계정이 바뀌면 기록을 지운다.
//   - 스위치는 기기 알림 스위치와 같은 부품(.toggle-row 라벨 + input.ui-switch, role="switch")이고 이름은 항목 제목이다. 켤 수 없는
//     상태(아이폰 안내, 지원 안 됨, 차단, 준비 확인 실패)는 스위치 대신 같은 이름의 제목을 둔다. 실행기가 일하는 중이면 disabled 대신
//     aria-disabled 로 막고 누름을 무시한다(switchControlProps, 포커스를 지키는 잠금). 버튼은 loading 이다.
//   - 누른 부품이 결과로 사라지면(켜기가 차단·지원 안 됨으로 끝나 스위치가 없어짐, 다시 켜기가 성공해 버튼이 없어짐) 포커스를 항목
//     제목(tabIndex -1), 스위치가 있으면 그 스위치로 옮긴다. 사용자가 다른 곳으로 옮긴 뒤면 건드리지 않는다(A-3 검토 Minor 3).
//   - 상태 줄은 role="status", 결과 줄은 성공·안내는 role="status", 실패는 role="alert" 이고 두 칸은 늘 있다.
//   - 보관 줄과 법률 검토 전 줄, 도착 비보장 줄(안내 상자)은 보이는 동안 늘 있다. settings safety 블록의 문장은 두 언어로 그린다.
//   - 기기 알림 스위치가 꺼져 있으면 켜진 기록을 켜진 것으로 그리지 않는다(mainOn, A-3 GuardianPushItem 과 같은 값).
//   - 화면이 시작한 끄기가 끄기 완료로 끝나 항목이 숨으면(쉼에서 끔 등) 누른 스위치가 사라지고 결과 줄을 그릴 자리도 없다. 그 줄
//     (hiddenResultKey)을 끄기마다 한 번 onHidden 으로 절에 넘긴다. 절은 그 줄을 상태 칸(role="status")에 두고, 포커스가 몸통으로
//     떨어졌으면(lostFocus) 그 칸으로 옮긴다. 실행기 상태와 끄기 기록(then)이 다른 그림에서 바뀔 수 있어 숨은 첫 그림이 아니라
//     끄기 기록이 끝난 그림에서 넘긴다. 항목이 보이는 동안 끝난 끄기는 항목이 결과 줄을 스스로 보였으므로 넘기지 않는다.
//   - 절의 확인 시트가 열려 있거나 절의 끄기·서버 지우기가 도는 동안에는 절이 inert 를 넘겨 항목도 막는다.
//   - watchId, 쓰기 토큰, 구독 주소를 화면에 보이거나 기록하지 않는다(실행기 상태에 들어 있지 않다).

import { useEffect, useId, useRef, useState } from 'react';
import { usePrefs } from '@/components/cards/useDeviceData.js';
import { usePatientPush } from '@/lib/notify/useGuardianPush.js';
import { useLang } from '../LanguageProvider.js';
import { Button, Icon } from '../ui/index.js';
import { PUSH_ACTION, PUSH_USER_ACTION, actionForResult, switchControlProps } from '../guardian/guardianPushView.js';
import PairText from './PairText.js';
import { PATIENT_ACTION_LABEL, PATIENT_PAIR_KEYS, patientPushViewModel } from './patientPushView.js';

/** 줄 하나. settings safety 블록의 문장이면 두 언어로 그린다 */
function Line({ k }) {
  const { t } = useLang();
  if (PATIENT_PAIR_KEYS.has(k)) return <PairText k={k} />;
  return <p>{t(k)}</p>;
}

/**
 * @param {object} props
 * @param {{ readOnly: boolean, accountKey: string|null }} props.status  useStoreStatus() 값
 * @param {boolean} props.enabled   서버 알림 스위치(useServerPushConfig().enabled)
 * @param {boolean} props.checked   서버가 답했는가(useServerPushConfig().checked)
 * @param {'ON'|'REPLACED'|'NONE'} props.watchState  useGuardianWatch().state
 * @param {boolean} [props.inert]   절의 확인 시트가 열려 있거나 절이 일하는 중이면 누를 수 없게 한다
 * @param {(key: string, lostFocus: boolean) => void} [props.onHidden]  끄기로 항목이 숨었을 때 절에 남길 끝난 줄
 */
export default function PatientPushItem({ status, enabled, checked, watchState, inert = false, onHidden }) {
  const { t } = useLang();
  const { state, turnOn, turnOff, renew } = usePatientPush();
  const prefs = usePrefs();
  const baseId = useId();
  const headingRef = useRef(null);
  const switchRef = useRef(null);
  /** 항목 안에서 마지막으로 포커스를 받은 부품 */
  const lastFocused = useRef(null);
  /** 절에 넘겼거나 항목이 스스로 보인 끄기 기록(같은 끄기를 두 번 넘기지 않는다) */
  const reported = useRef(null);

  // 마지막으로 시작한 사용자 동작. 계정이 바뀌면 지운다(렌더 중 한 번 바로잡는다)
  const scope = status?.accountKey ?? null;
  const [started, setStarted] = useState({ scope, record: null });
  if (started.scope !== scope) setStarted({ scope, record: null });
  const record = started.scope === scope ? started.record : null;

  // 누른 부품이 사라져 포커스가 몸통으로 떨어졌으면 항목 이름(제목, 없으면 켜기 스위치)으로 옮긴다
  useEffect(() => {
    const focused = lastFocused.current;
    if (!focused || focused.isConnected) return;
    lastFocused.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (headingRef.current ?? switchRef.current)?.focus();
  });

  /** 동작을 누름 안에서 곧바로 부르고, 끝나면 돌려받은 결과를 그 기록에 적는다 */
  function start(kind, run) {
    const pending = run();
    const entry = { kind, done: false, result: null };
    setStarted({ scope, record: entry });
    void pending.then((result) => {
      setStarted((current) => (current.record === entry ? { scope: current.scope, record: { ...entry, done: true, result } } : current));
    });
  }

  const model = patientPushViewModel({
    enabled,
    checked,
    watchState,
    state,
    readOnly: status?.readOnly !== false,
    mainOn: prefs?.notifications === true,
    lastAction: actionForResult(record, state.lastResult),
  });

  // 끄기로 항목이 숨었으면 끝난 줄을 절에 넘긴다(끄기마다 한 번). 보이는 동안 끝난 끄기는 항목이 결과 줄을 보였다
  useEffect(() => {
    if (!record?.done || reported.current === record) return;
    if (model.visible) {
      reported.current = record;
      return;
    }
    if (!model.hiddenResultKey) return;
    reported.current = record;
    const active = document.activeElement;
    onHidden?.(model.hiddenResultKey, !active || active === document.body);
  });

  if (!model.visible) return null;

  const titleId = `${baseId}-title`;
  const linesId = `${baseId}-lines`;
  const control = switchControlProps({ disabled: !model.canToggle, locked: model.locked });

  function onToggle(on) {
    if (on) start(PUSH_USER_ACTION.ON, turnOn);
    else start(PUSH_USER_ACTION.OFF, turnOff);
  }

  function onAction() {
    if (model.action === PUSH_ACTION.RELOAD) window.location.reload();
    else if (model.action === PUSH_ACTION.RENEW) start(PUSH_USER_ACTION.RENEW, renew);
  }

  return (
    <section
      className="settings-patient-push"
      aria-labelledby={titleId}
      inert={inert}
      onFocus={(event) => {
        lastFocused.current = event.target;
      }}
      onBlur={(event) => {
        // 사용자가 다른 곳(빈 곳 포함)으로 옮겼으면 잊는다. 부품이 사라졌거나 창 전체가 포커스를 잃은(권한 묻기 등) 때는 둔다
        const target = event.target;
        setTimeout(() => {
          if (lastFocused.current === target && target.isConnected && document.activeElement !== target) {
            lastFocused.current = null;
          }
        }, 0);
      }}
    >
      {model.showSwitch ? (
        <label className="toggle-row settings-toggle">
          <span className="label" id={titleId}>
            {t('settings.patientPushTitle')}
          </span>
          <input
            ref={switchRef}
            type="checkbox"
            role="switch"
            className="ui-switch"
            checked={model.switchOn}
            aria-checked={model.switchOn}
            aria-describedby={linesId}
            disabled={control.disabled}
            aria-disabled={control.ariaDisabled}
            onClick={(event) => {
              if (control.blockClick) event.preventDefault();
            }}
            onChange={(event) => {
              if (control.ignore) return;
              onToggle(event.target.checked);
            }}
          />
        </label>
      ) : (
        <h3 id={titleId} ref={headingRef} tabIndex={-1} className="settings-patient-push-heading">
          {t('settings.patientPushTitle')}
        </h3>
      )}

      <div id={linesId} className="settings-patient-push-lines" role="status">
        {model.lineKeys.map((key) => (
          <Line key={key} k={key} />
        ))}
        {model.iosStepKeys.length > 0 && (
          <ol className="settings-patient-push-steps">
            {model.iosStepKeys.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ol>
        )}
      </div>

      <div className="settings-patient-push-result" role="status">
        {model.resultKey && !model.resultAlert && <Line k={model.resultKey} />}
      </div>
      <div className="settings-patient-push-result is-alert" role="alert">
        {model.resultKey && model.resultAlert && (
          <>
            <span className="settings-patient-push-result-icon" aria-hidden="true">
              <Icon name="alert" size={20} />
            </span>
            <div className="settings-patient-push-result-text">
              <Line k={model.resultKey} />
            </div>
          </>
        )}
      </div>

      {model.action && (
        <Button variant="secondary" loading={model.locked} onClick={onAction}>
          {t(PATIENT_ACTION_LABEL[model.action])}
        </Button>
      )}

      <div className="settings-patient-push-consent">
        {model.consentKeys.map((key) => (
          <Line key={key} k={key} />
        ))}
      </div>

      <div className="ui-callout has-icon settings-patient-push-safety" role="note">
        <span className="ui-callout-icon" aria-hidden="true">
          <Icon name="info" size={20} />
        </span>
        <div className="settings-patient-push-safety-text">
          {model.safetyKeys.map((key) => (
            <Line key={key} k={key} />
          ))}
        </div>
      </div>
    </section>
  );
}
