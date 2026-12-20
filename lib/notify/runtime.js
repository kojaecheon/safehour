// 알림 실행기: 앱이 열려 있는 동안 예약한 시각에 알린다 (AX-319 · lib/notify/AGENTS.md)
//
// 서버 없이 동작한다. 앱(또는 설치한 앱)이 열려 있거나 실행 중일 때만 확실하다 —
// 이 한계는 설정 화면이 알린다("앱이 완전히 닫혀 있으면 알림을 받지 못할 수 있습니다", lib/notify/AGENTS.md).
//
//   const notifier = createNotifier({ store, deliver });
//   notifier.start();              // 오늘 일정으로 예약을 만들고 저장소 알림 예약에 남긴다
//   notifier.getBanner();          // 앱 안 배너로 보여 줄 항목 (없으면 null)
//   notifier.subscribe(fn);        // 배너가 바뀌면 부른다
//
// - 예약은 저장소의 오늘(KST) 하루 일정(readTodayTomorrow)으로 만든다. 일정·로그인 상태가 바뀌면 다시 만들고,
//   날짜가 바뀌면 새 날짜로 다시 만든다. 저장은 writeNotificationSchedule — 보기 전용이면 저장은 실패해도 알린다.
// - 때가 되면 앱 안 배너를 **항상** 바꾸고, 기기 알림은 주입한 deliver 가 낸다(권한·설정 검사는 deliver 몫).
// - 브라우저가 백그라운드 타이머를 늦추므로 한 번에 최대 1분만 기다린다. 늦게 깨어나 여러 알림이 밀렸으면
//   가장 최근 것 하나만 낸다. 목표 시각(expiresAt)이 지난 알림은 내지 않는다.
// - 같은 알림은 한 번만 낸다(이 실행기 안에서 id 로 기억).
// - 보호자 기기는 가장 최근에 가져온 사본의 오늘(KST) 하루를 예약에 더한다(companionDay).
//   예약을 만든 그 사본의 watchId 는 메모리에만 둔다(예약 항목과 저장한 예약에는 넣지 않는다). 낼 때의 가장 최근 사본은
//   다를 수 있다: 사본이 바뀌면 refresh 가 다시 만들기 전에 밀린 알림부터 내고, 사본은 만료되면 사라진다.
//   보호자 마감 지남을 낼 때만 그 watchId 로 이 계정의 구독 기록(readGuardianPush 의 subs)에서 구독 id 를 찾아, 알림 칸 태그
//   끝에 붙일 구분 값을 계산해 넘긴다(deliver(item, { watchTagPart }), src/guardian/watchTag.js). 서버 푸시도 같은 구독 id 로
//   같은 함수를 불러 태그가 같아진다. 낼 때 읽으므로 다시 구독해 바뀐 구독 id 를 따르고, 보기 전용에서도 읽는다.
//   사본에 watchId 가 없거나(구독 기록을 읽지 않는다), 그 지켜보기의 구독 기록이 없거나, 읽다 던지면 null 이다(구분 값 없는
//   옛 모양 태그로 낸다). 구독 id 원문과 구분 값은 예약 항목과 저장한 예약에 넣지 않는다.
//   다른 종류는 구독 기록을 읽지 않고 null 을 넘긴다(태그가 예약 id 라 쓰이지 않는다).
// - 환자 마감 지남(RETURN_PASSED)을 낼 때만 이 계정의 환자 마감 알림 기록(readPatientPush)과 지켜보기(readGuardianWatch)를
//   읽어 서버 환자 마감 알림과 같은 태그(sh-back)를 써도 되는지 넘긴다(deliver(item, { sharedBackTag }), 환자 기기 푸시 계획
//   2026-11-18 정한 값 20). 켜진(끄는 중이 아닌) 기록이 있고 그 watchId 가 ON 인 지켜보기와 같을 때만 참이다. 구독하지 않고 낼
//   때마다 읽는다. 읽다 실패하면 거짓(예약 id 태그로 낸다)이다.
// - 마감 지남 알림(LATE_NOTIFY_KINDS)은 때가 된 id 를 모두(밀려서 내지 않은 것 포함) 저장소(overdueSeen)에 남겨,
//   앱을 새로 열어도 다시 내지 않는다.
//
// 상대 경로 사용 — Next 밖(node --test)에서도 이 모듈을 그대로 테스트한다.

