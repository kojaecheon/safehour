# 서버 알림 환자 기기 푸시 (결정 21) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 환자 기기도 웹 푸시를 구독해, 복귀 마감 시각에 서버가 "복귀 마감 {time}이에요. 돌아왔다면 앱을 열어 '돌아왔어요'를 눌러 주세요"를 보낸다. 알림을 누르면 오늘 화면(`/today`)이 열리고, 환자는 이미 있는 경우 1·2 시트나 외출 카드의 '돌아왔어요'를 누른다. 설정의 '서버 알림' 절에 '앱이 닫혀 있어도 마감 알림 받기' 항목을 둔다. 같은 마감의 기기 마감 지남 알림(`RETURN_PASSED`)과는 알림 칸에서 한 줄이 되게 맞춘다. 운영 스위치가 꺼진 채 병합하므로 운영 화면은 바뀌지 않는다(`GET /api/push/config`가 꺼짐을 알리고 이 기기에 환자 기록이 없으면 새 항목이 숨는다).

**Architecture:** 서버는 네 레코드 안에서만 늘린다: 구독 레코드의 두 번째 인스턴스(`role: patient`, 키 `sh:<ns>:sp:<watchKey>`), 날짜 기록의 환자 표시 둘(`r:<HH:MM>` 예약, `n:<HH:MM>` 보냄), 횟수 항목 셋(`remind`, `remindBad`, `patientPush`). 예약과 실행은 보호자 판정표(`processDue`, `armDay`)를 역할 값으로 나눠 쓰고 따로 베끼지 않는다. 새 경로는 `/api/watch/remind` 하나(`POST` 쓰기 토큰 인증, `DELETE` 스위치와 무관)다. 기기 쪽은 계정 레코드 `patientPush` 하나가 늘고, 브라우저 구독은 A-3 실행기(`lib/notify/guardianPush.js`)를 넓혀 보호자 구독과 한 줄, 한 잠금, 한 브라우저 구독으로 다룬다. 무엇을 할지는 순수 함수(`planPatientReconcile`, `patientPushViewModel`)가 정한다. 서비스 워커는 `sh-back-` 태그를 받는다.

**Tech Stack:** Next.js 16 App Router(plain JS, React), Upstash Redis REST(`ctx.kv.exec` 배치), QStash 지연 메시지, Vercel Cron, 웹 푸시(VAPID, RFC 8291, `node:crypto`, `src/push/`), Service Worker Push API, Notifications API(`tag`, `renotify`, `getNotifications`), WebCrypto `subtle.digest`, Web Locks, 브라우저 `localStorage`, `node --test`(서버는 `test/watch-fixtures.js`의 가짜 저장소·예약·푸시, 서비스 워커는 `vm`), Playwright(Chromium). 새 패키지 없음.

**Spec:** `docs/superpowers/specs/2026-11-09-server-push-design.md`(2.1 레코드 네 종류의 `role: patient` 줄, 3절 (d) '환자 기기 푸시', 5.2, 5.5, 8.1 질문 21, '구현에서 달라진 것 (A-1)'·'(A-2)'·'(A-3)'), `docs/decisions/0012-server-minimal-storage-guardian-push.md`(결정 21), `docs/contracts.md` '서버 알림'(지금 유효한 계약), A-2 계획 `docs/superpowers/plans/2026-11-15-server-push-patient-ui.md`, A-3 계획 `docs/superpowers/plans/2026-11-15-server-push-guardian-ui.md`. 아래 '설계서와 다르게 정한 것과 정한 값'이 설계서 본문보다 우선한다.

## 운영자에게 보고할 것

없다. CLAUDE.md의 넘지 않는 선과 즉시 보고 항목을 하나씩 맞춰 봤다.

- 판정이 두 갈래가 되는 구조: 생기지 않는다. 환자 알림은 의료 판단을 하지 않고 마감 시각과 '돌아왔어요' 여부만 본다. 보호자 판정표(`processDue`)에 역할 값을 더해 같은 표 하나로 판단한다(정한 값 9).
- 좌표, 조건 값, 병원 정보, 계정 키가 로그·캐시·외부 요청·알림 문구에 섞이는가: 섞이지 않는다. 서버에 새로 두는 것은 환자 기기의 푸시 주소와 두 키(봉인), 언어, 마감 시각별 표시 둘, 횟수 카운터뿐이다. 문구에 넣는 값은 `{time}` 하나다. 로그는 `buildWatchLogEntry`의 고정 필드만 남긴다.
- 위치 권한: 부르지 않는다.
- 안전 판정 기본값 완화: `src/stay/defaults.js`를 바꾸지 않는다. 늦은 한도는 `returnPassedGraceMin`(60분), 일찍 온 예약 허용은 `serverPushEarlyToleranceSec`(30초)를 그대로 읽는다.
- 새 패키지: 필요 없다.
- 서버 저장소: 운영자 결정 2대로 네 레코드 안이다. 다섯 번째 레코드 종류를 만들지 않는다.

보고 대상은 아니지만 운영자가 알아 둘 것(Task 9에서 `docs/tracking/status.md` '스위치 전 할 일'에 넣는다):

- 아이폰 환자는 홈 화면 앱에서만 받는다. 홈 화면 앱은 Safari와 저장 공간이 따로라(설계서 3절 (a), 실기기 확인 전) Safari에서 만든 체류와 지켜보기가 홈 화면 앱에 없다. 홈 화면 앱에서 체류를 다시 만들고 서버 알림을 켜면 새 `watchId`라 보호자에게 링크를 다시 보내야 한다. A-4 실기기 확인 항목에 넣는다.
- 예약 횟수 상한(지켜보기당 하루 120, 실패 40)을 보호자와 환자가 함께 쓴다(운영자 결정 4). 날마다 보호자 예약을 먼저 걸어, 상한에 닿으면 환자 예약이 빠진다.
- 새 문구의 ja·zh는 검수 전이고 보관 동의 줄은 법률 검토 전 안내 줄과 함께 나간다. 이미 있는 운영자 항목(ja/zh 검수, 법률 검토)에 더한다.

## Global Constraints

- `package.json`, `package-lock.json`을 바꾸지 않는다. 새 패키지와 npm 스크립트를 더하지 않는다. 새 패키지 없이 안 된다고 판단되면 멈추고 보고한다.
- 새로 쓰는 글(코드 주석, 문서, 화면 문구, 커밋 메시지)에 엠대시와 엔대시를 쓰지 않는다. 쉼표, 괄호, 콜론을 쓴다.
- 주석과 문서는 한국어로 쓴다. plain JS. 어느 언어 문구에도 '안전합니다'(같은 뜻의 번역, 영어 `safe`·`unsafe` 포함)를 쓰지 않는다. 푸시 문구에 '환자', '병원', '숙소', 장소 이름을 쓰지 않는다.
- 화면 문구는 `src/i18n/messages/<기능>.js`에만 네 언어(ko, en, ja, zh) 모두 둔다. ja·zh는 검수 전 번역이고 주석에 그렇게 적는다. 도착 비보장, 보관, 끄기 대기, 권한 잃음, 쉬는 중처럼 전달 상태를 전하는 문장과 서버 푸시 문구는 그 파일의 `safety` 블록에 둔다. 버튼 이름, 안내 단계, 결과 줄은 `messages`에 둔다.
- 색·크기 값은 `app/globals.css`의 토큰만 쓴다. 기능 스타일 파일(`app/styles/settings.css`)은 토큰을 참조만 한다.
- 안전 표시: 본문 16px 이상, 누르는 곳 44px 이상, 색만으로 뜻을 전하지 않는다, WCAG AA. 상태가 바뀌는 줄은 `role="status"`, 실패 줄은 `role="alert"`.
- 위치를 묻거나 읽지 않는다. 위치 권한을 부르는 코드 경로가 생기면 멈추고 보고한다. '돌아왔어요'는 버튼이 눌렸다는 신호일 뿐이고 판정이 아니다.
- 서버에 새 레코드 종류를 더하지 않는다. 늘리는 것은 '공용 모양'의 셋(환자 구독 키, 날짜 기록의 `r:`·`n:`, 횟수 항목 셋)뿐이다. 그 밖의 저장이 필요해 보이면 멈추고 보고한다.
- `watchId`, `writeToken`, `watchKey`, `subId`, 구독 `endpoint`, `p256dh`, `auth`, 날짜, 시각을 `console`, 오류 메시지, URL 경로·쿼리, 알림 `data`, 서버 로그에 싣지 않는다. 식별 값은 요청 본문으로만 보낸다. 기기 레코드 `patientPush`에는 `endpoint` 원문, 두 키, 쓰기 토큰을 두지 않는다(토큰은 `guardianWatch`에만 있다).
- 서버 로그는 `logWatch`(`buildWatchLogEntry`)만 쓴다. 새 경로 이름은 `WATCH_ROUTE`에 더한다.
- 운영 스위치(`SAFEHOUR_SERVER_PUSH`)는 꺼진 채 둔다. 미리보기·운영 환경변수를 건드리지 않는다.
- `public/sw.js`를 고치면 `SW_VERSION`을 올린다. `sw.js`의 `NOTIFICATION_PATHS`는 `lib/notify/device.js`의 `NOTIFICATION_CLICK_PATHS`와 같아야 한다(둘 다 `/today`를 이미 담고 있어 바꾸지 않는다).
- 시계, `fetch`, 타이머, `navigator`, `Notification`, `crypto.subtle`, Web Locks는 주입한다. 서버 날짜는 `kstToday`, 서버 시각은 `kstInstantMs`, 클라이언트는 `src/stay/time.js` 도우미(`kstInstantMs`, `isDateString`, `isClockTime`)와 `kstClock(nowMs).date`로만 계산한다. 오프셋 없는 문자열을 `new Date()`로 읽지 않는다.
- 단위 테스트는 시간대와 무관해야 하고(`TZ=America/New_York npm test`) Node 18에서 멈추지 않아야 한다(`/opt/homebrew/opt/node@18/bin/node --test <파일>`). 외부 호출 0건. 서버 시험은 `test/watch-fixtures.js`(`testCtx`, `fixedClock`, `IDS`, `subscriptionFixture`, `recordingScheduler`, `recordingPush`, `watchRouteEnv`, `WATCH_CRON_SECRET`)를 쓴다.
- 모듈 경계: 클라이언트 코드(`components/`, `app/`의 화면, `lib/store/`, `lib/notify/`, `src/guardian/`)는 `lib/server/`, `src/auth/`, `src/push/`를 불러오지 않는다. `lib/store/`는 `lib/notify/`·`lib/trip/`을 불러오지 않는다. `lib/notify/`는 `components/`를 불러오지 않는다. `lib/server/` 아래에서 i18n을 불러오는 곳은 지금처럼 `lib/server/watch/text.js` 하나다.
- `node --test`가 읽는 모듈은 상대 경로로 불러온다(`@/` 별칭 금지). 새 테스트 파일은 `test/` 바로 아래 `*.test.js`다.
- 요청 본문 허용 목록은 클라이언트(`src/guardian/pushRequests.js`)와 서버(`lib/server/watch/requests.js`) 양쪽에 같게 둔다.
- 화면 테스트는 `npm run build` 뒤 빈 `E2E_PORT`에서 돈다(`next start`는 있는 `.next`를 쓴다). 다른 세션의 서버를 끄지 않는다. `/api/push/config`, `/api/watch*`는 `page.route`로, Push API는 초기화 스크립트로 대신한다.
- 범위 밖: 알림 동작 버튼과 서비스 워커 IndexedDB(운영자 결정 1), `pushsubscriptionchange` 처리기, 운영 켜기와 실기기 확인(A-4). "서버에 데이터베이스가 없고" 문장과 화면의 약속 문구는 그대로 둔다.
- 기존 시험이 새 결정과 부딪히면 의도적으로 고치고 이유를 커밋 메시지에 적는다. 조용히 지우거나 건너뛰지 않는다.
- 각 작업은 독립 검토(code-reviewer, 그 작업의 diff만)를 통과해야 다음 작업으로 넘어간다. 중요 지적이 남으면 고치고 다시 검토한다.
- 커밋 메시지 끝: 빈 줄 하나 다음 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- 각 작업의 마지막 확인: `npm run lint && npm test`.

