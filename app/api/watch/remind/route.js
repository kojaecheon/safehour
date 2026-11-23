// POST /api/watch/remind: 환자 기기 마감 알림 구독, DELETE /api/watch/remind: 해지
// (ADR-0012 결정 21 · docs/superpowers/plans/2026-11-18-server-push-patient-device.md '공용 모양' 요청 표)
//
// POST
//   요청  { watchId, writeToken, subscription: { endpoint, keys: { p256dh, auth } }, lang: "ko"|"en"|"ja"|"zh" }
//         로그인 세션이 필요 없다(보기 전용 상태에서도 받는다). writeToken 이 맞아야 한다
//         p256dh 는 65바이트, auth 는 16바이트, endpoint 는 2048자 이하이고 알려진 푸시 서비스의 https 주소만(보호자 구독과 같다)
//         지켜보기 하나에 하나이고 다시 구독하면 덮어쓴다. 저장한 뒤 어제·오늘의 환자 마감 알림을 건다
//   응답  200 { ok: true }
//   오류  503 SAFEHOUR_SERVER_PUSH_OFF          서버 알림이 꺼져 있음
//         400 SAFEHOUR_BAD_REQUEST              본문·필드 형식(`field`)·허용 목록 밖 endpoint
//         404 SAFEHOUR_WATCH_NOT_FOUND          모르는 id, 틀린 토큰, 지워진 지켜보기(같은 응답)
//         429 SAFEHOUR_RATE_LIMITED             횟수 제한(맞는 토큰 시간당 10, 틀린 토큰 시간당 30)
//         503 SAFEHOUR_SERVER_PUSH_UNAVAILABLE  저장소 장애 등 예상 못 한 실패
// DELETE
//   요청  { watchId, writeToken }. 세션이 필요 없다
//   응답  200 { ok: true }  (환자 구독이 없어도 같다. 보호자 구독은 그대로다)
//   오류  503 SAFEHOUR_SERVER_PUSH_OFF  저장소 설정이 없음(스위치·차단 스위치와 무관하게 동작한다)
//         400, 404(모르는 id, 틀린 토큰, 같은 응답), 503 UNAVAILABLE 은 위와 같다. 삭제 경로라 횟수를 세지 않는다(429 없음)
//
// 식별 값은 본문으로만 받는다(경로·쿼리에 싣지 않는다). 처리 본체는 lib/server/watch/handlers.js 에 있다.

// 상대 경로 사용: Next 외부(node --test)에서도 이 라우트를 그대로 테스트하기 위함
import { createWatchHandlers } from '../../../../lib/server/watch/handlers.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// 구독 뒤 어제·오늘 환자 마감 알림 걸기(예약 업체 발행)가 이어진다. 기본 제한에 걸려 끊기지 않게 넉넉히 둔다
export const maxDuration = 60;

const handlers = createWatchHandlers();

export const POST = handlers.remind;
export const DELETE = handlers.unremind;