import { watchTagPart } from '../../src/guardian/watchTag.js';
import { subOf } from '../store/guardianPush.js';
import { isPatientPushOn } from '../store/patientPush.js';
import { todayKst } from '../store/store.js';
import { LATE_NOTIFY_KINDS, NOTIFY_KIND, planNotifications } from './schedule.js';

/** 한 번에 기다리는 최대 시간 — 백그라운드 타이머 지연·잠자기 뒤에도 1분 안에 다시 확인한다 */
export const NOTIFIER_MAX_WAIT_MS = 60 * 1000;
const MIN_WAIT_MS = 1000;

/**
 * @param {object} options
 * @param {ReturnType<import('../store/store.js').createStore>} options.store
 * @param {(item: object, options: {watchTagPart?: string | null, sharedBackTag?: boolean}) => unknown} [options.deliver]  기기 알림.
 *   던지거나 실패해도 배너는 그대로다. 환자 마감 지남에는 { sharedBackTag }, 그 밖에는 { watchTagPart } 를 넘긴다
 * @param {() => number} [options.now]
 * @param {{setTimeout: Function, clearTimeout: Function}} [options.timers]
 * @param {object} [options.leads]  알림 시점 (기본 DEFAULTS.notifications)
 * @param {number} [options.maxWaitMs]
 */
