// 서버 알림 횟수 제한 (ADR-0012 · 계획 작업 2)
//
// 창이 있는 항목은 고정 창 계수기다. 키는 sh:<ns>:r:<rateKey>:<창 번호> 이고, rateKey 는 항목과 주체로 만든
// HMAC 이라 주체(계정 키, watchKey)가 키 이름에 그대로 남지 않는다. 계수기는 창 길이 + 60초 뒤 사라진다.
// 창이 없는 항목(maxWatchesPerOwner 등)은 서비스 함수가 개수를 직접 비교하는 상한이다.
// 대부분은 hitRate 로 먼저 센다. 예외는 셋이다.
// - 돌아왔어요(back)·마감 올리기(deadlines)는 쓰기 토큰을 먼저 확인한다. 맞으면 back·deadlines 에, 틀리거나 모르는 id 면
//   backBad·deadlinesBad 에 센다. watchId 만 아는 사람이 틀린 토큰으로 환자의 진짜 요청을 막지 못하게 하려는 것이다.
// - 예약 걸기(arm)는 발행 전에 reserveRate 로 먼저 세어 자리를 잡고, 예약 업체가 받지 않으면 releaseRate 로 되돌린다(arm.js).
//   지켜보기 하나가 하루에 건 예약의 상한이다. 먼저 세므로 동시에 걸어도 예약 업체가 받은 발행은 한도를 넘지 않는다. 한도를
//   넘겨 센 것은 바로 되돌려, 되돌리기가 성공하는 한 계수기가 한도 위에 쌓이지 않는다. 되돌릴 때는 자리를 잡을 때의 키를 줄인다.
//   지금 시각으로 키를 다시 계산하면 UTC 자정을 넘긴 발행이 새 창에 -1 짜리 계수기를 만든다. 되돌리는 배치(DECR)에도 EXPIRE 를
//   함께 둬 만료 없는 키가 남지 않는다. 센 것이 남는 경우(모두 덜 거는 방향): 발행 도중 함수가 죽거나, 발행 실패 뒤 되돌리기에서
//   저장소가 실패하거나, 자리를 잡는 배치(INCR)가 실행된 뒤 응답을 잃으면 1건이 그 창에 남는다. 한도를 넘겨 센 것을 되돌리지
//   못하면 계수기가 한도 위(예: 121)에 남아 그 창이 막힌 채다.
//   실패한 발행은 armFail 에 따로 센다(hitRate). 넘으면 그 호출에서 그 지켜보기의 발행만 멈추고, 다음 호출의 성공은
//   막지 않는다. 예약 업체 장애 동안의 실패가 그날의 arm 한도를 써 버리지 않게 하려는 것이다.
// - 보호자 푸시(push)는 보내기 전에 peekRate 로 읽어 보고, 보낸 뒤 countRate 로 센다
//   (계획 '설계서와 다르게 정한 것' 15). 읽기와 세기 사이에 다른 요청이 끼면 한도를 조금 넘을 수 있다.
// 환자 기기 푸시(계획 2026-11-18, 정한 값 4)도 같은 방식을 따른다. 환자 구독 요청은 쓰기 토큰을 먼저 확인해 맞으면
// remind, 틀리거나 모르는 id 면 remindBad 에 센다(해지는 삭제 경로라 세지 않는다). 환자에게 보낸 푸시는 patientPush 에 push 와
// 따로 세고, push 처럼 읽어 본 뒤 센다. 예약 걸기는 보호자와 환자가 같은 arm·armFail 을 함께 쓴다.
// 보호자 경로(subscribe·status·mute)는 로그인 없는 보호자 설정(SAFEHOUR_WATCH_GUARDIAN_NO_LOGIN=1)이면 더 엄격한
// subscribeOpen·statusOpen·muteOpen 을 쓴다(ADR-0012 결정 22, guardian.js).
// 모든 지켜보기를 합친 예약 업체 사용량 상한은 코드에 두지 않는다. 운영자가 예약 업체의 예산 상한으로 정한다.

import { rateKeyOf } from './keys.js';