## 설계서와 다르게 정한 것과 정한 값 (이 계획이 정본, Task 9에서 설계서에 옮긴다)

[다르게]는 설계서 본문과 다른 것, [정한 값]은 설계서가 열어 둔 것을 정한 것이다. [운영자 n]은 운영자가 정한 결정 번호다.

서버

1. [다르게][운영자 1] 알림 동작 버튼과 서비스 워커 IndexedDB를 두지 않는다. 설계서 3절 (d)는 동작 버튼 '돌아왔어요'를 누르면 워커가 `/api/watch/back`을 부른다고 했다. 이 계획은 알림을 누르면 `/today`를 열고, 환자가 이미 있는 경우 1·2 시트나 외출 카드의 '돌아왔어요'를 누른다. 이유: 워커가 쓰기 토큰을 읽으려면 IndexedDB에 사본을 둬야 하고 '내 정보 지우기'가 지울 기기 항목이 하나 더 는다. 아이폰 동작 버튼 지원도 확인 전이다.
2. [정한 값][운영자 2] 환자 구독은 보호자 구독과 같은 모양 `{ v: 1, subId, sealed }`(봉인 안에 `endpoint`, `p256dh`, `auth`, `lang`)이고 키는 `sh:<ns>:sp:<watchKey>`, 지켜보기 하나에 하나다. 다시 구독하면 덮어쓰고 이전 기기 알림(`DEVICE_CHANGED`)을 보내지 않는다(쓰기 토큰은 한 기기에만 있다). 봉인의 추가 인증 데이터는 `${watchKey}:patient`라 보호자 구독 값을 환자 키에 옮겨도 열리지 않는다. `subId`는 서버 안의 GONE 재확인에만 쓰고 응답에 싣지 않는다(해지는 쓰기 토큰으로 한다). 보관은 지켜보기와 같은 기한이다(`writeWatch`, `touchExpiry`가 함께 맞춘다).
3. [정한 값][운영자 2] 날짜 기록에 환자 표시 둘을 더한다: `r:<HH:MM>`(환자 예약 메시지 id), `n:<HH:MM>`(환자 보낼 권리 `'1'`, 보낸 뒤 `'s'`). 보호자 `a:`·`p:`·`k:`와 따로다. 마감이 목록에서 빠지면 `replaceDays`가 `r:`·`n:`도 지우고 `r:`의 메시지 id를 취소 목록에 넣는다.
4. [정한 값][운영자 2] 횟수 항목 셋: `remind`(지켜보기당 시간 10, 토큰이 맞은 구독 요청), `remindBad`(지켜보기당 시간 30, 토큰이 틀린 구독·해지 요청), `patientPush`(지켜보기당 하루 20, 환자에게 보낸 푸시). 보호자 `push`(하루 20)와 따로 센다.
5. [정한 값][운영자 3] `POST /api/watch/remind` 본문 `{ watchId, writeToken, subscription: { endpoint, keys: { p256dh, auth } }, lang }`, 응답 `{ ok: true }`. 세션을 보지 않고 쓰기 토큰으로 인증한다(`session: 'none'`, 보기 전용 기기에서도 서버는 받는다). 토큰이 틀리거나 `watchId`가 없으면 같은 404 `SAFEHOUR_WATCH_NOT_FOUND`이고 `remindBad`를 센다(`rejectUnauthorized`). 스위치가 꺼져 있으면 503 `SAFEHOUR_SERVER_PUSH_OFF`. `DELETE /api/watch/remind` 본문 `{ watchId, writeToken }`, 응답 `{ ok: true }`(환자 구독이 없어도 성공). 스위치와 무관하게 동작하고(`deleteRoute`), 토큰이 맞으면 횟수 제한이 없다(틀린 토큰만 `remindBad`).
6. [정한 값][운영자 3] 지우기: `DELETE /api/watch`와 `{ all: true }`(기기의 내 정보 지우기, 설정의 서버에 남은 내 정보 지우기)는 `deleteWatchData`가 환자 구독과 환자 예약(`r:` 메시지 취소)까지 지운다. 기기의 '내 정보 지우기'는 이미 있는 `{ watchId, writeToken }` 대기로 이 길을 탄다. 그래서 `pendingServerDelete`에 새 종류를 두지 않는다.
7. [다르게] 다시 등록(같은 `watchId`에 새 토큰, `registerWatch`의 덮어쓰기 길)은 같은 exec에서 환자 구독을 지운다. 보호자 구독은 지금처럼 그대로 둔다(A-3 정한 값 10). 이유: 환자 구독은 옛 토큰을 가진 기기의 것이다. 남기면 지켜보기를 잃은 기기가 '돌아왔어요'를 누를 수 없는 마감 알림을 계속 받는다. 기기 쪽도 같은 규칙으로 기록을 지운다(19번).
8. [정한 값][운영자 4] 예약: 환자 구독이 있을 때만 건다. (지켜보기, 날짜, 마감) 하나에 하나, 보낼 시각은 마감 시각 자체(`patientFireAtMs`), 예약 본문은 `{ k, d, t, r: 'p' }`(보호자 본문 `{ k, d, t }`는 그대로). 마감 올리기(`putDeadlines`: 오늘·내일), 하루 1회 예약(`armIndexedDates`: 어제·오늘·내일), 환자 구독 뒤 다시 걸기(어제·오늘, 보호자 구독과 같은 날짜)가 모두 환자 예약도 건다. 날마다 보호자 마감을 먼저 걸고 그다음 환자 마감을 건다. `arm`과 `armFail`은 함께 세고 `armFailed`·`failed`에도 함께 든다. 건너뛰는 규칙은 보호자와 같다(그날 함께 있음, 이미 걸림 `r:`, 보냄이나 보내는 중 `n:`, 늦은 한도 지남). 중복 제거 id와 푸시 Topic은 역할을 넣어 만들어 같은 마감의 보호자 것과 다르다. 일찍 온 예약은 `SKIP_EARLY`이고 다시 부르게 한다.
9. [정한 값][운영자 4, 5] 실행: `processDue`에 역할 값을 더한다. 환자 줄은 보호자 판정표와 같은 순서, 같은 걸림 지움 규칙이고 바뀌는 것은 넷이다: 일찍 온 예약 기준이 `마감 - 30초`, 구독 없음은 환자 구독 키를 본다, 권리와 표시는 `n:`·`r:`, 보낸 뒤 복귀 확인 알림(`pushConfirmedOnce`)을 보내지 않는다. 보낼 조건은 운영자 결정 5 그대로다: 스위치 켜짐, 지켜보기와 환자 구독이 있음, 시각이 아직 마감 목록에 있음, 확인 없음, 그날 함께 있음 아님, 지금 < 마감 + `returnPassedGraceMin`(60분). 보낼 권리는 `HSETNX n:` 하나로 한 번만 얻는다. 기록 경로는 `watch.due.patient`다.
10. [정한 값][운영자 6] 문구 `notifications.serverPatientReminder`(safety 블록, ja·zh 검수 전):
    - ko: `복귀 마감 {time}이에요. 돌아왔다면 앱을 열어 '돌아왔어요'를 눌러 주세요`
    - en: `It's your {time} return time. If you're back, open the app and tap “I’m back”`
    - ja: `戻り期限の{time}です。戻っていたらアプリを開いて「戻りました」を押してください`
    - zh: `现在是{time}返回截止时间。如果已返回，请打开应用并点按“我已返回”`
    버튼 이름은 `return.back`의 네 언어와 같다. 제목은 `NOTIFY_TITLE_KEY`. 본문은 `{ title, body, url: '/today', tag: 'sh-back-<날짜>-<HH:MM>' }`. 언어는 `safetyPair(lang, reviewed).primary`(검수 스위치가 꺼진 ja·zh는 영어).

기기

11. [정한 값][운영자 7] 항목 자리: 설정의 '서버 알림' 절(`ServerPushSection`, A-2) 안, 상태 줄 아래. 이름 '앱이 닫혀 있어도 마감 알림 받기'. 보이는 조건: `config.enabled`가 참이고 지켜보기가 `ON`. 이 계정에 환자 기록이 있으면 `config.enabled`가 거짓이어도 보인다(`PAUSED` 줄과 끄기만, A-3 정한 값 12와 같다). 동의 화면(`GuardianCreate`)에는 두지 않는다. 이유: 링크를 만든 뒤에도 켜고 끌 수 있어야 하고, 동의 화면은 한 번 지나가는 흐름이다.
12. [정한 값][운영자 7] 켜기는 누름 안에서만 시작한다. 권한 요청을 첫 `await` 전에 시작하고(`permissionGate`, `turnOnDeviceNotifications`), 켜면 기기 알림 스위치(`prefs.notifications`)도 켠다(A-3 정한 값 2). 기기 알림 스위치를 끄거나 권한을 잃으면 다시 맞추기가 환자 마감 알림도 끈다. 켜기와 끄기는 쓰기 가능할 때만 누를 수 있다(보기 전용 예외를 늘리지 않는다).
13. [정한 값][운영자 7] 실행기는 나누지 않고 A-3 실행기(`createGuardianPush`)를 넓힌다. 이유: 브라우저 구독은 기기에 하나라 보호자 구독(여러 계정)과 환자 구독이 같은 `PushSubscription`을 쓴다. 둘로 나누면 같은 브라우저 구독을 두 줄이 따로 고르고 지우며, 마지막 사용자 판단, 다시 맞추기, Web Lock(`safehour-guardian-push`), 설정 기억, 서비스 워커 준비 확인을 두 벌 두게 되고 두 실행기 사이의 경합을 새로 막아야 한다. 넓히는 것은 새 동작 셋(`turnOnPatient`, `turnOffPatient`, `getPatientState`)과 다시 맞추기의 환자 단계, 그리고 브라우저 구독을 고르고 지우는 판단 세 곳(14번)이다.
14. [정한 값][운영자 7] 브라우저 구독의 마지막 사용자 판단(`deviceHasSubs`), 구독 고르기의 `ownMatch`(`chooseSubscription`), 다른 계정 확인(`guardianPushElsewhere`)이 켜진 환자 기록(`pendingOff`가 거짓)을 센다. 그래서 환자 마감 알림만 켜진 기기에서 보호자 구독을 끄거나, 보호자 구독이 있는 기기에서 환자 마감 알림을 꺼도 브라우저 구독이 남는다.
15. [다르게] `guardianPushElsewhere()`의 뜻을 넓힌다: 다른 계정 이름공간에 보호자 구독 또는 켜진 환자 기록이 있는가. 이름은 그대로 둔다. 이유: 부르는 곳 셋(`deviceHasSubs`, `sharedWithOtherAccount`, `chooseSubscription`)이 모두 '이 브라우저 구독을 다른 계정이 쓰는가'를 묻는다. 이름을 바꾸면 A-3 시험·문서를 함께 고쳐야 해 diff만 커진다.
16. [정한 값][운영자 1] 기기 기록은 계정 레코드 `patientPush` 하나: `{ watchId, lang, endpointHash, vapidKey, pendingOff }`. `endpointHash`·`vapidKey`의 형식은 `guardianPush`의 같은 필드와 같다. 쓰기(`writePatientPush`)는 쓰기 가능할 때만이고, `null`이 아닌 기록은 같은 계정의 `guardianWatch`가 `ON`이고 `watchId`가 같을 때만 쓴다.
17. [정한 값] 끄기: 기록을 `pendingOff: true`로 쓰고(마지막 사용자 판단에서 빠진다), 이 기기의 마지막 사용자였으면 브라우저 구독을 지운 뒤 `DELETE /api/watch/remind`를 `guardianWatch`의 토큰으로 보낸다. 200·404·400이면 기록을 지우고 `OFF_DONE`, 그 밖은 기록을 남겨 `OFF_PENDING`. 남은 해지는 다시 맞추기(쓰기 가능할 때)가 다시 보낸다. 이유: `pendingServerDelete`를 넓히지 않아도 된다(운영자 결정 1). 지켜보기를 지우는 길은 `DELETE /api/watch`가 환자 구독까지 지우고(6번), 마지막 사용자였으면 지운 브라우저 구독에 다음 푸시가 410을 받아 서버가 환자 구독을 지운다.
    - 전체 검토 반영(2026-11-24): 400은 서버가 지운 것이 아니라 기록만 지우고 새 결과 `OFF_LOCAL`(이 휴대폰에서만 끔)이다. `OFF_DONE`은 200·404뿐이다. 지금 유효한 것은 `docs/contracts.md` '환자 마감 알림 클라이언트가 지키는 것'이다.