export function createNotifier({
  store,
  deliver = () => {},
  now = () => Date.now(),
  timers = { setTimeout: (...a) => globalThis.setTimeout(...a), clearTimeout: (...a) => globalThis.clearTimeout(...a) },
  leads,
  maxWaitMs = NOTIFIER_MAX_WAIT_MS,
} = {}) {
  let running = false;
  let items = [];
  let builtFor = null;
  /** 예약을 만든 보호자 사본의 watchId (없으면 null). 메모리에만 둔다 */
  let companionWatchId = null;
  let banner = null;
  let timer = null;
  let unsubscribers = [];
  const fired = new Set();
  const listeners = new Set();

  function emit() {
    for (const listener of [...listeners]) listener(banner);
  }

  function setBanner(next) {
    if (banner === next) return;
    banner = next;
    emit();
  }

  function todayPlan(nowMs) {
    const today = store.readTodayTomorrow?.().today;
    return today?.date === todayKst(nowMs) ? today.plan : null;
  }

  /** 보호자 사본에서 오늘(KST) 하루의 날짜와 복귀 마감 시각만 뽑는다. 없으면 null */
  function companionDayOf(copy, date) {
    const days = copy?.snapshot?.days;
    const found = Array.isArray(days) ? days.find((d) => d?.date === date) : null;
    if (!found || !Array.isArray(found.patientReturn)) return null;
    return { date: found.date, patientReturn: found.patientReturn.map((r) => ({ by: r?.by ?? null })) };
  }

  function persist(next) {
    const saved = store.readNotificationSchedule?.() ?? [];
    if (JSON.stringify(saved) === JSON.stringify(next)) return;
    // 보기 전용이면 READ_ONLY 로 거절된다 — 알림은 메모리 예약으로 계속한다
    store.writeNotificationSchedule?.(next);
  }

  function rebuild() {
    const nowMs = now();
    builtFor = todayKst(nowMs);
    const seen = new Set(store.readOverdueSeen?.(builtFor)?.notified ?? []);
    // 가장 최근 사본 하나로 예약하고, 그 사본의 watchId 를 알림을 낼 때까지 기억한다
    const source = store.readGuardianCopies?.()[0];
    companionWatchId = typeof source?.snapshot?.watchId === 'string' ? source.snapshot.watchId : null;
    const options = { nowMs, companionDay: companionDayOf(source, builtFor) };
    if (leads) options.leads = leads;
    items = planNotifications(todayPlan(nowMs), options).filter(
      (i) => !fired.has(i.id) && !(LATE_NOTIFY_KINDS.includes(i.kind) && seen.has(i.id)),
    );
    persist(items);
  }

  /**
   * 환자 마감 지남이 서버 환자 마감 알림과 같은 태그를 써도 되는가: 켜진 환자 기록의 watchId 가 ON 인 지켜보기와 같다.
   * 판정은 구독 실행기와 같은 isPatientPushOn 이다(지켜보기를 보는 쪽)
   */
  function sharesBackTag() {
    return isPatientPushOn(store.readPatientPush?.(), { watch: store.readGuardianWatch?.() });
  }

  /**
   * 보호자 마감 지남 태그의 구분 값: 예약을 만든 사본의 watchId 로 이 계정 구독 기록에서 찾은 구독 id 를 줄인 8자.
   * 사본에 watchId 가 없으면 구독 기록을 읽지 않는다. 그 지켜보기의 구독이 없으면 null 이다
   */
  function companionTagPart() {
    if (companionWatchId === null) return null;
    return watchTagPart(subOf(store.readGuardianPush?.(), companionWatchId)?.subId);
  }

  /**
   * 기기 알림 옵션. 마감 지남 둘만 서버 푸시와 같은 태그를 쓰는 방식을 정한다. 읽다 실패하면 서버와 맞추지 않는 쪽이다.
   * 환자 마감 지남은 환자 기록과 지켜보기를 읽어 같은 태그를 써도 되는지(sharedBackTag), 보호자 마감 지남은 구독 기록을 읽어
   * 태그 끝의 구분 값(watchTagPart)을 정한다
   */
  function deliverOptions(item) {
    if (item.kind === NOTIFY_KIND.RETURN_PASSED) {
      try {
        return { sharedBackTag: sharesBackTag() };
      } catch {
        return { sharedBackTag: false };
      }
    }
    if (item.kind !== NOTIFY_KIND.COMPANION_RETURN_PASSED) return { watchTagPart: null };
    try {
      return { watchTagPart: companionTagPart() };
    } catch {
      return { watchTagPart: null };
    }
  }

  /** 때가 된 알림을 낸다 — 밀렸으면 가장 최근 것 하나만, 목표 시각이 지났으면 내지 않는다 */
  function fireDue() {
    const nowMs = now();
    const due = items.filter((i) => Date.parse(i.at) <= nowMs);
    if (due.length === 0) return;
    for (const item of due) fired.add(item.id);
    items = items.filter((i) => !fired.has(i.id));
    const live = due.filter((i) => nowMs < Date.parse(i.expiresAt));
    const latest = live.at(-1);
    if (!latest) return;
    // 밀려서 내지 않은 마감 지남 알림도 낸 것으로 남긴다: 다시 열었을 때 늦게 나오지 않게
    // (기억 쓰기가 실패해도 fired 가 같은 실행 안의 두 번째 알림을 막는다)
    const date = todayKst(nowMs);
    for (const item of due) if (LATE_NOTIFY_KINDS.includes(item.kind)) store.markOverdueNotified?.(date, item.id);
    setBanner(latest);
    try {
      const result = deliver(latest, deliverOptions(latest));
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      // 권한 없음·지원 안 함 — 앱 안 배너는 이미 바뀌었다
    }
  }

  function expireBanner() {
    if (banner && now() >= Date.parse(banner.expiresAt)) setBanner(null);
  }

  function arm() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    if (!running) return;
    const nowMs = now();
    const waits = [maxWaitMs];
    if (items.length > 0) waits.push(Date.parse(items[0].at) - nowMs);
    if (banner) waits.push(Date.parse(banner.expiresAt) - nowMs);
    const delay = Math.max(MIN_WAIT_MS, Math.min(...waits));
    timer = timers.setTimeout(() => {
      timer = null;
      tick();
    }, delay);
  }

  /** 때가 된 알림을 내고, 날짜가 바뀌었으면 다시 만든다 */
  function tick() {
    fireDue();
    if (builtFor !== todayKst(now())) rebuild();
    expireBanner();
    arm();
  }

  /** 밀린 알림을 먼저 낸 뒤 예약을 다시 만든다 (일정 변경·화면 복귀) */
  function refresh() {
    fireDue();
    rebuild();
    fireDue(); // 다시 만든 예약에 이미 시각이 지난 마감 지남 알림이 있으면 지금 낸다
    expireBanner();
    arm();
  }

  function start() {
    if (running) return;
    running = true;
    unsubscribers = ['tripPlan', 'guardianCopies', 'status'].map((topic) =>
      store.subscribe(topic, () => {
        if (running) refresh();
      }),
    );
    refresh();
  }

  function stop() {
    running = false;
    for (const off of unsubscribers) off();
    unsubscribers = [];
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  return Object.freeze({
    start,
    stop,
    refresh,
    tick,
    /** 아직 내지 않은 예약 (시각 순) */
    getItems: () => items,
    /** 앱 안 배너로 보여 줄 항목 — 바뀌지 않았으면 같은 객체 */
    getBanner: () => banner,
    dismiss: () => setBanner(null),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}
