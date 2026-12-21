// 예약 걸기 (ADR-0012 · 계획 작업 5 · 설계서 4.2 '예약 걸기 규칙' · 환자 기기 푸시 계획 2026-11-18 정한 값 8)
//
// 마감마다 예약 처리 경로(/api/watch/due)를 마감 + 유예(10분)에 한 번 깨우는 예약을 건다(보호자 줄).
// 환자 구독이 있는 지켜보기는 마감마다 마감 시각 자체에 따로 한 번 더 건다(환자 줄, 본문 { k, d, t, r: 'p' }).
// 역할마다 다른 것(걸림·보냄 표시, 보낼 시각, 본문, 중복 제거 id 문맥)은 아래 ARM_ROLE 표에 있고, 아래 규칙은 두 줄이 함께 쓴다.
//   - 날짜마다 보호자 마감을 모두 본 뒤 환자 마감을 본다. 발행 한도(arm·armFail)와 집계(armed·failed)는 두 줄이 함께 쓴다.
//     그래서 한도에 닿으면 뒤에 오는 환자 예약이 빠진다. 환자 구독이 있는지는 지켜보기마다 한 번 읽어 넘긴다(patientSubExists).
//   - 이미 건 시각(a:·r:), 보냈거나 보내는 중인 시각(p:·n:, pushed·claimed 둘 다), 늦은 한도(마감 + 60분)가 지난 시각은 걸지 않는다.
//     확인됨(c:)은 건너뛰지 않는다(예약 처리가 본다).
//   - '오늘 함께 있음'(m)인 날짜는 걸지 않는다. 걸어도 예약 처리가 SKIP_MUTED 로 끝내 예약 업체 사용량만 는다.
//     함께 있음을 끄면 guardian.js 가 오늘을 다시 건다.
//   - 보낼 시각이 이미 지났으면 지금으로 건다.
//   - 예약 업체에 발행하기 전에 지켜보기의 하루 발행 횟수(limits.js 의 arm)를 먼저 세어 자리를 잡는다(reserveRate). 예약 업체가
//     받으면 자리를 그대로 두고(따로 세지 않는다) 걸림 표시를 쓴다. 자리를 못 잡으면(한도에 닿음) 그 마감과 이번 호출에서 그
//     지켜보기의 남은 마감을 모두 failed 로 세고 더 발행하지 않는다. 그 뒤 다른 호출이 자리를 돌려줘도 이번 호출은 다시 잡지
//     않는다(보호자 먼저를 지킨다: 다시 잡으면 앞의 보호자 마감을 건너뛰고 뒤 마감이나 환자 예약만 걸 수 있다). 지켜보기를 여럿
//     만들어 마감을 번갈아 올려도 지켜보기마다 하루 120건이 위다. 먼저 세므로 동시에 여러 호출이 걸어도 예약 업체가 받은 발행은 120건을 넘지 않는다. 대신 다른 호출이
//     발행 중이거나 넘겨 센 것을 되돌리기 전이면, 한도 근처에서 자리가 있는데도 못 잡는 호출이 생길 수 있다(덜 거는 방향이고
//     다음 호출이 건다).
//   - 예약 업체가 실패하면 잡은 자리를 돌려주고(releaseRate, 자리를 잡은 창의 계수기를 줄인다) 기록하지 않고 failed 로 센다.
//     다음 업로드나 하루 1회 예약이 다시 건다. 실패는 arm 이 아니라 armFail(지켜보기당 하루 40건)에 센다. 넘으면 이번 호출에서
//     그 지켜보기의 남은 마감을 시도하지 않고 failed 로 센다. 다음 호출은 다시 시도하므로, 예약 업체가 돌아오면 그날 안에 다시
//     걸린다. 장애 동안 호출 하나가 쓰는 발행 시도는 armFail 을 넘긴 뒤로 한 번이다.
//   - 센 것이 계수기에 남는 경우가 넷 있다. (가) 발행 도중 함수가 죽은 경우, (나) 발행 실패 뒤 자리를 돌려주는 순간 저장소가
//     실패한 경우, (다) 한도를 넘겨 센 것을 되돌리는 순간 저장소가 실패하거나 함수가 죽은 경우, (라) 자리를 잡는 배치(INCR)가
//     저장소에서 실행된 뒤 응답을 잃은 경우(시간 초과 등)다. 저장소 실패는 KvError 를 그대로 던진다. (가)(나)(라)는 1건이 그날 창에
//     남아 그만큼 덜 건다. (다)는 계수기가 한도 위(예: 121)에 남아 그날 창이 막힌 채다. 모두 덜 거는 방향이고 한도를 넘기는 방향은 없다.
//   - 하루 1회 예약(armIndexedDates)은 시작에서 CRON_BUDGET_MS 가 지나면 멈춘다. 남은 마감은 시도하지도 세지도 않고
//     partial: true 로 알린다. 다음 업로드나 다음 날의 하루 1회 예약이 건다. 동시에 여러 개를 발행하지 않는다.
//   - 중복 제거 id 는 마감마다 같은 머리(dedupIdOf, 환자는 역할을 넣은 다른 머리) 뒤에 예약마다 다른 무작위 꼬리를 붙인다.
//     QStash 중복 제거는 취소한 메시지에도 10분 동안 걸려, 뺐다가 곧 다시 넣은 마감의 새 예약이 삼켜질 수 있기 때문이다.
//     같은 마감이 두 번 나가지 않게 하는 것은 a:·r: 표시와 예약 처리의 HSETNX 권리(due.js, p:·n:)가 맡는다.
//
// 예약 어댑터는 약속상 던지지 않지만, 던지면 실패로 센다. 저장소 장애(KvError)는 그대로 던진다.
// 시각 계산은 src/stay/time.js 도우미로만, 시계는 ctx.now() 로만 읽는다.

