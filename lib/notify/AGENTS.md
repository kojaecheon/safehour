# 알림 (`lib/notify/`)

## 맡는 것

- 일정에서 알림 예약 만들기(복귀 마감, 복약, 병원 일정)
- 알림 문구 만들기
- 기기 알림 요청과 앱 안 배너
- 예약 저장·정리
- 보호자 기기의 서버 알림 구독 실행기(`guardianPush.js`): 지원 판별, 서비스 워커 준비 확인, 켜기·끄기·다시 켜기·다시 받기, 다시
  맞추기, 상태 조회, 오늘 함께 있음과 화면 훅 `useGuardianPush`(ADR-0012, 스위치 꺼짐)
- 환자 기기의 마감 알림(결정 21, 스위치 꺼짐): 같은 실행기의 켜기·끄기·다시 맞추기와 화면 훅 `usePatientPush`

## 맡지 않는 것

- 서버 푸시 보내기. 기기 알림은 **앱이 열려 있거나 실행 중일 때만** 알린다. 보호자 기기의 구독과 다시 맞추기는 여기서
  한다(`guardianPush.js`). 서버 쪽 보내기는 `lib/server/watch/`(와 `src/push/`)다(ADR-0012, 스위치 꺼짐). 기기 알림은 서버 알림을
  켜도 그대로 동작한다
- 일정 계산 — `lib/trip/`, 서버 엔진
- 설정 화면 — `app/settings/`

## 항상 지켜야 하는 것

- **알림 문구에 조건 항목·병원 이름·복약 정보를 넣지 않는다.** 잠금 화면에 그대로 뜬다.
  "18:00까지 숙소로 돌아갈 시간이에요" 정도로 쓴다.
- 알림 권한은 사용자가 스위치를 켤 때만 요청한다(설정 화면의 알림 스위치와 '앱이 닫혀 있어도 마감 알림 받기', 보호자 화면 `/g`의
  복귀 마감 알림 스위치와 '앱이 닫혀 있어도 받기' 켜기). 넷 다 같은 `turnOnDeviceNotifications`로 같은 기기 설정 `prefs.notifications` 를 켠다. 화면을 열자마자 요청하지 않는다.
- **서버 알림 구독은 저절로 만들지 않는다.** `pushManager.subscribe`는 켜기·환자 켜기·다시 받기·다시 켜기(사용자 동작) 안에서만 부른다. 키가
  바뀌거나 다른 기기가 가져가면 버튼을 보일 뿐이다. 기기 알림 스위치를 끄거나 권한이 사라지면 이 계정의 서버 구독과 환자 마감 알림을 모두 끈다.
- 구독 실행기는 `console`을 쓰지 않고 `watchId`·`subId`·쓰기 토큰·구독 주소와 그 해시·계정 키를 URL·오류·기록에 싣지 않는다(요청 본문으로만
  보낸다). 실행기는 던지지 않는다.