18. [정한 값] 다시 맞추기의 환자 단계(`planPatientReconcile`, 설정·브라우저를 읽기 전에 정하는 것과 읽은 뒤 정하는 것으로 나눈다): 끄는 중이면 해지를 다시 보낸다(스위치와 무관). 기기 알림 스위치가 꺼졌거나 권한이 `granted`가 아니면 끈다(권한을 잃었으면 `PERMISSION_LOST`를 한 번 보인다). 설정이 켜져 있고 브라우저 구독의 해시가 기록과 다르거나(키는 같음) 언어가 바뀌었으면 같은 브라우저 구독으로 다시 `POST`한다(앱 실행당 계정마다 한 번). 키가 다르거나 브라우저 구독이 없으면 `renewNeeded`이고 저절로 구독하지 않는다. '다시 켜기'(`renew`)는 환자 기록도 다시 `POST`한다. 보호자 구독이 하나도 없어도 환자 단계는 돈다(지금 `reconcileOnce`는 보호자 구독이 없으면 일찍 끝난다. 그 자리를 고친다).
19. [정한 값] 기기의 환자 기록이 지워지는 때: (a) 지켜보기를 지우는 다섯 길(끄기 `retireGuardianWatch`, 체류 삭제, 민감정보 동의 철회는 `retireWatchOf`를 거치고, 내 정보 지우기와 출국 7일 뒤 자동 삭제는 계정 데이터를 통째로 지운다), (b) `writeGuardianWatch`가 `null`이거나, `watchId`나 `writeToken`이 다르거나, 상태가 `ON`이 아닌 레코드를 쓸 때(갈아 끼움, 7번과 같은 규칙). 저장소 안에서 같은 동기 구간에 지운다. 서버 해지를 따로 보내지 않는다((a)는 `DELETE /api/watch`가, (b)는 서버의 다시 등록이 지운다). 브라우저 구독도 지우지 않는다(그 주소로 오는 푸시가 없고, 다음 켜기의 구독 고르기가 정리한다).
20. [정한 값][운영자 6] 알림 칸 태그: 환자 푸시는 `sh-back-<날짜>-<HH:MM>`. 기기 `RETURN_PASSED`도 같은 태그(`backNotificationTag`)로 내되, 이 계정에 켜진 환자 기록이 있고 그 `watchId`가 `ON`인 지켜보기와 같을 때만이다(`sharedBackTag`). 그때 같은 태그 알림이 떠 있으면 기기 알림을 내지 않는다(A-3 R4와 같은 방식, `TAG_CHECK_TIMEOUT_MS`). 서비스 워커는 `sh-back-` 태그에 `renotify`를 싣지 않는다(`sh-watch-` 태그는 지금처럼 싣는다). 이유: 마감 시각에 두 알림이 거의 함께 온다. 기기 알림이 먼저 떴으면 푸시는 소리 없이 문구만 바꾸고, 푸시가 먼저면 기기 알림이 건너뛴다. 어느 쪽이든 알림 칸 한 줄, 울림 한 번이다.
21. [정한 값] 결과 값은 A-3 `PUSH_RESULT`를 그대로 쓴다(새 값 없음). 환자 쪽에서 나오는 것: `ON`, `DENIED`, `UNSUPPORTED`, `SW_NOT_READY`, `FAILED`, `RATE_LIMITED`, `OFF`, `GONE`(404: 이 기기의 토큰이 서버에 없다), `UNAVAILABLE`, `NETWORK`, `READ_ONLY`, `OFF_DONE`, `OFF_PENDING`, `PERMISSION_LOST`. `GONE`은 기록을 쓰지 않고 결과 줄만 보인다(지켜보기 상태를 `REPLACED`로 바꾸는 것은 A-2 동기화가 맡는다). 보호자 `failureOf`는 404에서 보호자 `gone`을 쓰므로 환자 쪽은 쓰지 않는다.
    - 전체 검토 반영(2026-11-24): 새 값 `PUSH_RESULT.OFF_LOCAL`(해지가 400이라 이 휴대폰에서만 끔)이 생겼다. 환자 쪽에서만 나오고 보호자 결과 표와 보호자 화면에는 없다.
22. [정한 값][운영자 7] 아이폰 안내: A-3 지원 판별(`pushSupport`, `PUSH_SUPPORT`)을 그대로 쓴다. Safari 탭이면 A-3 단계 1~3(`guardian.pushIosStep1`~`guardian.pushIosStep3`) 뒤에 환자용 넷째 단계 `settings.patientPushIosStep4`("홈 화면 앱은 Safari와 저장 공간이 따로라, 체류와 서버 알림을 홈 화면 앱에서 다시 설정한 뒤 이 항목을 켜세요")를 보인다. 옛 iOS는 A-3의 업데이트 안내 줄을 그대로 쓴다.
23. [정한 값] 동의 줄: 항목 아래에 늘 보관 줄 `settings.patientPushStored`("이 휴대폰의 알림 주소를 SafeHour 서버에 보관합니다. 이 알림이나 서버 알림을 끄면, 또는 출국 7일 뒤 지워집니다.")와 법률 검토 전 안내 줄(`conditions.consentLegalReview`), 도착 비보장 줄 `settings.patientPushNoGuarantee`("알림은 늦거나 오지 않을 수 있어요. 복귀 마감 시각은 직접 챙겨 주세요.")를 보인다(설계서 5.5와 같은 방식, 배지 없음).

## 알고 남기는 틈 (Task 9에서 engineering-notes와 설계서로 옮긴다)

1. 확인을 되돌려도 환자 알림이 다시 나가지 않을 수 있다. 되돌리기는 보호자 보낼 시각 - 30초(마감 + 9분 30초)까지 되지만, 환자 예약은 마감 시각에 확인됨을 보고 끝난다. 되돌린 뒤에는 기기 알림(앱이 열려 있을 때)과 보호자 푸시가 남는다.
2. 알림을 눌러(알림 칸에서 닫힘) 앱을 열면 같은 마감의 기기 늦은 알림이 한 번 더 울릴 수 있다. R4는 떠 있는 알림만 본다(A-3과 같은 틈). A-4에서 보호자 쪽 겹침과 함께 묻는다.
3. 끄기 해지가 서버에 닿기 전에는 알림이 올 수 있다(`OFF_PENDING` 줄로 알린다). 이 기기의 마지막 사용자였으면 브라우저 구독을 지워 다음 푸시에서 서버가 환자 구독을 지운다.
4. 계정을 바꾸면 앞 계정의 환자 알림은 계속 온다(앞 계정의 지켜보기가 살아 있다). 앞 계정으로 돌아와 끄거나 지켜보기를 끄면 멈춘다.
5. 한 기기의 두 계정이 같은 날 같은 분 마감에 환자 알림을 켜면 태그가 같아 알림 칸에서 갈아 끼운다(A-3 보호자 태그와 같은 한계, `sharedBackTag`는 지금 계정만 본다).
6. 예약 상한 공유, 아이폰 저장 공간 분리: '운영자에게 보고할 것' 아래 두 줄과 같다. 아이폰 홈 화면 앱이 `renotify` 없는 같은 태그 알림을 소리 없이 갈아 끼우는지도 A-4 실기기에서 본다.
7. 구독 주소가 바뀌어도 앱을 열기 전에는 다시 `POST`하지 않는다(`pushsubscriptionchange` 처리기 없음, A-3과 같다).
8. 환자 알림은 마감 30초 전부터 도착할 수 있다(`serverPushEarlyToleranceSec`). 문구가 "마감 {time}이에요"라 뜻은 맞는다.

## 공용 모양

서버 저장(이름공간 `ns`는 지금처럼 `redisKeys(ns)`가 정한다)

| 무엇 | 키·필드 | 값 |
| --- | --- | --- |
| 환자 구독 | `sh:<ns>:sp:<watchKey>` | `{ v: 1, subId, sealed }`, 봉인 aad `${watchKey}:patient`, 만료는 지켜보기와 같다 |
| 환자 예약 | 날짜 기록 `r:<HH:MM>` | 예약 메시지 id |
| 환자 보냄 | 날짜 기록 `n:<HH:MM>` | `'1'` 보내는 중, `'s'` 보냄 |
| 횟수 | `remind` 10/시간, `remindBad` 30/시간, `patientPush` 20/일 | 지켜보기 단위(`watchKey`) |

예약 본문: 보호자 `{ k, d, t }`(그대로), 환자 `{ k, d, t, r: 'p' }`. `r`은 없거나 `'p'`만 받는다.

요청

| 경로 | 본문 | 응답 | 인증 | 스위치 꺼짐 |
| --- | --- | --- | --- | --- |
| `POST /api/watch/remind` | `{ watchId, writeToken, subscription: { endpoint, keys: { p256dh, auth } }, lang }` | `{ ok: true }` | 쓰기 토큰 | 503 |
| `DELETE /api/watch/remind` | `{ watchId, writeToken }` | `{ ok: true }` | 쓰기 토큰 | 동작 |

`subscription`과 `lang` 규칙은 `POST /api/watch/subscribe`와 같다(`https:`, 2048자 이하, 알려진 푸시 서비스, `p256dh` 65바이트·첫 바이트 `0x04`, `auth` 16바이트, `expirationTime` 버림, `lang`은 ko·en·ja·zh). 오류 코드는 지금 계약의 것을 쓴다(400 `SAFEHOUR_BAD_REQUEST`, 404 `SAFEHOUR_WATCH_NOT_FOUND`, 429 `SAFEHOUR_RATE_LIMITED`, 503 `SAFEHOUR_SERVER_PUSH_OFF`·`SAFEHOUR_SERVER_PUSH_UNAVAILABLE`).

기록 경로(`WATCH_ROUTE`): `REMIND: 'watch.remind'`, `UNREMIND: 'watch.unremind'`, `DUE_PATIENT: 'watch.due.patient'`.

기기 기록 `safehour.v2.<계정 키>.patientPush`: `{ watchId, lang, endpointHash, vapidKey, pendingOff }`.

푸시 본문(환자): `{ title, body, url: '/today', tag: 'sh-back-<YYYY-MM-DD>-<HH:MM>' }`.

## Review Focus

작업별 테스트만으로는 놓치기 쉬운 입력 다섯 가지다. 각 줄 끝의 작업이 그 고정 테스트를 갖는다.