import { randomBytes } from 'node:crypto';
import { DEFAULTS } from '../../../src/stay/defaults.js';
import { isDateString, kstInstantMs } from '../../../src/stay/time.js';
import { KvError } from './kv.js';
import { dedupIdOf } from './keys.js';
import { hitRate, releaseRate, reserveRate } from './limits.js';
import {
  DAY_FIELD,
  SUB_ROLE,
  dropIndexMember,
  indexMembers,
  patientSubExists,
  readDay,
  readDays,
  readWatch,
  setDayField,
} from './records.js';

const MIN_MS = 60 * 1000;

/**
 * 예약이 보낼 시각보다 이만큼 일찍 와도 받는다(예약 업체의 시계 차이). 예약 처리(due.js)의 이른 도착 판정과
 * '돌아왔어요' 되돌리기 마감(patient.js)이 같은 값을 쓴다. 둘이 어긋나면 예약 처리가 확인을 본 뒤에
 * 되돌리기가 받아들여져, 그 마감이 다시 나가지 않는다.
 */
export const EARLY_TOLERANCE_MS = DEFAULTS.notifications.serverPushEarlyToleranceSec * 1000;

/**
 * 하루 1회 예약 한 번의 시간 예산. 라우트의 maxDuration(60초)보다 넉넉히 짧게 두어, 예산을 넘긴 발행 하나가 끝날 때까지
 * 기다려도 응답과 기록 한 줄이 나간다. 발행 하나가 350ms 안팎이면 한 번에 120건 남짓을 건다.
 */
export const CRON_BUDGET_MS = 45_000;

/** 보낼 시각: 마감 + serverPushGraceMin 분 */
export function fireAtMs(date, time) {
  return kstInstantMs(date, time) + DEFAULTS.notifications.serverPushGraceMin * MIN_MS;
}

/** 늦은 한도: 마감 + returnPassedGraceMin 분. 이 순간부터는 걸지도 보내지도 않는다(보호자·환자 같다) */
export function lateLimitMs(date, time) {
  return kstInstantMs(date, time) + DEFAULTS.notifications.returnPassedGraceMin * MIN_MS;
}

/** 환자 보낼 시각: 마감 시각 자체 */
export function patientFireAtMs(date, time) {
  return kstInstantMs(date, time);
}

/**
 * 역할마다 다른 것. armed 는 걸림 표시(시각 → 메시지 id), busy 는 보냈거나 보내는 중인 시각인가, field 는 걸림 표시 필드,
 * fireAt 은 보낼 시각, body 는 예약 본문, role 은 중복 제거 id 문맥이다(보호자는 역할을 더하기 전과 같은 값).
 */