export const WATCH_LIMITS = Object.freeze({
  create: Object.freeze({ limit: 10, windowSec: 3600 }), // 세션(계정)당
  deadlines: Object.freeze({ limit: 60, windowSec: 3600 }), // 지켜보기당, 토큰이 맞은 요청
  deadlinesBad: Object.freeze({ limit: 30, windowSec: 3600 }), // 지켜보기당, 토큰이 틀렸거나 소유자가 다른 요청
  back: Object.freeze({ limit: 50, windowSec: 86400 }), // 지켜보기당, 토큰이 맞은 요청
  backBad: Object.freeze({ limit: 30, windowSec: 3600 }), // 지켜보기당, 토큰이 틀린 요청
  subscribe: Object.freeze({ limit: 10, windowSec: 3600 }),
  status: Object.freeze({ limit: 120, windowSec: 3600 }),
  mute: Object.freeze({ limit: 30, windowSec: 3600 }),
  subscribeOpen: Object.freeze({ limit: 3, windowSec: 86400 }), // 로그인 없는 보호자 설정의 구독
  statusOpen: Object.freeze({ limit: 30, windowSec: 3600 }), // 로그인 없는 보호자 설정의 상태 조회
  muteOpen: Object.freeze({ limit: 10, windowSec: 3600 }), // 로그인 없는 보호자 설정의 오늘 함께 있음
  push: Object.freeze({ limit: 20, windowSec: 86400 }),
  arm: Object.freeze({ limit: 120, windowSec: 86400 }), // 지켜보기당 예약 업체가 받은 발행
  armFail: Object.freeze({ limit: 40, windowSec: 86400 }), // 지켜보기당 실패한 발행
  remind: Object.freeze({ limit: 10, windowSec: 3600 }), // 지켜보기당, 토큰이 맞은 환자 구독 요청
  remindBad: Object.freeze({ limit: 30, windowSec: 3600 }), // 지켜보기당, 토큰이 틀린 환자 구독 요청
  patientPush: Object.freeze({ limit: 20, windowSec: 86400 }), // 지켜보기당 환자에게 보낸 푸시
  maxWatchesPerOwner: 3,
  maxRegistrations: 5,
  maxDays: 46,
  maxDeadlinesPerDay: 10,
});

/** 항목의 규칙과 지금 창의 계수기 키. 모르는 항목은 TypeError, 주체 형식이 틀리면 rateKeyOf 가 TypeError 를 던진다 */
function windowCounter(ctx, bucket, subject) {
  const rule = Object.hasOwn(WATCH_LIMITS, bucket) ? WATCH_LIMITS[bucket] : null;
  if (!rule || typeof rule !== 'object' || !rule.windowSec) throw new TypeError('횟수 제한 항목이 올바르지 않습니다.');
  const rateKey = rateKeyOf({ bucket, subject }, ctx.secret);
  const window = Math.floor(ctx.now() / (rule.windowSec * 1000));
  return { rule, key: ctx.keys.rate(rateKey, window) };
}

function countCommands(rule, key) {
  return [
    ['INCR', key],
    ['EXPIRE', key, rule.windowSec + 60],
  ];
}

/** 센 것 하나를 되돌리는 배치. EXPIRE 를 함께 둬, DECR 가 키를 새로 만드는 경우에도 만료 없는 키가 남지 않는다 */
function uncountCommands(rule, key) {
  return [
    ['DECR', key],
    ['EXPIRE', key, rule.windowSec + 60],
  ];
}

/** 한 번 센다. 이번 것이 한도 안이면 true. 모르는 항목이나 빈 주체는 TypeError, 저장소 장애는 KvError 를 그대로 던진다 */
export async function hitRate(ctx, bucket, subject) {
  // 주체 형식이 틀리면 저장소에 닿기 전에 TypeError 가 난다
  const { rule, key } = windowCounter(ctx, bucket, subject);
  const [count] = await ctx.kv.exec(countCommands(rule, key));
  return Number(count) <= rule.limit;
}

/** 세지 않고 읽기만 한다. 지금 창의 수가 한도보다 작으면(한 번 더 쓸 수 있으면) true. 오류는 hitRate 와 같다 */
export async function peekRate(ctx, bucket, subject) {
  const { rule, key } = windowCounter(ctx, bucket, subject);
  const [count] = await ctx.kv.exec([['GET', key]]);
  return Number(count ?? 0) < rule.limit;
}

/** 결과를 보지 않고 한 번 센다. 키와 만료는 hitRate 와 같다. 오류는 hitRate 와 같다 */
export async function countRate(ctx, bucket, subject) {
  const { rule, key } = windowCounter(ctx, bucket, subject);
  await ctx.kv.exec(countCommands(rule, key));
}

/**
 * 먼저 세어 자리 하나를 잡는다. 이번 것이 한도 안이면 자리(규칙과 잡은 창의 키를 담은 얼린 값)를 돌려준다.
 * 한도를 넘었으면 방금 센 것을 되돌리고 null 을 돌려준다. 세기(INCR)가 원자적이라 동시에 불러도 한도보다 많은 자리가 나가지 않는다.
 * 쓰지 않게 된 자리는 releaseRate 로 돌려준다. 오류는 hitRate 와 같다(되돌리기의 저장소 장애도 KvError 로 던진다)
 * @returns {Promise<Readonly<{ rule: { limit: number, windowSec: number }, key: string }> | null>}
 */
export async function reserveRate(ctx, bucket, subject) {
  const { rule, key } = windowCounter(ctx, bucket, subject);
  const [count] = await ctx.kv.exec(countCommands(rule, key));
  if (Number(count) <= rule.limit) return Object.freeze({ rule, key });
  await ctx.kv.exec(uncountCommands(rule, key));
  return null;
}

/**
 * reserveRate 로 잡은 자리 하나를 돌려준다. 자리를 잡을 때의 키를 줄인다. 그사이 창이 바뀌었어도 지금 시각으로 키를 다시
 * 계산하지 않는다. 저장소 장애는 KvError 를 그대로 던진다(그 자리는 그 창에 남는다)
 */
export async function releaseRate(ctx, slot) {
  await ctx.kv.exec(uncountCommands(slot.rule, slot.key));
}