1. 같은 마감에 보호자와 환자 예약이 함께 걸린 날. 보호자 줄과 환자 줄이 서로의 표시(`a:`·`p:`·`k:`와 `r:`·`n:`)를 건드리면 한쪽 알림이 사라지거나 두 번 나간다. 역할 없이 부른 `processDue`의 결과는 한 줄도 바뀌지 않아야 한다. 고정 테스트: 'processDue 환자 보냄은 보호자 p: 와 k: 를 건드리지 않는다', 'processDue 환자: 보낸 뒤 확인이 들어와도 보호자 복귀 확인 알림을 보내지 않는다', '보호자와 환자 예약은 같은 arm 횟수를 함께 쓰고 보호자를 먼저 건다'. 보호자 판정표의 기존 시험은 고치지 않고 통과해야 한다. (Task 2)
2. 쓰기 토큰 경로에 틀린 토큰, 없는 `watchId`, 지워진 지켜보기가 오는 경우와 스위치가 꺼진 배포. 셋이 같은 404여야 하고(지켜보기가 있는지 드러나지 않게) `remindBad`만 세며, 스위치가 꺼져도 해지는 된다. 갈아 끼움 뒤 옛 기기 구독이 남지 않아야 한다. 고정 테스트: '환자 구독: 틀린 토큰과 없는 watchId 는 같은 NOT_FOUND 이고 remindBad 를 센다', '스위치가 꺼져 있어도 DELETE /api/watch, DELETE /api/watch/subscribe, DELETE /api/watch/remind 는 동작한다', '다시 등록(같은 watchId, 새 토큰)은 환자 구독을 지우고 보호자 구독은 남긴다'. (Task 3)
3. 브라우저 구독 하나를 보호자 구독(이 계정과 다른 계정)과 환자 기록이 나눠 쓰는 기기. 마지막 사용자가 끌 때만 `unsubscribe()`하고, 환자 켜기는 보호자 구독이 쓰는 구독을 다시 쓴다(subscribe 0회). 끄는 중인 환자 기록은 사용자에서 빠진다. 고정 테스트: 'turnOffPatient: 보호자 구독이 남아 있으면 브라우저 구독을 지우지 않는다', '보호자 구독 끄기: 환자 마감 알림이 켜져 있으면 브라우저 구독을 지우지 않는다', 'turnOnPatient: 보호자 구독이 쓰는 브라우저 구독을 그대로 다시 쓴다(subscribe 0회)', 'guardianPushElsewhere 는 다른 계정의 켜진 patientPush 도 세고 끄는 중인 것은 세지 않는다'. (Task 4, Task 6)
4. 앱이 열린 채 18:00 마감을 맞는 환자. 기기 `RETURN_PASSED`와 서버 푸시가 몇 초 사이로 온다. 같은 `sh-back` 태그라 기기 알림이 먼저면 푸시는 `renotify` 없이 갈아 끼우고, 푸시가 먼저면 기기 알림이 건너뛴다. 환자 기록이 없으면 기기 알림은 예전처럼 예약 id 태그이고 떠 있는지 묻지 않는다. 고정 테스트: 'backNotificationTag 는 서버 pushPayload(PATIENT_REMINDER) 의 tag 와 같다', 'sh-back 태그는 싣되 renotify 는 싣지 않는다', 'RETURN_PASSED 는 sharedBackTag 가 참일 때만 sh-back 태그로 내고, 같은 태그가 떠 있으면 내지 않는다'. (Task 2, Task 5)
5. 지켜보기 수명과 기기 기록이 어긋나는 순간: 설정에서 서버 알림 끄기, 동의 철회, 갈아 끼움(다른 기기가 다시 등록), 내 정보 지우기. 기기 `patientPush`가 같은 동기 구간에 지워지고 서버도 환자 구독·예약을 지워야, 켜짐으로 보이는데 오지 않거나 꺼짐으로 보이는데 오는 상태가 남지 않는다. 고정 테스트: '지켜보기를 지우는 길 다섯이 모두 patientPush 를 지우고 서버 삭제 대기에는 { watchId, writeToken } 하나만 남긴다', 'writeGuardianWatch 가 토큰을 바꾸거나 REPLACED 로 쓰면 patientPush 를 지우고, 같은 토큰으로 다시 쓰면 남긴다', 'deleteWatch 와 deleteOwnedWatches 는 환자 구독을 지우고 r: 예약을 취소한다', 화면 시험 '설정에서 서버 알림을 끄면 마감 알림 항목이 사라지고 DELETE /api/watch 하나만 간다'. (Task 3, Task 4, Task 8)

## 파일 구조

| 파일 | 할 일 | 작업 |
| --- | --- | --- |
| `lib/server/watch/keys.js` | `redisKeys(ns).patientSub`, `dedupIdOf`·`topicOf`의 `role` | 1 |
| `lib/server/watch/records.js` | `SUB_ROLE`, `DAY_FIELD.patientArmed`·`patientPushed`, `dayFromFlat`, 구독 읽기·쓰기·지우기의 `role`, `patientSubExists`, `replaceDays`, `writeWatch`의 `dropPatientSub`, `touchExpiry`, `deleteWatchData` | 1 |
| `lib/server/watch/limits.js` | `remind`, `remindBad`, `patientPush` | 1 |
| `lib/server/watch/arm.js` | `patientFireAtMs`, `armDay`의 환자 단계, `armPending`·`armIndexedDates`가 환자 구독을 읽음 | 2 |
| `lib/server/watch/due.js` | `processDue`의 `role` | 2 |
| `lib/server/watch/notify.js` | `pushToPatient` | 2 |
| `lib/server/watch/text.js` | `PUSH_KIND.PATIENT_REMINDER`, url·tag | 2 |
| `src/i18n/messages/notifications.js` | `notifications.serverPatientReminder`(safety) | 2 |
| `lib/server/watch/requests.js` | `normalizeRemind`, `normalizeUnremind`, `normalizeDue`의 `r` | 3 |
| `lib/server/watch/patient.js` | `subscribePatient`, `unsubscribePatient`, `registerWatch` 다시 등록이 환자 구독을 지움 | 3 |
| `lib/server/watch/handlers.js` | `remind`, `unremind`, `due`의 기록 경로 | 3 |
| `lib/server/watch/log.js` | `WATCH_ROUTE` 셋 | 3 |
| `app/api/watch/remind/route.js` (새 파일) | `POST`, `DELETE` | 3 |
| `src/guardian/pushRequests.js` | `PUSH_PATHS.remind`, `remindRequest`, `unremindRequest` | 3 |
| `lib/store/keys.js`, `lib/store/patientPush.js` (새 파일), `lib/store/store.js`, `lib/store/index.js` | `RECORD.patientPush`, `normalizePatientPush`, `readPatientPush`, `writePatientPush`, 지우는 길, `guardianPushElsewhere` | 4 |
| `public/sw.js` | `PUSH_TAG_RE`, `renotify` 조건, `SW_VERSION` | 5 |
| `lib/notify/device.js`, `lib/notify/runtime.js` | `backNotificationTag`, `notificationTagOf`, `deliverToDevice`의 `sharedBackTag`, `deliverOptions` | 5 |
| `lib/notify/guardianPushPlan.js`, `lib/notify/guardianPush.js`, `lib/notify/useGuardianPush.js`, `lib/notify/index.js` | `planPatientReconcile`, 실행기 넓히기, `usePatientPush` | 6 |
| `components/settings/patientPushView.js` (새 파일), `components/settings/PatientPushItem.js` (새 파일), `components/settings/ServerPushSection.js`, `src/i18n/messages/settings.js`, `app/styles/settings.css` | 항목과 문구 | 7 |
| `e2e/helpers.js`, `e2e/guardian-push.spec.js`, `e2e/patient-push.spec.js` (새 파일) | Push API 대신 스크립트 옮기기, 화면 시험 | 8 |
| 문서 | Task 9 목록 | 9 |

---

### Task 1: 서버 기록: 환자 구독 키, 날짜 표시 둘, 횟수 항목 셋

**Files:**
- Modify: `lib/server/watch/keys.js`, `lib/server/watch/records.js`, `lib/server/watch/limits.js`
- Test: `test/watch-keys.test.js`, `test/watch-records.test.js`

**Interfaces:**
- Consumes: `redisKeys`, `hmac`의 `CONTEXT`(keys.js 안), `sealJson`·`openJson`(`lib/server/watch/seal.js`), `ctx.kv.exec`, `ctx.sealKeys`, `watchExpiryUnix`, `kstToday`, `DEFAULTS.stay.maxNights`
- Produces:
  - `redisKeys(ns).patientSub(wk)`: `sh:<ns>:sp:<wk>`
  - `dedupIdOf({ watchKey, date, time, role })`, `topicOf({ watchKey, date, time, role })`: `role`이 없거나 `'guardian'`이면 지금과 같은 값, `'patient'`면 새 맥락(`'dedup-patient/v1'`, `'topic-patient/v1'`)으로 만든 다른 값. 길이는 지금과 같다(43자, 32자).
  - `SUB_ROLE = Object.freeze({ GUARDIAN: 'guardian', PATIENT: 'patient' })` (records.js)
  - `DAY_FIELD.patientArmed(t)`: `` `r:${t}` ``, `DAY_FIELD.patientPushed(t)`: `` `n:${t}` ``
  - `dayFromFlat`(내부)과 `readDay`·`readDays` 결과에 `patientArmed`, `patientPushed`, `patientClaimed`를 더한다. 모양은 `armed`, `pushed`, `claimed`와 같다.
  - `readSub(ctx, watchKey, { role } = {})`, `writeSub(ctx, watchKey, sub, expiresOn, { role } = {})`, `deleteSub(ctx, watchKey, { role } = {})`: `role` 기본값 `SUB_ROLE.GUARDIAN`. 환자는 키 `patientSub`, aad `${watchKey}:patient`.
  - `patientSubExists(ctx, watchKey): Promise<boolean>`(`EXISTS` 한 번)
  - `clearArmedAndReadSubExists(ctx, watchKey, date, time, { alsoPushed, role })`, `clearArmedAndReadDay(ctx, watchKey, date, time, { alsoPushed, role })`, `markSentAndReadDay(ctx, watchKey, date, time, { role } = {})`: 환자는 `r:`·`n:`과 환자 구독 키를 쓴다.
  - `writeWatch(ctx, watchKey, record, { onlyIfAbsent, dropPatientSub })`: `dropPatientSub`이 참이면 같은 exec에서 `DEL patientSub`. 덮어쓰기 exec의 `EXPIREAT`은 환자 구독 키에도 건다.
  - `touchExpiry`는 환자 구독 키의 만료도 맞춘다. `replaceDays`는 빠진 시각의 `r:`·`n:`을 지우고 `r:` 메시지 id를 돌려주는 목록에 넣는다. `deleteWatchData`는 환자 구독 키를 지우고 `r:` 메시지 id를 `messageIds`에 넣는다.
  - `WATCH_LIMITS.remind = { limit: 10, windowSec: 3600 }`, `remindBad = { limit: 30, windowSec: 3600 }`, `patientPush = { limit: 20, windowSec: 86400 }`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/watch-keys.test.js
test('patientSub 키는 sh:<ns>:sp:<wk> 이고 watch·sub·day·owner·index·rate 키와 겹치지 않는다', () => {});
test('dedupIdOf·topicOf: role 없이 부른 값은 바꾸기 전 고정값과 같고 patient 는 다르며 길이가 같다', () => {});

// test/watch-records.test.js
test('DAY_FIELD 이름', () => {}); // 기존 시험에 r:, n: 단언을 더한다
test('환자 구독은 보호자 구독과 다른 키에 봉인하고, 보호자 키의 봉인 값을 환자 키에 옮기면 readSub(role patient) 가 null 이다', async () => {});
test('writeSub role patient 는 보호자 구독을 건드리지 않고, deleteSub role patient 는 환자 구독만 지운다', async () => {});
test('patientSubExists 는 환자 구독 키만 본다', async () => {});
test('replaceDays: 빠진 시각의 r:·n: 를 지우고 r: 메시지 id 도 돌려준다', async () => {});
test('replaceDays: 같은 목록을 다시 올리면 r:·n: 가 그대로다', async () => {});
test('touchExpiry 는 환자 구독 키의 만료도 맞춘다', async () => {});
test('writeWatch dropPatientSub 는 같은 exec 에서 환자 구독을 지우고 보호자 구독은 남긴다', async () => {});
test('deleteWatchData 는 환자 구독을 지우고 r: 메시지 id 를 돌려준다', async () => {});
test('clearArmedAndReadSubExists role patient 는 r: 를 지우고 환자 구독 키를 읽으며 a: 는 그대로다', async () => {});
test('markSentAndReadDay role patient 는 n: 를 s 로 바꾸고 p: 는 그대로다', async () => {});
test('readDay 는 r:·n: 를 patientArmed·patientPushed·patientClaimed 로 나눠 읽는다', async () => {});
```

- [ ] **Step 2: 실패 확인.** `node --test test/watch-keys.test.js test/watch-records.test.js` (새 시험이 실패한다)
- [ ] **Step 3: 구현한다.** 역할마다 다른 것(키, aad, 예약·보냄 필드)은 records.js 안의 작은 표 하나에 두고 함수들이 그 표를 읽는다. 보호자 기본값 경로의 Redis 명령은 바뀌지 않아야 한다(기존 시험이 명령 배열을 단언하면 그대로 통과).
- [ ] **Step 4: 통과 확인.** `node --test test/watch-keys.test.js test/watch-records.test.js`, `/opt/homebrew/opt/node@18/bin/node --test test/watch-records.test.js`, `npm run lint && npm test`
- [ ] **Step 5: 독립 검토.** 보호자 경로 명령이 그대로인지, 환자 봉인 aad가 다른지, 새 키가 `deleteWatchData`·`touchExpiry`·`writeWatch` 세 곳에 모두 들었는지 본다.
- [ ] **Step 6: 커밋한다.**

```
feat(watch): 환자 구독 기록, 환자 마감 알림 표시(r:, n:), 횟수 항목 셋

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 2: 서버 예약, 실행, 문구