const ARM_ROLE = Object.freeze({
  [SUB_ROLE.GUARDIAN]: Object.freeze({
    role: SUB_ROLE.GUARDIAN,
    armed: (day) => day.armed,
    busy: (day, t) => day.pushed.includes(t) || day.claimed.includes(t),
    field: DAY_FIELD.armed,
    fireAt: fireAtMs,
    body: (k, d, t) => ({ k, d, t }),
  }),
  [SUB_ROLE.PATIENT]: Object.freeze({
    role: SUB_ROLE.PATIENT,
    armed: (day) => day.patientArmed,
    busy: (day, t) => day.patientPushed.includes(t) || day.patientClaimed.includes(t),
    field: DAY_FIELD.patientArmed,
    fireAt: patientFireAtMs,
    body: (k, d, t) => ({ k, d, t, r: 'p' }),
  }),
});

function uniqueDates(dates) {
  return [...new Set(Array.isArray(dates) ? dates : [])].filter(isDateString);
}

/**
 * 이번 호출의 집계. capped 는 하루 발행 한도(arm)의 자리를 못 잡았거나 실패 한도(armFail)를 넘겨 이번 호출에서 더 발행하지
 * 않는 watchKey 들이다. stopAt 은 시간 예산이 끝나는 시각(없으면 null), partial 은 그 때문에 멈췄는지다.
 */
const newTally = (stopAt = null) => ({ armed: 0, failed: 0, capped: new Set(), stopAt, partial: false });

/** 시간 예산을 넘겼는가. 넘겼으면 partial 을 세운다 */
function outOfTime(ctx, tally) {
  if (tally.stopAt !== null && ctx.now() > tally.stopAt) tally.partial = true;
  return tally.partial;
}

/** 날짜 기록 하나의 한 역할 줄에서 걸리지 않은 마감에 예약을 건다. tally 의 armed·failed 를 늘린다 */
async function armRole(ctx, watchKey, date, day, tally, spec) {
  const armed = spec.armed(day);
  for (const t of day.deadlines) {
    if (Object.hasOwn(armed, t) || spec.busy(day, t)) continue;
    // 시간 예산을 넘겼으면 남은 마감은 시도하지도 세지도 않는다
    if (outOfTime(ctx, tally)) return;
    const now = ctx.now();
    if (now >= lateLimitMs(date, t)) continue;
    // 발행 전에 하루 한도(arm)의 자리를 먼저 잡는다. 못 잡으면 이번 호출의 남은 마감은 시도하지 않고 실패로 본다.
    // 넘겨 센 것은 reserveRate 가 되돌리므로, 되돌리기가 성공하는 한 계수기는 한도 위에 쌓이지 않는다.
    // 자리가 돌아와도 이번 호출은 다시 잡지 않는다(보호자 먼저를 지킨다). capped 에 넣어 남은 마감은 자리를 잡아 보지도 않는다
    const slot = tally.capped.has(watchKey) ? null : await reserveRate(ctx, 'arm', watchKey);
    if (!slot) {
      tally.capped.add(watchKey);
      tally.failed += 1;
      continue;
    }
    let res = null;
    try {
      res = await ctx.scheduler.schedule({
        body: spec.body(watchKey, date, t),
        notBeforeMs: Math.max(spec.fireAt(date, t), now),
        dedupId: `${dedupIdOf({ watchKey, date, time: t, role: spec.role }, ctx.secret)}.${randomBytes(6).toString('base64url')}`,
      });
    } catch {
      res = null;
    }
    if (res?.ok === true && typeof res.messageId === 'string' && res.messageId !== '') {
      // 예약 업체가 받았다. 잡은 자리가 그 발행의 몫이라 따로 세지 않는다(걸림 표시를 쓰기 전에 이미 세어져 있다)
      await setDayField(ctx, watchKey, date, spec.field(t), res.messageId);
      tally.armed += 1;
    } else {
      // 실패한 발행은 하루 한도를 쓰지 않는다. 잡은 자리를 돌려준다(자리를 잡은 창의 계수기를 줄인다)
      await releaseRate(ctx, slot);
      tally.failed += 1;
      // 실패는 따로 센다. 넘으면 이번 호출에서 이 지켜보기는 더 시도하지 않는다(다음 호출의 성공은 막지 않는다)
      if (!(await hitRate(ctx, 'armFail', watchKey))) tally.capped.add(watchKey);
    }
  }
}

/**
 * 날짜 기록 하나의 걸리지 않은 마감에 예약을 건다. 보호자 줄을 모두 본 뒤, 환자 구독이 있으면(withPatient) 환자 줄을 본다.
 * 오늘 함께 있음(m)인 날짜는 두 줄 모두 걸지 않는다. tally 의 armed·failed 를 늘린다
 */