- 알림 칸 태그에는 `subId` 원문을 싣지 않는다. 보호자 마감 지남 태그 끝에 들어가는 것은 `subId`를 줄인 8자(구분 값)뿐이다(아래 '구현
  방식'). 구분 값과 `subId`는 예약 항목(`NOTIFY_ITEM_FIELDS`)과 저장하는 예약에 넣지 않고, 기기 알림을 낼 때마다 계산한다.
- **앱이 완전히 닫혀 있으면 알림을 받지 못할 수 있다**는 사실을 숨기지 않는다. 설정 화면에 그대로 적는다.
- 시점은 조정 가능한 기본값 파일에서 읽는다. 여기에 숫자를 직접 쓰지 않는다.
- 일정이 바뀌면 예약을 다시 만든다. 지난 일정의 알림이 남아 울리지 않게 한다.

## 구현 방식

- 예약 만들기는 순수 함수다 — 일정과 현재 시각을 받아 예약 목록을 돌려준다. 브라우저 API는 실행
  계층에서만 쓴다.
- 병원 일정 알림은 숙소에서 출발해야 하는 시각을 기준으로 한다. 직전 외출이 병원에서 끝나는 날은
  복귀 마감 알림이 그 역할을 대신하므로 중복해서 만들지 않는다.
- 복약은 '숙소에서 복용'과 '숙소 밖 복용'의 시점이 다르다. 앞은 미리, 뒤는 그 시각에 알린다.
- 마감 지남 알림은 두 종류다. `RETURN_PASSED`(환자 외출의 복귀 마감)와 `COMPANION_RETURN_PASSED`(보호자 기기,
  가장 최근에 가져온 보호자 사본의 오늘(KST) 하루에 담긴 환자 복귀 마감). 마감 시각에 울리고, 늦게 깨어나도
  `expiresAt` = 마감 + 60분까지는 낸다. 때가 된 id 는 밀려서 내지 않은 것까지 모두 저장소 `overdueSeen` 에 남겨,
  앱을 다시 열어도 다시 내지 않는다.
- 보호자 마감 지남(`COMPANION_RETURN_PASSED`)의 알림 칸 태그는 서버 푸시와 같은 `sh-watch-<날짜>-<HH:MM>-<구분 값>`이다(R4). 조립은
  서버 푸시 문구(`lib/server/watch/text.js`)와 같은 함수 `watchNotificationTag`(`src/guardian/watchTag.js`)이고 `notificationTagOf`가
  부른다. 태그 문자열을 여기서 따로 조립하지 않는다. 구분 값은 그 지켜보기 보호자 구독의 `subId`를 줄인 8자다(`watchTagPart`).
  - 구분 값은 실행기가 낼 때 정한다(`runtime.js`의 `deliverOptions`): 예약을 만든 사본의 `watchId`로 이 계정 구독 기록
    (`store.readGuardianPush()`의 `subs`)에서 `subId`를 찾아 계산하고, `client.js`의 `deliver`가 `watchTagPart`로 `deliverToDevice`에
    넘긴다. 찾기는 구독 실행기와 같은 `subOf`(`lib/store/guardianPush.js`)다. 낼 때 읽으므로 다시 구독해 바뀐 `subId`를 따르고 보기
    전용에서도 읽는다.
  - 사본에 `watchId`가 없거나(구독 기록을 읽지 않는다), 그 지켜보기의 구독 기록이 없거나, 읽다 던지면 `null`이다. 그때는 구분 값 없는
    옛 모양 `sh-watch-<날짜>-<HH:MM>`으로 낸다. 운영 스위치가 꺼진 동안은 구독 기록이 생길 수 없어 늘 이 모양이다.
  - 어느 모양이든 서비스 워커로 낼 때 같은 태그 알림이 떠 있으면 내지 않아 같은 마감의 두 알림이 알림 칸에서 한 줄이 된다(떠 있는지
    묻기는 1초 `TAG_CHECK_TIMEOUT_MS`, 답이 없으면 낸다). 한 기기에서 구독한 다른 환자의 같은 분 알림과는 구분 값이 달라 서로 갈아
    끼우지 않는다. 예약과 늦은 알림 창은 서버 알림 계획 결정 15대로 그대로이고, 복귀 확인과도 무관하게 울린다.
  - 기기 기록의 `subId`가 서버의 지금 구독과 어긋난 동안에는 같은 환자의 두 알림이 두 줄이 된다. 남는 틈은
    `docs/engineering-notes.md` '보호자 마감 태그의 구분 값은 구독 id를 따른다'에 있다.
- 환자 마감 지남(`RETURN_PASSED`)은 `sharedBackTag`가 참일 때만 서버 환자 마감 알림(결정 21)과 같은 `sh-back-<날짜>-<HH:MM>`
  (`backNotificationTag`)으로 내고, 같은 태그 알림이 떠 있으면 내지 않는다. 참이 되는 때는 이 계정에 켜진(`pendingOff`가 거짓인)
  환자 마감 알림 기록이 있고 그 `watchId`가 `ON`인 지켜보기와 같을 때다(`runtime.js`의 `deliverOptions`, 읽다 실패하면 거짓). 판정은
  구독 실행기와 같은 `isPatientPushOn(record, { watch })`(`lib/store/patientPush.js`)다.
  `client.js`의 `deliver`가 이 값을 `deliverToDevice`에 넘긴다. 거짓이거나 넘기지 않으면 예약 id 태그로 내고, 예전과 달리 떠
  있는지 묻지 않는다(그 태그를 쓰는 알림은 자기 자신뿐이다). 서버 환자 마감 알림은 `renotify` 없이 오므로 기기 알림이 먼저면
  푸시가 소리 없이 문구만 바꾸고, 푸시가 먼저면 기기 알림이 건너뛴다. 그 밖의 환자 알림(60·30분 전 등)은 늘 예약 id 태그다.
- 외출 중 재계획으로 즉시 복귀가 켜져 마감이 지금으로 당겨진 외출만 `RETURN_PASSED` 를 만들지 않는다(`returnNow` 이고 사유에
  `OUTING_OVERDUE`, 그 외출의 `slackMin < 0`). 그 마감은 실제 마감 시각이 아니다. 같은 날의 다른 외출, `PATIENT_RECALLED`·
  `PLAN_REVOKED`·`PLAN_EXPIRED` 로 즉시 복귀가 켜진 날의 외출은 실제 마감이 남아 있으므로 그대로 만든다(`isOverdueClampedDay`).
- 앱 안 배너는 스위치와 상관없이 늘 바뀐다. 스위치(`prefs.notifications`)는 기기 알림만 막는다.
- 기기 알림을 누르면 서비스 워커가 알림 `data.url` 의 화면을 연다. 허용 목록(`/today`, `/g`) 밖이면 `/today` 를 연다.
  서비스 워커 없이 생성자로 낸 알림은 `onclick` 이 같은 허용 목록(`notificationClickPath`)으로 창을 옮긴다.
- 보호자 구독 실행기는 하나다(`createGuardianPush`, 브라우저에서는 `client.js`의 `getGuardianPush`, 시작은 알림 배너
  `components/pwa/NotificationBanner.js`). 무엇을 할지는 순수 함수가 정한다: 지원 판별 `pushSupport.js`(사용자 에이전트를 읽지 않는다),
  다시 맞추기와 상태 조회 시각 `guardianPushPlan.js`(`planReconcile`, `statusTimes`). 동작은 약속 줄 하나에 한 번에 하나씩 돌고
  (같은 기기의 탭 사이에서도: Web Locks `safehour-guardian-push` 안에서 기록을 다시 읽어 정하고 60초까지만 붙잡는다. 없으면 탭
  안에서만), 같은 지켜보기의 동작이 도는 중이면 그 약속을 돌려준다(`getState(watchId).busy`). 기다린 뒤의 기록 쓰기는 `store.updateGuardianPush`만 쓴다.
  줄의 일은 잠금을 얻은 뒤 시작하기 전에 `store.recheckAccount()`를 부른다(다른 탭의 계정 바뀜, `lib/trip/watchSync.js`와 같다).
  브라우저 푸시 호출(`getRegistration`, `getSubscription`, `unsubscribe`)은 하나에 `BROWSER_PUSH_TIMEOUT_MS`(10초), `subscribe`는
  `BROWSER_SUBSCRIBE_TIMEOUT_MS`(30초)까지 주입 타이머로 기다리고 넘기면 그 호출의 실패다(`AbortSignal.timeout`을 쓰지 않는다).
  다시 맞추기는 다시 `POST` 전에 그 지켜보기의 상태를 먼저 묻고(조회가 실패하면 이번에는 보내지 않고, 2분 안에 실패한 조회가 있으면
  묻지도 않는다) 기록을 다시 읽어 정한다. 다시 받기는 있는 브라우저 구독을 지우고 새로 구독해 `POST`한다(다시 켜기와 같다). 이 기기의
  다른 계정이 그 구독을 쓰면(`store.guardianPushElsewhere()`) 지우지 않고 켜기처럼 고른다.
  요청 규칙은 `docs/contracts.md` 'A-3 클라이언트가 지키는 것'. 요청 간격(`CONFIG_TTL_MS`, `STATUS_POLL_MS` 등)은 알림 시점이 아니라
  실행기 상수다. 상태 조회의 마감 뒤 시각은 기본값 파일의 `serverPushGraceMin`을 읽는다(마감 + 11분).
- 환자 마감 알림(결정 21)은 따로 실행기를 두지 않고 위 실행기가 같은 줄, 같은 Web Lock, 같은 브라우저 구독으로 다룬다(동작
  `turnOnPatient`, `turnOffPatient`, 다시 맞추기의 환자 단계와 계획 함수 `planPatientReconcile`). 요청 규칙은 `docs/contracts.md` '환자
  마감 알림 클라이언트가 지키는 것'이다.
  - 켜짐: 켜진(`pendingOff`가 거짓인) 환자 기록 `patientPush`가 같은 계정의 `ON`인 지켜보기와 같은 `watchId`일 때다. 켜진 환자 기록
    판정은 저장소의 `isPatientPushOn` 하나이고, 자리마다 다른 것은 지켜보기를 보는가뿐이라 인자로 고른다. 켜짐 표시(`patientLive`),
    알림 칸 태그 공유, 켜기 전에 켜진 기록이 있었는가(`hadLive`)는 `{ watch }`로 지켜보기가 `ON`이고 `watchId`가 같아야 하고, 브라우저
    구독의 사용자 판단은 `{ ignoreWatch: true }`로 지켜보기를 보지 않는다. 결과 줄과 도는 중 표시는 열쇠 `PATIENT_KEY`(`'patient'`)
    하나에 두고, 결과 값은 `PUSH_RESULT`를 그대로 쓴다. `PUSH_RESULT.OFF_LOCAL`은 환자 쪽에서만 나오고 보호자 결과 표에는 없다.
  - 켜기: 쓰기 가능, 지원, 지켜보기 `ON`을 권한 요청 전에 보고(막히면 요청 0건), 첫 `await` 전에 권한 요청을 시작한다(기기 알림
    스위치도 켠다). 쓰기 토큰은 보내기 직전에 지켜보기에서 읽고, 기록의 `vapidKey`는 설정의 공개키 값에서만 온다.
  - 끄기: 기록을 끄는 중으로 쓰고, 이 기기의 마지막 사용자면 브라우저 구독을 지운 뒤 해지를 보낸다. 200·404면 기록을 지워
    `OFF_DONE`이다. 400이면 서버가 지운 것이 아니지만 다시 보내도 같으므로 기록을 지우고 `OFF_LOCAL`(이 휴대폰에서만 끔)이다. 그 밖은
    `OFF_PENDING`이고 다음 다시 맞추기가 다시 보낸다. 쓰기 가능할 때만이고 서버 알림 스위치와 무관하다.
  - 브라우저 구독 나눠 쓰기: 마지막 사용자 판단 세 곳(`deviceHasSubs`, `chooseSubscription`의 `ownMatch`,
    `store.guardianPushElsewhere()`)이 켜진 환자 기록을 센다(셋 다 `isPatientPushOn(record, { ignoreWatch: true })`). 끄는 중 기록은 세지
    않는다. 환자 켜기는 보호자가 쓰는 구독을 다시 쓰고,
    한쪽을 꺼도 다른 쪽이 켜져 있으면 브라우저 구독은 남는다.
  - 계정 바뀜: 모든 기다림 뒤와 요청 직전에 계정과 쓰기 가능을 다시 본다. 예외는 끄기의 해지 하나로, 브라우저 구독을 지운 뒤 계정을
    다시 보지 않고 보낸다(앞 계정 자신의 구독을 지우는 해지다).
  - 되돌림 해지(`postRemind`): 서버에 구독이 생겼을 수 있는데(200, 또는 응답을 잃었을 수 있는 `NETWORK`·`UNAVAILABLE`) 기록을 쓰지 않고
    끝나면 읽어 둔 토큰으로 해지를 잠금 안에서 한 번 보낸다. 보내기 전에 켜진 기록이 있었으면(다시 맞추기, 다시 켜기, 켜진 채 켜기)
    해지하지 않는다(`docs/engineering-notes.md` '계정을 바꾸면 앞 계정의 환자 마감 알림이 계속 온다'). 그 해지마저 끝나지 않으면(연결
    실패, 5xx 등. 200·404·400이면 끝난 것이다) 계정이 같고 쓰기 가능하고 지켜보기의 `watchId`와 쓰기 토큰이 같고 그사이 켜진 기록이
    생기지 않았을 때만 이번 시도의 주소 해시와 설정 키로 끄는 중 기록(`pendingOff: true`)을 쓴다. 다시 맞추기의 해지 다시 보내기
    (`UNREMIND`)가 이어받고, 켜기 결과는 바꾸지 않는다(응답을 잃은 켜기면 `NETWORK`·`UNAVAILABLE`. `docs/engineering-notes.md` '켜기
    응답을 잃고 되돌림 해지도 닿지 않으면 끄는 중 기록이 남는다').
  - 결과 분류(`remindFailureOf`): 404는 `GONE`이고 기록을 쓰지 않는다(보호자 `gone`도 쓰지 않는다). 세션을 보지 않는 경로라 401은 오지
    않고, 오면 `UNAVAILABLE`이다.
  - 다시 맞추기와 다시 켜기: 보호자 구독이 없어도 켜진 환자 기록이 있으면 돈다. 키가 같고 주소 해시나 언어가 다르면 같은 브라우저
    구독으로만 다시 `POST`한다(앱 실행당 계정마다 한 번, 상태를 먼저 묻지 않는다). 키가 다르거나 브라우저 구독이 없으면 다시 켜기
    필요이고, '다시 켜기'(`renew`)가 환자 구독도 다시 보낸다. 다시 켜기 표시는 두 값이다: 환자 상태(`getPatientState().renewNeeded`)는
    환자 계획(`planPatientReconcile`)만 보고, 보호자 상태는 보호자 계획과 환자 계획의 논리합이다(브라우저 구독이 하나라서). 보호자 기록이 묵었다고 맞는 환자 기록에 다시 켜기를 보이지 않는다. 바탕 길은 환자 결과 줄로 `PERMISSION_LOST`, `GONE`,
    `OFF_LOCAL`만 남긴다. 권한을 잃어 끈 것이면 해지가 400이어도 `PERMISSION_LOST`가 앞선다. 계기 주제에 `patientPush`,
    `guardianWatch`가 더해졌다.
  - 화면 훅 `usePatientPush()`: `{ state, turnOn, turnOff, renew }`. `state`는 `getPatientState()`(식별 값, 쓰기 토큰, 구독 주소를 담지
    않는다)이고 서버 렌더링 중에는 `IDLE_PATIENT_STATE`다. 마운트할 때와 같은 화면에서 저장소 주제 `guardianWatch`가 바뀔 때
    `preparePatient()`(설정 읽기와 서비스 워커 미리 확인, 권한·구독은 요청하지 않는다)를 부른다. `turnOn`과 `renew`는 누름 처리기 안에서
    곧바로 부른다. 이 훅을 부르는 화면 파일은 `components/settings/PatientPushItem.js` 하나다.

## 테스트

- 만들어진 문구에 조건·병원·복약 관련 낱말이 없는지 단언한다.
- 외출·복약·병원 일정이 섞인 하루로 예약 목록을 만들어 개수와 시점을 확인한다.
- 일정을 바꿨을 때 예전 예약이 남지 않는지 확인한다.
- 보호자 구독 실행기(`test/notify-guardian-push.test.js`), 다시 맞추기·상태 조회 시각(`test/notify-guardian-push-plan.test.js`), 지원
  판별(`test/notify-push-support.test.js`), 마감 지남 태그와 같은 태그 건너뛰기(`test/notify-device.test.js`, `test/notify-runtime.test.js`).
- 보호자 마감 태그: 조립과 구분 값(`test/guardian-watch-tag.test.js`), 서버 `pushPayload`와 같은 태그인지(`test/notify-device.test.js`),
  진짜 구독 응답과 진짜 예약 처리로 이은 태그(`test/watch-client-seam.test.js`), 운영 스위치가 꺼진 기기의 동작이 그대로인지와 구분 값을
  낼 때 읽는지(`test/notify-runtime.test.js`, `test/notify-client.test.js`), 다시 `POST` 뒤의 태그(`test/notify-guardian-push.test.js`).
- 환자 마감 알림은 같은 실행기 시험의 `describe('환자 마감 알림')`(켜기·끄기, 브라우저 구독 나눠 쓰기, 되돌림 해지, 다시 맞추기, 다시 켜기,
  보기 전용, 결과 줄 열쇠, 해지 400의 `OFF_LOCAL`, 응답을 잃은 켜기의 끄는 중 기록, 환자 다시 켜기 표시)과 `planPatientReconcile` 시험
  (`test/notify-guardian-push-plan.test.js`)이 본다. 켜진 환자 기록 판정은 `test/store-patient-push.test.js`의 `isPatientPushOn` 묶음이
  본다.