**Files:**
- Modify: `lib/server/watch/arm.js`, `lib/server/watch/due.js`, `lib/server/watch/notify.js`, `lib/server/watch/text.js`, `src/i18n/messages/notifications.js`
- Create: `test/watch-patient-push.test.js`
- Test: `test/watch-outbound.test.js`(문구), 기존 `test/watch-guardian.test.js`, `test/watch-patient.test.js`는 고치지 않고 통과

**Interfaces:**
- Consumes: Task 1 전부, `EARLY_TOLERANCE_MS`, `fireAtMs`, `lateLimitMs`, `peekRate`·`countRate`·`hitRate`, `ctx.scheduler`, `pushToSubscription`의 보내기 몸통(`sendOnce`), `safetyPair`, `translate`, `NOTIFY_TITLE_KEY`, `kstInstantMs`
- Produces:
  - `patientFireAtMs(date, time): number` = `kstInstantMs(date, time)`
  - `armPending(ctx, watchKey, dates): { armed, failed }`와 `armIndexedDates(ctx, dates): { watches, armed, failed, partial? }`의 셈에 환자 예약이 함께 든다(모양은 그대로).
  - 환자 예약 본문 `{ k, d, t, r: 'p' }`, 지연 기준 `patientFireAtMs`, 중복 제거 id `dedupIdOf({ watchKey, date, time, role: 'patient' })` 뒤에 지금처럼 무작위 꼬리.
  - `processDue(ctx, { watchKey, date, time, role })`: `role` 기본값 `SUB_ROLE.GUARDIAN`. 결과 모양 `{ outcome, retry, statusClass? }`와 `DUE_OUTCOME` 값은 그대로.
  - `pushToPatient(ctx, watchKey, { date, time }): Promise<'SENT'|'NO_SUB'|'GONE'|'RETRY'|'CAPPED'|'REJECTED'>`(`pushToGuardian`과 같은 결과 값). 횟수 항목 `patientPush`, Topic `topicOf({ ..., role: 'patient' })`, 410·404면 `subId`를 다시 읽어 같을 때만 환자 구독을 지운다(다르면 `RETRY`).
  - `PUSH_KIND.PATIENT_REMINDER = 'PATIENT_REMINDER'`, `PUSH_TEXT_KEY[PATIENT_REMINDER] = 'notifications.serverPatientReminder'`. `pushPayload`은 이 종류에 `url: '/today'`, `tag: 'sh-back-<date>-<time>'`.

정한 값:
- `armDay`(내부)는 날짜마다 보호자 마감을 모두 본 뒤 환자 구독이 있을 때 환자 마감을 본다. 환자 구독이 있는지는 `armPending`·`armIndexedDates`가 지켜보기마다 `patientSubExists`로 한 번 읽어 넘긴다.
- 환자 줄의 건너뛰기: 그날 함께 있음, `r:` 있음, `n:`이 있음(보냄이나 보내는 중), `now >= lateLimitMs(date, time)`. 확인됨은 건너뛰지 않는다(보호자와 같다. 실행이 본다).
- `processDue` 환자 줄은 due.js 머리 주석의 판정표에 열 하나(환자)로 적는다. 다른 점은 '설계서와 다르게 정한 것' 9번 넷이다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/watch-patient-push.test.js (testCtx, recordingScheduler, recordingPush, subscriptionFixture)
test('환자 구독이 없으면 환자 예약을 걸지 않는다(보호자 예약만, 본문에 r 없음)', async () => {});
test('환자 구독이 있으면 마감 시각 자체에 본문 { k, d, t, r: "p" } 로 따로 건다', async () => {});
test('보호자와 환자 예약은 같은 arm 횟수를 함께 쓰고 보호자를 먼저 건다', async () => {});
test('환자 예약 실패는 armFail 로 세고 armPending 의 failed 에 함께 든다', async () => {});
test('하루 1회 예약(armIndexedDates)은 환자 구독이 있는 지켜보기에 환자 예약도 건다', async () => {});
test('마감 올리기(putDeadlines)의 armFailed 에 환자 예약 실패도 든다', async () => {});
test('함께 있음, 이미 건 r:, 보낸 n:, 늦은 한도 지남은 환자 예약을 걸지 않는다', async () => {});
test('환자 예약의 중복 제거 id 와 푸시 Topic 은 같은 마감의 보호자 것과 다르다', async () => {});
test('processDue 환자: 마감 30초 전보다 이르면 SKIP_EARLY 이고 다시 부르게 한다', async () => {});
test('processDue 환자: 확인됨, 함께 있음, 마감 + 60분 지남, 환자 구독 없음은 보내지 않는다', async () => {});
test('processDue 환자: 환자 구독 없음은 r: 를 지우고, 지우는 사이 구독이 들어왔으면 다시 부르게 한다', async () => {});
test('processDue 환자: 두 번 와도 한 번만 보낸다(n: 권리)', async () => {});
test('processDue 환자: 보낸 뒤 확인이 들어와도 보호자 복귀 확인 알림을 보내지 않는다', async () => {});
test('processDue 환자 보냄은 보호자 p: 와 k: 를 건드리지 않는다', async () => {});
test('processDue 환자: 스위치가 꺼져 있으면 SKIP_OFF', async () => {});
test('pushToPatient: 하루 20회를 넘으면 CAPPED 이고 보호자 push 횟수와 따로 센다', async () => {});
test('pushToPatient: 410 이면 환자 구독만 지우고 보호자 구독은 남긴다', async () => {});
test('pushToPatient: 보내는 사이 환자 구독이 바뀌었으면 410 에도 지우지 않고 RETRY', async () => {});

// test/watch-outbound.test.js (기존 묶음에 더한다)
test('PATIENT_REMINDER: 네 언어 본문에 넣는 값은 {time} 하나이고 url 은 /today, tag 는 sh-back-<날짜>-<시각>', () => {});
test('PATIENT_REMINDER: 버튼 이름은 return.back 의 네 언어와 같다', () => {});
test('PATIENT_REMINDER: 검수 스위치가 꺼지면 ja·zh 는 영어다', () => {});
// NEW_KEYS 에 'notifications.serverPatientReminder' 를 더해 기존 '영어 문구는 check-in 을 쓰지 않고 안전 여부를 말하지 않는다' 시험이 새 문구도 보게 한다
// 본문 금지어: 환자, 병원, 숙소, 안전(ko), hospital, clinic, patient, safe(en), 病院, 患者, 安全(ja), 医院, 患者, 安全(zh)
```

- [ ] **Step 2: 실패 확인.** `node --test test/watch-patient-push.test.js test/watch-outbound.test.js`
- [ ] **Step 3: 구현한다.** `processDue`는 역할마다 다른 넷(보낼 시각 함수, 예약·보냄 필드, 구독 확인, 보내기 함수와 보낸 뒤 할 일)을 표 하나로 받고 판정 순서는 한 벌만 둔다. 문구는 `notifications.js`의 `safety` 블록에 둔다(ja·zh 검수 전 주석).
- [ ] **Step 4: 통과 확인.** `node --test test/watch-patient-push.test.js test/watch-outbound.test.js test/watch-guardian.test.js test/watch-patient.test.js`, `TZ=America/New_York node --test test/watch-patient-push.test.js`, `/opt/homebrew/opt/node@18/bin/node --test test/watch-patient-push.test.js`, `npm run lint && npm test`
- [ ] **Step 5: 독립 검토.** 보호자 판정표가 바뀌지 않았는지(기존 시험 무수정), 환자 줄의 늦은 한도·일찍 온 기준, `n:` 권리의 돌려놓기 경로, 로그·결과에 식별 값이 없는지 본다.
- [ ] **Step 6: 커밋한다.**

```
feat(watch): 환자 마감 알림 예약·실행·문구(보호자 판정표를 역할로 나눠 씀)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 3: 서버 경로, 계약, 클라이언트 요청 모양

**Files:**
- Create: `app/api/watch/remind/route.js`
- Modify: `lib/server/watch/requests.js`, `lib/server/watch/patient.js`, `lib/server/watch/handlers.js`, `lib/server/watch/log.js`, `src/guardian/pushRequests.js`
- Test: `test/watch-requests.test.js`, `test/watch-patient.test.js`, `test/watch-routes.test.js`(경로를 나열하는 곳이 `test/watch-routes-child.js`에 있으면 함께), `test/watch-client-seam.test.js`, `test/guardian-push-requests.test.js`

**Interfaces:**
- Consumes: Task 1·2, `readJsonBody`, `normalizeSubscribe`의 구독 검사, `findWritableWatch`, `rejectUnauthorized`(patient.js 안), `hitRate`, `parsePushEndpoint`, `newSubId`, `armPending`, `writeRoute`·`deleteRoute`(handlers.js 안), `logWatch`, `WATCH_ID_RE`·`WRITE_TOKEN_RE`(`src/guardian/watchRequests.js`), `canonicalKey`·`isHttpsEndpoint`(pushRequests.js 안), `classifyWatchResponse`, `sendWatchRequest`
- Produces:
  - `normalizeRemind(body): { ok: true, value: { watchId, writeToken, subscription, lang } } | 실패`(실패 모양은 `normalizeSubscribe`와 같다), `normalizeUnremind(body): { watchId, writeToken }` 같은 방식
  - `normalizeDue(body)`의 값에 `role`(`r`이 없으면 `'guardian'`, `'p'`면 `'patient'`, 그 밖은 `bad('r')`)
  - `subscribePatient(ctx, { watchId, writeToken, subscription, lang }): { ok: true } | { ok: false, reason: 'NOT_FOUND'|'RATE_LIMITED'|'BAD_REQUEST' }`: 토큰 확인, `remind` 횟수, 주소 검사, `writeSub(..., { role: 'patient' })`(지켜보기가 그새 지워졌으면 봉인을 지우고 NOT_FOUND), 어제·오늘 `armPending`
  - `unsubscribePatient(ctx, { watchId, writeToken }): { ok: true } | { ok: false, reason: 'NOT_FOUND'|'RATE_LIMITED' }`
  - `registerWatch`의 다시 등록 길이 `writeWatch(..., { dropPatientSub: true })`
  - `createWatchHandlers()` 결과에 `remind`, `unremind`. `due`는 `role`이 환자면 `WATCH_ROUTE.DUE_PATIENT`로 기록한다.
  - `WATCH_ROUTE.REMIND = 'watch.remind'`, `UNREMIND = 'watch.unremind'`, `DUE_PATIENT = 'watch.due.patient'`
  - `app/api/watch/remind/route.js`: `POST`, `DELETE`, `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, `maxDuration = 60`, 머리 주석에 요청·응답·오류 표(`app/api/watch/subscribe/route.js`와 같은 모양)
  - `PUSH_PATHS.remind = '/api/watch/remind'`
  - `remindRequest({ watchId, writeToken, subscription, lang }): { method: 'POST', path, body: { watchId, writeToken, subscription: { endpoint, keys: { p256dh, auth } }, lang } }`
  - `unremindRequest({ watchId, writeToken }): { method: 'DELETE', path, body: { watchId, writeToken } }`
  - 둘 다 형식이 틀리면 `TypeError`를 던지고 메시지에는 함수 이름과 필드 이름만 담는다(A-3과 같다).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/watch-requests.test.js
test('normalizeRemind 는 watchId, writeToken, subscription, lang 넷만 받고 구독 규칙은 normalizeSubscribe 와 같다', () => {});
test('normalizeUnremind 는 watchId, writeToken 둘만 받는다', () => {});
test('normalizeDue 는 r 이 없거나 "p" 일 때만 받는다', () => {});

// test/watch-patient.test.js
test('환자 구독: 토큰이 맞으면 { ok: true } 이고 봉인한 환자 구독을 저장한다', async () => {});
test('환자 구독: 틀린 토큰과 없는 watchId 는 같은 NOT_FOUND 이고 remindBad 를 센다', async () => {});
test('환자 구독: 시간당 10회를 넘으면 RATE_LIMITED 다', async () => {});
test('환자 구독: 허용 목록 밖 endpoint 는 BAD_REQUEST 이고 저장하지 않는다', async () => {});
test('환자 구독: 다시 구독하면 덮어쓰고 이전 기기 알림을 보내지 않는다', async () => {});
test('환자 구독 뒤 어제·오늘 환자 예약을 건다', async () => {});
test('환자 구독 해지: 토큰이 맞으면 환자 구독이 없어도 ok, 보호자 구독은 남는다', async () => {});
test('다시 등록(같은 watchId, 새 토큰)은 환자 구독을 지우고 보호자 구독은 남긴다', async () => {});
test('deleteWatch 와 deleteOwnedWatches 는 환자 구독을 지우고 r: 예약을 취소한다', async () => {});

// test/watch-routes.test.js
// 기존 시험 이름을 바꾼다: '... 쓰기 경로 여섯 개(...)가 모두 503 ...' → '... 쓰기 경로 일곱 개(..., 마감 알림 구독)가 모두 503 ...'
// 기존 시험 이름을 바꾼다: '스위치가 꺼져 있어도 DELETE /api/watch 와 DELETE /api/watch/subscribe 는 동작한다' → '스위치가 꺼져 있어도 DELETE /api/watch, DELETE /api/watch/subscribe, DELETE /api/watch/remind 는 동작한다'
test('POST /api/watch/remind 는 세션 쿠키 없이 토큰으로 받는다', async () => {});
test('예약 처리 본문 r: "p" 는 기록 경로 watch.due.patient 로 남고 로그 줄에 watchKey·날짜·시각·토큰이 없다', async () => {});
test('/api/watch/remind 의 404 응답 본문은 토큰이 틀린 때와 지켜보기가 없을 때 같다', async () => {});

// test/guardian-push-requests.test.js
test('remindRequest 는 POST /api/watch/remind 이고 본문 키가 watchId, writeToken, subscription, lang 넷뿐이며 expirationTime 을 버린다', () => {});
test('unremindRequest 는 DELETE /api/watch/remind 이고 본문 키가 watchId, writeToken 둘뿐이다', () => {});
test('remindRequest 는 43자가 아닌 writeToken, http endpoint, 모르는 lang 을 던지고 메시지에 값이 없다', () => {});
// 기존 시험 이름을 바꾼다: 'PUSH_PATHS 세 경로는 docs/contracts.md 와 같다' → 'PUSH_PATHS 네 경로는 docs/contracts.md 와 같다'

// test/watch-client-seam.test.js (진짜 요청 모양을 진짜 처리기에)
test('환자 구독: 진짜 remindRequest 본문이 처리기를 통과해 { ok: true } 다', async () => {});
test('환자 구독 해지: 진짜 unremindRequest 는 서버 스위치가 꺼진 처리기에서도 OK 다', async () => {});
test('틀린 토큰의 remindRequest 는 WATCH_KIND.NOT_FOUND 로 분류된다', async () => {});
```