async function armDay(ctx, watchKey, date, day, tally, withPatient) {
  if (day.muted) return;
  await armRole(ctx, watchKey, date, day, tally, ARM_ROLE[SUB_ROLE.GUARDIAN]);
  if (withPatient) await armRole(ctx, watchKey, date, day, tally, ARM_ROLE[SUB_ROLE.PATIENT]);
}

/**
 * 지켜보기 하나의 주어진 날짜들에 걸리지 않은 예약을 건다(보호자 줄, 환자 구독이 있으면 환자 줄도).
 * 환자 구독이 있는지는 한 번만 읽는다(EXISTS). 환자 구독을 쓴 뒤에 부르면 날짜 기록(r:)과 구독 여부를 모두 쓴 뒤의 값으로
 * 읽으므로, 걸림을 지우며 구독 키를 보는 예약 처리(due.js)와 둘 중 한쪽은 반드시 다른 쪽을 본다.
 * @returns {Promise<{ armed: number, failed: number }>}  두 줄을 합친 수
 */
export async function armPending(ctx, watchKey, dates) {
  const tally = newTally();
  const list = uniqueDates(dates);
  if (list.length > 0) {
    const days = await readDays(ctx, watchKey, list);
    const withPatient = await patientSubExists(ctx, watchKey);
    for (const date of list) {
      const day = days.get(date);
      if (day) await armDay(ctx, watchKey, date, day, tally, withPatient);
    }
  }
  return { armed: tally.armed, failed: tally.failed };
}

/** 예약을 취소한다. 예약 업체가 실패하거나 던져도 던지지 않는다(남은 예약은 예약 처리가 SKIP_CHANGED 로 넘긴다) */
export async function cancelMessages(ctx, messageIds) {
  const ids = [...new Set(Array.isArray(messageIds) ? messageIds : [])].filter((id) => typeof id === 'string' && id !== '');
  await Promise.allSettled(ids.map(async (id) => ctx.scheduler.cancel(id)));
}

/**
 * 하루 1회 예약: 날짜 색인의 지켜보기마다 걸리지 않은 예약을 건다(환자 구독이 있는 지켜보기는 환자 줄도).
 * 지켜보기 레코드가 없거나 그 날짜가 출국일 뒤인 항목, 날짜 기록이 사라진 항목은 걸지 않고 색인에서 뺀다.
 * 지켜보기 레코드와 환자 구독 여부는 한 번 부를 때 watchKey 마다 한 번만 읽는다.
 * 한 지켜보기의 예상 못 한 오류(KvError 가 아닌 것)는 failed 로 세고 다음으로 넘어간다. 저장소 장애(KvError)는 그대로 던진다.
 * watches 는 날짜 기록이 살아 있던 지켜보기의 수(서로 다른 watchKey)다.
 * 시작에서 CRON_BUDGET_MS 가 지나면 멈추고 partial: true 를 더한다. 남은 지켜보기와 마감은 시도하지도 세지도 않는다.
 * @returns {Promise<{ watches: number, armed: number, failed: number, partial?: true }>}
 */
export async function armIndexedDates(ctx, dates) {
  const tally = newTally(ctx.now() + CRON_BUDGET_MS);
  const seen = new Set();
  const watches = new Map();
  const patients = new Map();
  for (const date of uniqueDates(dates)) {
    // outOfTime 은 한 번 참이면 계속 참이다. 안쪽에서 멈추면 바깥도 여기서 멈춘다
    if (outOfTime(ctx, tally)) break;
    for (const watchKey of await indexMembers(ctx, date)) {
      if (outOfTime(ctx, tally)) break;
      if (!watches.has(watchKey)) watches.set(watchKey, await readWatch(ctx, watchKey));
      const watch = watches.get(watchKey);
      if (!watch || date > watch.expiresOn) {
        await dropIndexMember(ctx, date, watchKey);
        continue;
      }
      const day = await readDay(ctx, watchKey, date);
      if (!day) {
        await dropIndexMember(ctx, date, watchKey);
        continue;
      }
      seen.add(watchKey);
      if (!patients.has(watchKey)) patients.set(watchKey, await patientSubExists(ctx, watchKey));
      try {
        await armDay(ctx, watchKey, date, day, tally, patients.get(watchKey));
      } catch (err) {
        if (err instanceof KvError) throw err;
        tally.failed += 1;
      }
    }
  }
  const result = { watches: seen.size, armed: tally.armed, failed: tally.failed };
  if (tally.partial) result.partial = true;
  return result;
}