- [ ] **Step 2: 실패 확인.** `node --test test/watch-requests.test.js test/watch-patient.test.js test/watch-routes.test.js test/guardian-push-requests.test.js test/watch-client-seam.test.js`
- [ ] **Step 3: 구현한다.** 구독 본문 검사는 `normalizeSubscribe`와 같은 도우미를 나눠 쓴다(규칙을 두 벌 두지 않는다). 해지는 `deleteRoute`로 묶어 스위치와 무관하게 한다.
- [ ] **Step 4: 통과 확인.** 위 명령, `/opt/homebrew/opt/node@18/bin/node --test test/watch-routes.test.js test/watch-client-seam.test.js`, `npm run lint && npm test`
- [ ] **Step 5: 독립 검토.** 404 동일성, 틀린 토큰만 세는지, 해지가 스위치와 무관한지, 다시 등록의 같은 exec 지우기, 허용 목록이 양쪽에서 같은지, 경로 주석의 계약 표를 본다.
- [ ] **Step 6: 커밋한다.**

```
feat(watch): POST·DELETE /api/watch/remind, 다시 등록이 환자 구독을 지움, 요청 모양과 이음매 시험

시험 이름 둘을 바꿨다: 스위치 꺼짐 503 경로가 일곱 개가 됐고, 스위치와 무관한 DELETE 에 /api/watch/remind 가 더해졌다.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 4: 기기 저장소 `patientPush`

**Files:**
- Create: `lib/store/patientPush.js`, `test/store-patient-push.test.js`
- Modify: `lib/store/keys.js`, `lib/store/store.js`, `lib/store/index.js`
- Test: `test/store-guardian-push.test.js`(`guardianPushElsewhere`), `test/store-guardian-watch.test.js`(지우는 길 다섯)

**Interfaces:**
- Consumes: `WATCH_ID_RE`(`src/guardian/watchRequests.js`), `normalizeGuardianPush`의 `endpointHash`·`vapidKey` 규칙(`lib/store/guardianPush.js`), `LANGS`, `writableAccount`, `readRecord`·`writeRecord`·`removeRecord`·`emit`(store.js 안), `retireWatchOf`, `writeGuardianWatch`
- Produces:
  - `RECORD.patientPush = 'patientPush'`(주제 이름도 같다)
  - `normalizePatientPush(value): { watchId, lang, endpointHash, vapidKey, pendingOff } | null`: 허용 목록 필드만 새로 만들어 담는다. 형식이 틀리면 `null`.
  - `store.readPatientPush(): object | null`(보기 전용에서도 읽힌다, 얼린 값)
  - `store.writePatientPush(record | null): { ok: true } | { ok: false, code }`: 쓰기 가능할 때만(`READ_ONLY`). `null`이 아니면 그 계정의 `guardianWatch`가 `ON`이고 `watchId`가 같아야 한다(아니면 `NO_GUARDIAN_WATCH`). 형식이 틀리면 `INVALID`.
  - `retireWatchOf`(끄기, 체류 삭제, 동의 철회가 거친다)가 같은 계정의 `patientPush`도 지운다.
  - `writeGuardianWatch`가 `null`을 쓰거나, 저장된 레코드와 `watchId`·`writeToken`이 다르거나, 상태가 `ON`이 아닌 레코드를 쓰면 같은 계정의 `patientPush`를 지운다.
  - `store.guardianPushElsewhere()`: 다른 계정에 보호자 구독(기록 원문의 식별 값) 또는 `pendingOff`가 거짓인 `patientPush`가 있으면 참.
  - `index.js`에서 `normalizePatientPush`를 다시 내보낸다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/store-patient-push.test.js (메모리 저장소)
test('patientPush 는 다섯 필드만 담고 endpoint 원문, p256dh, auth, writeToken 이 들어와도 버린다', () => {});
test('형식이 틀리면 null 로 읽는다(모르는 언어, 22자가 아닌 watchId, 불리언이 아닌 pendingOff, 해시 형식)', () => {});
test('보기 전용이면 writePatientPush 는 READ_ONLY 이고 읽기는 된다', () => {});
test('지켜보기가 없거나 REPLACED 거나 watchId 가 다르면 NO_GUARDIAN_WATCH 이고 쓰지 않는다', () => {});
test('지켜보기를 지우는 길 다섯이 모두 patientPush 를 지우고 서버 삭제 대기에는 { watchId, writeToken } 하나만 남긴다', async () => {});
test('writeGuardianWatch 가 토큰을 바꾸거나 REPLACED 로 쓰면 patientPush 를 지우고, 같은 토큰으로 다시 쓰면 남긴다', () => {});
test('내 정보 지우기 뒤 접두사 아래에 patientPush 키가 없다', async () => {});
test('계정이 다르면 patientPush 가 섞이지 않는다', () => {});

// test/store-guardian-push.test.js
test('guardianPushElsewhere 는 다른 계정의 켜진 patientPush 도 세고 끄는 중인 것은 세지 않는다', () => {});
```

- [ ] **Step 2: 실패 확인.** `node --test test/store-patient-push.test.js test/store-guardian-push.test.js test/store-guardian-watch.test.js`
- [ ] **Step 3: 구현한다.** 기록을 지우는 쓰기는 모두 한 내부 함수를 거치고 그 함수가 주제를 알린다. 다른 계정 확인은 지금처럼 다른 계정의 값을 돌려주지 않고 불리언만 준다.
- [ ] **Step 4: 통과 확인.** 위 명령, `npm run lint && npm test`
- [ ] **Step 5: 독립 검토.** 보기 전용 예외가 늘지 않았는지, 지우는 길이 빠짐없는지, 쓰기 토큰·주소 원문이 기록에 들어갈 길이 없는지 본다.
- [ ] **Step 6: 커밋한다.**

```
feat(store): 환자 마감 알림 기록 patientPush, 지켜보기 수명을 따라 지움, 다른 계정 확인에 환자 기록 포함

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 5: 서비스 워커와 알림 칸 태그

**Files:**
- Modify: `public/sw.js`, `lib/notify/device.js`, `lib/notify/runtime.js`
- Test: `test/pwa-sw.test.js`, `test/notify-device.test.js`, `test/notify-runtime.test.js`

**Interfaces:**
- Consumes: Task 2의 `pushPayload`(시험에서만), Task 4의 `store.readPatientPush`, `store.readGuardianWatch`, `NOTIFY_KIND.RETURN_PASSED`, `kstClock`, `isClockTime`, `isTagDisplayed`(device.js 안), `TAG_CHECK_TIMEOUT_MS`
- Produces:
  - `sw.js`: `PUSH_TAG_RE`가 `sh-back-<YYYY-MM-DD>-<HH:MM>`도 받는다. `pushNotification`은 `sh-watch-` 태그에만 `renotify: true`를 싣는다. `SW_VERSION`을 올린다(작업한 날짜 판).
  - `backNotificationTag(date, time): string` = `` `sh-back-${date}-${time}` ``(device.js)
  - `notificationTagOf(item)`: `RETURN_PASSED`도 마감의 KST 날짜와 시각으로 `backNotificationTag`를 준다(시각을 읽을 수 없으면 예약 id).
  - `deliverToDevice(item, { ..., sharedBackTag = false })`: `RETURN_PASSED`는 `sharedBackTag`가 참일 때만 공유 태그로 내고 떠 있는지 묻는다. 거짓이면 예약 id 태그. `COMPANION_RETURN_PASSED`와 `sharedWatchTag` 규칙은 그대로.
  - `runtime.js` `deliverOptions(item)`: `RETURN_PASSED`면 `{ sharedBackTag }`. 참인 조건: `readPatientPush()`가 있고 `pendingOff`가 거짓이며 `readGuardianWatch()`가 `ON`이고 `watchId`가 같다. 읽다 실패하면 거짓.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/pwa-sw.test.js
test('sh-back 태그는 싣되 renotify 는 싣지 않는다', () => {});
test('sh-watch 태그는 예전처럼 renotify 를 싣는다', () => {});
test('형식 밖 sh-back 태그(날짜·시각이 틀림)는 tag 와 renotify 를 싣지 않는다', () => {});
test('url 이 /today 인 푸시는 누르면 /today 를 연다', () => {});

// test/notify-device.test.js
test('backNotificationTag 는 서버 pushPayload(PATIENT_REMINDER) 의 tag 와 같다', () => {});
test('RETURN_PASSED 는 sharedBackTag 가 참일 때만 sh-back 태그로 내고, 같은 태그가 떠 있으면 내지 않는다', async () => {});
test('RETURN_PASSED 는 sharedBackTag 가 거짓이면 예약 id 태그로 내고 떠 있는지 묻지 않는다', async () => {});
test('23:55 마감의 RETURN_PASSED 태그 날짜는 마감의 KST 날짜다(시간대와 무관)', () => {});

// test/notify-runtime.test.js
test('켜진 환자 기록이 있고 지켜보기와 watchId 가 같을 때만 RETURN_PASSED 에 sharedBackTag 참을 넘긴다', () => {});
test('환자 기록이 끄는 중이거나 지켜보기가 REPLACED 이거나 읽다 던지면 sharedBackTag 는 거짓이다', () => {});
```

- [ ] **Step 2: 실패 확인.** `node --test test/pwa-sw.test.js test/notify-device.test.js test/notify-runtime.test.js`
- [ ] **Step 3: 구현한다.** `NOTIFICATION_PATHS`와 `NOTIFICATION_CLICK_PATHS`는 바꾸지 않는다.
- [ ] **Step 4: 통과 확인.** 위 명령, `TZ=America/New_York node --test test/notify-device.test.js`, `npm run lint && npm test`
- [ ] **Step 5: 독립 검토.** 태그 없는 `renotify`가 생길 길이 없는지, 보호자 태그 규칙이 그대로인지, `SW_VERSION`이 올랐는지 본다.
- [ ] **Step 6: 커밋한다.**

```
feat(notify): 환자 마감 알림 태그 sh-back, 기기 마감 지남 알림과 한 줄로(renotify 없음)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 6: 실행기: 환자 마감 알림 켜기, 끄기, 다시 맞추기

**Files:**
- Modify: `lib/notify/guardianPushPlan.js`, `lib/notify/guardianPush.js`, `lib/notify/useGuardianPush.js`, `lib/notify/index.js`
- Test: `test/notify-guardian-push-plan.test.js`, `test/notify-guardian-push.test.js`(새 `describe('환자 마감 알림')` 묶음, 기존 가짜를 그대로 쓴다)

**Interfaces:**
- Consumes: Task 3 `remindRequest`, `unremindRequest`, Task 4 `readPatientPush`, `writePatientPush`, 넓힌 `guardianPushElsewhere`, `store.readGuardianWatch`, `store.readPrefs`, `sendWatchRequest`, `WATCH_KIND`, `turnOnDeviceNotifications`, 실행기 안의 `enqueue`, `withDeviceLock`, `loadConfig`, `ensureWorker`, `chooseSubscription`, `replaceSubscription`, `readBrowser`, `unsubscribeBrowser`, `dropIfUnused`, `permissionGate`, `trackAction`, `stale`, `staleResult`, `selfWrite`, `setResult`, `repostTried`, `setRenewNeeded`
- Produces:
  - `planPatientReconcile({ record, watch, mainOn, permission, browser, configKey, lang }): { action: 'NONE'|'UNREMIND'|'OFF'|'REPOST', renewNeeded: boolean }`. `browser`가 `null`이면 설정·브라우저 없이 정할 수 있는 것(`UNREMIND`, `OFF`)만 정한다. `index.js`에서 다시 내보낸다.
  - 실행기 결과에 `turnOnPatient(): Promise<PUSH_RESULT>`, `turnOffPatient(): Promise<PUSH_RESULT>`, `getPatientState(): { support, config, swReady, on, offPending, renewNeeded, busy, lastResult }`(바뀐 것이 없으면 같은 얼린 객체)
  - `usePatientPush(): { state, turnOn, turnOff, renew }`(서버 렌더링에서는 `IDLE_STATE` 모양의 대응 값, 동작은 `UNSUPPORTED`)

정한 값:
- 결과 줄과 진행 중 표시는 실행기의 `lastResults`·`busy`·`actions`에 열쇠 `'patient'`로 둔다(`watchId` 형식이 아니라 겹치지 않는다). 다시 `POST` 시도 기록 열쇠는 `` `${accountKey}|patient` ``.
- `turnOnPatient`: 쓰기 가능, 지원, 권한 순서로 막고, 권한 요청은 첫 `await` 전에 시작한다. 줄 안에서 `guardianWatch`가 `ON`인지 다시 보고(아니면 `UNAVAILABLE`), 설정(꺼짐 `OFF`), 워커 준비(`SW_NOT_READY`), `chooseSubscription`, `remindRequest` 순서다. 성공하면 `writePatientPush({ watchId, lang, endpointHash, vapidKey, pendingOff: false })`. 쓰지 못하면 읽어 둔 토큰으로 해지를 한 번 보낸다. 응답을 기다리는 사이 계정이 바뀌었으면 기록을 쓰지 않고 읽어 둔 토큰으로 해지를 한 번 보낸다. `ON`이 아니면 `dropIfUnused`.
- `turnOffPatient`: '설계서와 다르게 정한 것' 17번 순서. `guardianWatch`가 이미 없으면 기록을 지우고 `OFF_DONE`.
- 실패 분류: 404 `GONE`(기록·`gone`을 쓰지 않는다), 서버 꺼짐 `OFF`(설정 기억을 버린다), 429 `RATE_LIMITED`, 연결 `NETWORK`, 400 `FAILED`, 그 밖 `UNAVAILABLE`.
- `reconcileOnce`: 보호자 지역 단계 뒤에 환자 지역 단계(`UNREMIND`, `OFF`), 설정과 브라우저 구독을 읽은 뒤 환자 `REPOST`. `renewNeeded`는 보호자 계획과 환자 계획의 논리합이다. 보호자 구독이 없어 일찍 끝나는 자리는 환자 기록이 있으면 계속 간다.
- `renew`: 새 브라우저 구독을 만든 뒤 보호자 구독을 다시 `POST`하고, 켜진 환자 기록이 있으면 `remindRequest`도 다시 보낸다. 환자 기록만 있어도 돈다.
- `deviceHasSubs`, `chooseSubscription`의 `ownMatch`가 켜진 환자 기록을 센다. `afterNewEndpoint`는 켜진 환자 기록이 있으면 다시 맞추기를 건다. 다시 맞추기를 부르는 저장소 주제에 `patientPush`, `guardianWatch`를 더한다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/notify-guardian-push-plan.test.js
test('planPatientReconcile: 기록이 없으면 NONE', () => {});
test('planPatientReconcile: 끄는 중이면 설정·브라우저 없이 UNREMIND', () => {});
test('planPatientReconcile: 기기 스위치 꺼짐이나 권한 없음이면 OFF', () => {});
test('planPatientReconcile: 해시 다름이나 언어 다름이면 REPOST, 키 다름이나 브라우저 구독 없음이면 renewNeeded', () => {});

// test/notify-guardian-push.test.js, describe('환자 마감 알림')
test('turnOnPatient: 권한 요청을 첫 await 전에 시작하고 본문 { watchId, writeToken, subscription, lang } 로 POST 하며 기록에는 해시와 키만 남는다', async () => {});
test('turnOnPatient: 켜면 기기 알림 스위치도 켠다', async () => {});
test('turnOnPatient: 지켜보기가 ON 이 아니면 요청 0건이고 UNAVAILABLE', async () => {});
test('turnOnPatient: 설정 꺼짐이면 OFF 이고 구독 요청 0건', async () => {});
test('turnOnPatient: 404 면 GONE 이고 보호자 gone 에 아무것도 넣지 않으며 방금 만든 브라우저 구독을 지운다', async () => {});
test('turnOnPatient: 보호자 구독이 쓰는 브라우저 구독을 그대로 다시 쓴다(subscribe 0회)', async () => {});
test('turnOnPatient: 응답을 기다리는 사이 계정이 바뀌면 기록을 쓰지 않고 읽어 둔 토큰으로 해지를 한 번 보낸다', async () => {});
test('turnOffPatient: DELETE { watchId, writeToken } 이고 이 기기의 마지막 구독이면 브라우저 구독을 지운다', async () => {});
test('turnOffPatient: 보호자 구독이 남아 있으면 브라우저 구독을 지우지 않는다', async () => {});
test('turnOffPatient: 연결 실패면 OFF_PENDING 이고 다음 다시 맞추기가 다시 보낸 뒤 기록을 지운다', async () => {});
test('보호자 구독 끄기: 환자 마감 알림이 켜져 있으면 브라우저 구독을 지우지 않는다', async () => {});
test('다시 맞추기: 기기 알림 스위치를 끄면 환자 마감 알림도 끄고, 권한을 잃으면 PERMISSION_LOST 를 남긴다', async () => {});
test('다시 맞추기: 보호자 구독이 없어도 환자 기록의 endpoint 해시가 다르면 같은 브라우저 구독으로 다시 POST 한다(앱 실행당 한 번)', async () => {});
test('다시 맞추기: VAPID 키가 다르면 subscribe 를 부르지 않고 renewNeeded 다', async () => {});
test('renew 는 환자 기록만 있어도 unsubscribe, subscribe 뒤 POST /api/watch/remind 를 다시 보낸다', async () => {});
test('보기 전용이면 turnOnPatient·turnOffPatient 는 READ_ONLY 이고 요청 0건이다', async () => {});
test('getPatientState 는 바뀐 것이 없으면 같은 얼린 객체이고 토큰·주소를 담지 않는다', () => {});
test('보호자 결과 줄(watchId 열쇠)과 환자 결과 줄은 섞이지 않는다', async () => {});
```

- [ ] **Step 2: 실패 확인.** `node --test test/notify-guardian-push-plan.test.js test/notify-guardian-push.test.js`
- [ ] **Step 3: 구현한다.** 보호자 흐름의 기존 시험은 고치지 않고 통과해야 한다. 고쳐야 하면 이유를 커밋 메시지에 적는다.
- [ ] **Step 4: 통과 확인.** 위 명령, `TZ=America/New_York node --test test/notify-guardian-push.test.js`, `/opt/homebrew/opt/node@18/bin/node --test test/notify-guardian-push.test.js`, `npm run lint && npm test`
- [ ] **Step 5: 독립 검토.** 마지막 사용자 판단 세 곳, 저절로 구독하는 길이 없는지(다시 맞추기는 같은 브라우저 구독으로만 `POST`), 계정 바뀜 처리, 토큰이 상태·로그·오류에 새지 않는지 본다.
- [ ] **Step 6: 커밋한다.**

```
feat(notify): 실행기에 환자 마감 알림 켜기·끄기·다시 맞추기, 브라우저 구독을 보호자 구독과 나눠 씀

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 7: 설정 화면의 '앱이 닫혀 있어도 마감 알림 받기'

**Files:**
- Create: `components/settings/patientPushView.js`, `components/settings/PatientPushItem.js`, `test/settings-patient-push.test.js`
- Modify: `components/settings/ServerPushSection.js`, `src/i18n/messages/settings.js`, `app/styles/settings.css`

**Interfaces:**
- Consumes: Task 6 `usePatientPush`, `PUSH_RESULT`, `PUSH_SUPPORT`, `PUSH_ITEM_STATE`·`PUSH_ACTION`·`switchControlProps`(`components/guardian/guardianPushView.js`), `useGuardianWatch`·`useServerPushConfig`(`lib/trip/useWatch.js`), `useStoreStatus`, `PairText`, `Button`
- Produces:
  - `patientPushViewModel({ enabled, checked, watchState, state, readOnly, online }): { visible, itemState, switchOn, canToggle, action, iosStepKeys, lineKeys, resultKey }`(순수 함수, 저장소를 읽지 않는다)
  - `PATIENT_IOS_STEP_KEYS = ['guardian.pushIosStep1', 'guardian.pushIosStep2', 'guardian.pushIosStep3', 'settings.patientPushIosStep4']`
  - `PATIENT_PUSH_RESULT_LINE`: `PUSH_RESULT` 값마다 문구 키 하나
  - `PatientPushItem`(`ServerPushSection`이 상태 줄 아래에 그린다)
  - 문구 키 `messages`: `settings.patientPushTitle`, `settings.patientPushIosStep4`, `settings.patientPushRenew`, `settings.patientPushReload`, `settings.patientPushDenied`, `settings.patientPushUnsupported`, `settings.patientPushSwNotReady`, `settings.patientPushFailed`, `settings.patientPushRateLimited`, `settings.patientPushNetwork`, `settings.patientPushUnavailable`, `settings.patientPushGone`
  - 문구 키 `safety`: `settings.patientPushOn`, `settings.patientPushOffDone`, `settings.patientPushOffPending`, `settings.patientPushPaused`, `settings.patientPushPermissionLost`, `settings.patientPushNoGuarantee`, `settings.patientPushStored`

정한 값:
- 스위치는 `role="switch"`, 이름은 `settings.patientPushTitle`. 켜기와 '다시 켜기'는 누름 안에서 곧바로 훅의 동작을 부른다.
- 보기 전용이면 스위치를 막고 안내 줄은 절이 이미 보이는 것(`settings.offlineNote`·`settings.readOnlyNote`)을 쓴다. 같은 줄을 두 번 그리지 않는다.
- 도착 비보장 줄, 보관 줄, 법률 검토 전 안내 줄은 항목이 보이는 동안 늘 보인다. 끄는 중이면 `settings.patientPushOffPending`을 결과와 무관하게 보인다.
- 절의 끄기 확인 시트가 열려 있으면(`inert`) 항목도 막힌다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```js
// test/settings-patient-push.test.js
test('스위치 꺼짐이고 기록이 없으면 보이지 않는다', () => {});
test('지켜보기가 ON 이 아니면(REPLACED, NONE) 보이지 않는다', () => {});
test('스위치 꺼짐이고 켜진 기록이 있으면 PAUSED 줄과 끄기만 있다', () => {});
test('아이폰 Safari 탭이면 설치 안내 네 단계이고 스위치가 없다', () => {});
test('옛 iOS 홈 화면 앱이면 업데이트 안내이고 스위치가 없다', () => {});
test('보기 전용이면 스위치를 막고 안내 줄 키를 더하지 않는다', () => {});
test('도착 비보장 줄, 보관 줄, 법률 검토 전 줄은 보이는 동안 늘 있다', () => {});
test('renewNeeded 면 다시 켜기 버튼, SW_NOT_READY 면 새로 고침 버튼', () => {});
test('PUSH_RESULT 의 환자 쪽 값마다 결과 줄 문구가 하나씩 있고 네 언어에 모두 있다', () => {});
test('새 문구에 안전합니다, safe, 환자, 병원이 없다', () => {});
```

- [ ] **Step 2: 실패 확인.** `node --test test/settings-patient-push.test.js`
- [ ] **Step 3: 구현한다.** 표시는 `PatientPushItem` 하나가 훅을 부르고 모델을 그린다. 스타일은 `app/styles/settings.css`에 토큰 참조만 둔다.
- [ ] **Step 4: 통과 확인.** 위 명령, `npm run lint && npm test`(i18n 시험이 새 키의 네 언어와 쓰지 않는 키를 본다)
- [ ] **Step 5: 독립 검토.** 누름 밖에서 권한·구독을 부르는 길이 없는지, 결과 줄 역할(`status`/`alert`), 44px, 문구 규칙을 본다.
- [ ] **Step 6: 커밋한다.**

```
feat(settings): 서버 알림 절에 '앱이 닫혀 있어도 마감 알림 받기' 항목과 아이폰 안내

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 8: 화면 시험

**Files:**
- Create: `e2e/patient-push.spec.js`
- Modify: `e2e/helpers.js`, `e2e/guardian-push.spec.js`

**Interfaces:**
- Consumes: `test`, `expect`, `expectGuardClean`, `guardContext`(`e2e/fixtures.js`), `loginDemo`, `startTrip`, `readRecord`, `setClock`, `kstDate`, `expectNoAxeViolations`, `expectNoHorizontalScroll`, `expectTouchTargets`(`e2e/helpers.js`), `translate`
- Produces:
  - `stubPushApi(page, options)`(`e2e/helpers.js`): Push API 대신 초기화 스크립트(`PushManager.prototype`과 `Notification`만 바꾼다). 이미 A-3에서 옮겨져 있었다(`237d23c`). 새로 만들지 않고 `guardian-push.spec.js`와 같은 것을 쓴다.

- [ ] **Step 1: 시험을 쓴다**

```js
// e2e/patient-push.spec.js
test.describe('서버 알림 환자 마감 알림 (결정 21)', () => {
  test('서버 스위치 꺼짐이면 설정에 마감 알림 항목이 없고 /api/watch/remind 요청이 0건이다', async ({ page }) => {});
  test('켜기: 본문이 { watchId, writeToken, subscription: { endpoint, keys }, lang } 그대로(expirationTime 없음), 기록에 해시만, 켜짐 줄과 도착 비보장 줄, 기기 알림 스위치도 켜진다', async ({ page }) => {});
  test('끄기는 DELETE { watchId, writeToken } 이고, 오프라인이면 끄는 중 줄이 보이고 연결되면 다시 보낸 뒤 기록이 사라진다', async ({ page, context }) => {});
  test('설정에서 서버 알림을 끄면 마감 알림 항목이 사라지고 DELETE /api/watch 하나만 간다', async ({ page }) => {});
  test('서버 스위치 꺼짐에 켜진 기록이 있으면 쉬고 있어요 줄과 끄기만 있고 끄면 해지가 간다', async ({ page }) => {});
  test('아이폰 Safari 탭 흉내: 설치 안내 네 단계가 보이고 스위치가 없다', async ({ page }) => {});
  test('요청 본문 밖(URL, 콘솔)에 watchId·writeToken·endpoint 가 없다', async ({ page }) => {});
  test('새 부품: 접근성 위반 0, 320px 가로 스크롤 없음, 누르는 곳 44px 이상', async ({ page }) => {});
});
```

- [ ] **Step 2: 빌드 뒤 돌린다.** `npm run build` 다음 빈 포트를 찾아 `E2E_PORT=<빈 포트> npx playwright test e2e/patient-push.spec.js e2e/guardian-push.spec.js e2e/server-push.spec.js`(다른 세션의 서버를 끄지 않는다)
- [ ] **Step 3: 통과 확인.** `npm run lint && npm test`, 위 화면 시험
- [ ] **Step 4: 독립 검토.** 옮긴 대신 스크립트가 A-3 시험에서 같은 결과를 내는지, 시계 고정, 요청 0건 단언이 실제로 요청을 세는지 본다.
- [ ] **Step 5: 커밋한다.**

```
test(e2e): 환자 마감 알림 켜기·끄기·스위치 꺼짐·아이폰 안내, Push API 대신 스크립트를 helpers 로 옮김

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

### Task 9: 문서

**Files:**
- Modify: `docs/contracts.md`('서버 알림'에 `POST /api/watch/remind`·`DELETE /api/watch/remind` 절, `POST /api/watch/due` 본문 `r`, '환자 마감 알림 클라이언트가 지키는 것'), `docs/security.md`('서버 알림 자산'에 환자 구독, '서버 알림 경로의 권한'에 쓰기 토큰 경로, '기록'에 새 경로 이름), `docs/business-rules.md`(새 절 '서버 알림의 환자 마감 알림 (날짜, 결정 21, 운영 스위치 꺼짐)'), `docs/architecture.md`('서버 알림이 도는 길'), `docs/engineering-notes.md`(새 절 '서버 알림 환자 기기 푸시 (결정 21)': 알고 남기는 틈 1~8을 증상·원인·대응·확인으로), `lib/server/watch/AGENTS.md`, `lib/notify/AGENTS.md`, `lib/store/AGENTS.md`(`patientPush`, 지우는 길, `guardianPushElsewhere`의 넓힌 뜻), `components/AGENTS.md`, `app/AGENTS.md`(새 경로), `docs/tracking/status.md`(만든 것, 스위치 전 할 일에 '운영자에게 보고할 것' 아래 세 줄, 단위 테스트 수), `docs/superpowers/specs/2026-11-09-server-push-design.md`(머리 안내 줄과 '구현에서 달라진 것 (환자 기기 푸시, 날짜)': 이 계획의 1~23과 알고 남기는 틈)

**Interfaces:**
- Consumes: Task 1~8의 이름과 값
- Produces: 문서만. 공모전 제출 문서(`docs/notion/`, `docs/COMPETITION_*.md`)는 건드리지 않는다.

- [ ] **Step 1: 문서를 고친다.** 계약 표는 코드의 경로 주석과 같게 쓴다. "서버에 데이터베이스가 없고" 문장은 그대로 둔다.
- [ ] **Step 2: 확인.** `perl -CSD -ne 'print "$ARGV:$.: $_" if /[\x{2013}\x{2014}]/' docs/*.md docs/superpowers/specs/*.md lib/*/AGENTS.md lib/server/watch/AGENTS.md components/AGENTS.md app/AGENTS.md`가 아무것도 내지 않는다. `npm run lint && npm test`
- [ ] **Step 3: 독립 검토.** 계약과 코드가 같은지, 레코드 네 종류 서술이 맞는지, 알고 남기는 틈이 빠짐없는지 본다.
- [ ] **Step 4: 커밋한다.**

```
docs(watch): 환자 기기 푸시(결정 21) 계약, 보안, 규칙, 함정, 진행 상황, 설계서 '구현에서 달라진 것'

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## 자체 점검

| 결정 | 맡는 작업 |
| --- | --- |
| 운영자 1(동작 버튼 없음, 기기 항목 하나) | Task 4, Task 5, Task 9 |
| 운영자 2(네 레코드 안) | Task 1 |
| 운영자 3(쓰기 토큰 경로, 404 동일성, 지우기) | Task 1, Task 3 |
| 운영자 4(예약) | Task 2, Task 3 |
| 운영자 5(보낼 조건, 한 번만) | Task 2 |
| 운영자 6(문구, 태그) | Task 2, Task 5 |
| 운영자 7(항목, 사용자 동작, 아이폰, 브라우저 구독 나눠 씀) | Task 4, Task 6, Task 7, Task 8 |
| 운영자 8(새 패키지 없음, 스위치 꺼짐, 문서) | 모든 작업, Task 9 |
| 정한 값 7, 19(갈아 끼움) | Task 3, Task 4 |
| 정한 값 15(`guardianPushElsewhere` 넓힘) | Task 4, Task 6 |
| 정한 값 17, 18(끄기, 다시 맞추기) | Task 6, Task 8 |

- Review Focus 다섯 줄의 고정 테스트는 모두 Task 2~6과 Task 8의 시험 이름에 있다.
- 이름 맞춤: `SUB_ROLE`, `patientSubExists`, `DAY_FIELD.patientArmed`, `DAY_FIELD.patientPushed`, `patientFireAtMs`, `pushToPatient`, `PUSH_KIND.PATIENT_REMINDER`, `normalizeRemind`, `normalizeUnremind`, `subscribePatient`, `unsubscribePatient`, `WATCH_ROUTE.REMIND`, `WATCH_ROUTE.UNREMIND`, `WATCH_ROUTE.DUE_PATIENT`, `remindRequest`, `unremindRequest`, `PUSH_PATHS.remind`, `normalizePatientPush`, `readPatientPush`, `writePatientPush`, `backNotificationTag`, `sharedBackTag`, `planPatientReconcile`, `turnOnPatient`, `turnOffPatient`, `getPatientState`, `usePatientPush`, `patientPushViewModel`, `stubPushApi`는 작업 사이에 같은 이름과 인자로 쓴다.

## 실행 순서

| 묶음 | 작업 | 함께 돌릴 수 있는가 |
| --- | --- | --- |
| 1 | Task 1, Task 4 | 파일이 겹치지 않는다(`lib/server/watch/`와 `lib/store/`) |
| 2 | Task 2 | Task 1이 합쳐진 뒤 |
| 3 | Task 3, Task 5 | 묶음 2가 합쳐진 뒤(Task 5는 Task 4도 쓴다). 둘은 파일이 겹치지 않는다 |
| 4 | Task 6 | 묶음 3이 합쳐진 뒤(Task 3의 요청 모양, Task 4의 저장소, Task 5의 태그 위) |
| 5 | Task 7 | Task 6이 합쳐진 뒤 |
| 6 | Task 8, Task 9 | Task 7이 합쳐진 뒤 함께 돈다 |

끝난 뒤: 전체 가지 독립 검토(판정 한 갈래, 404 동일성, 저절로 구독하는 길, 브라우저 구독 마지막 사용자, 지우기 경로, 로그·URL의 식별 값 중심), 전체 관문(`npm run lint && npm test && TZ=America/New_York npm test && npm run build && E2E_PORT=<빈 포트> npm run e2e`), PR, CI(Node 22), 병합(운영 스위치는 꺼진 채라 운영 화면은 그대로), `npm run verify:deploy -- https://safehour.vercel.app --skip-plan`. 서비스 워커 판이 바뀌므로 운영 확인에서 새 `sw.js`의 `SW_VERSION`을 본다. 관문이나 CI가 빨갛거나, 리뷰의 중요 지적이 남거나, 넘지 않는 선에 닿거나, 운영 확인이 실패하면 멈추고 보고한다.
