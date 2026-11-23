// settings 이름공간 — 설정(/settings)·더보기(/more): 언어·알림·동의 철회·이 기기에서 내 정보 지우기 (AX-303 · AX-318)
//
// 형식과 쓰기 규칙은 ./index.js 머리 주석을 따른다.
// '내 정보 지우기'(ClearSessionButton)의 기존 키 접두사 `clear.` 을 그대로 쓴다.
// 새 키는 `settings.` 으로 시작한다.
// ja·zh: 검수 전 번역 — 사람 검수 필요

/** 일반 화면 문구 */
export const messages = {
  // ── 내 정보 지우기 (AX-210 → AX-318: 기기 저장소 전체 삭제 + 로그아웃) ──
  'clear.cta': {
    ko: '이 기기에서 내 정보 지우기',
    en: 'Delete my data from this device',
    ja: 'この端末から自分の情報を削除',
    zh: '从此设备删除我的信息',
  },
  'clear.note': {
    ko: '체류·조건·일정은 이 기기에만 저장됩니다. 서버에는 저장되지 않습니다.',
    en: 'Your stay, conditions and plans are stored on this device only. Nothing is stored on our server.',
    ja: '滞在・条件・予定はこの端末にのみ保存されます。サーバーには保存されません。',
    zh: '停留信息、条件和行程只保存在此设备上，不会保存在服务器上。',
  },
  // 이 기기에 서버 알림 레코드(ON·REPLACED)가 있을 때 clear.note 대신 보인다(components/settings/serverPushView.js clearNoteKey)
  'clear.noteServerPush': {
    ko: "체류·조건·일정은 이 기기에만 저장됩니다. 서버 알림을 켜 두면 날짜별 복귀 마감 시각과 '돌아왔어요' 기록이 서버에 저장됩니다.",
    en: 'Your stay, conditions and plans are stored on this device only. While server alerts are on, the return deadline times for each day and your “I’m back” records are stored on our server.',
    ja: '滞在・条件・予定はこの端末にのみ保存されます。サーバー通知をオンにしている間は、日ごとの帰着期限の時刻と「戻りました」の記録がサーバーに保存されます。',
    zh: '停留信息、条件和行程只保存在此设备上。开启服务器提醒期间，每天的返回截止时间和“我已返回”记录会保存在服务器上。',
  },
  'clear.question': {
    ko: '이 기기에 저장된 체류·조건·일정·보호자 사본을 모두 지우고 로그아웃할까요? 언어 설정만 남습니다. 되돌릴 수 없습니다.',
    en: 'Delete your stay, conditions, plans and companion copies from this device and sign out? Only your language setting is kept. This cannot be undone.',
    ja: 'この端末に保存された滞在・条件・予定・同行者用の写しをすべて削除してログアウトしますか？言語の設定だけが残ります。元に戻すことはできません。',
    zh: '要删除此设备上保存的停留信息、条件、行程和陪同者副本并退出登录吗？只保留语言设置。删除后无法恢复。',
  },
  'clear.confirm': { ko: '지우기', en: 'Delete', ja: '削除する', zh: '删除' },
  'clear.cancel': { ko: '취소', en: 'Cancel', ja: 'キャンセル', zh: '取消' },
  'clear.working': { ko: '지우는 중…', en: 'Deleting…', ja: '削除しています…', zh: '正在删除…' },
  'clear.done': {
    ko: '이 기기에서 내 정보를 지웠어요. (지운 항목 {count}개)',
    en: 'Your data has been deleted from this device. ({count} items deleted)',
    ja: 'この端末から自分の情報を削除しました。（削除した項目 {count} 件）',
    zh: '已从此设备删除您的信息。（已删除 {count} 项）',
  },
  'clear.partial': {
    ko: '일부 항목을 지우지 못했어요. 다시 시도해 주세요.',
    en: 'Some items could not be deleted. Please try again.',
    ja: '一部の項目を削除できませんでした。もう一度お試しください。',
    zh: '部分项目未能删除。请重试。',
  },
  'clear.loggedOut': {
    ko: '로그아웃했어요.',
    en: 'You have been signed out.',
    ja: 'ログアウトしました。',
    zh: '已退出登录。',
  },
  'clear.logoutPending': {
    ko: '로그아웃은 인터넷에 연결되면 마무리됩니다. 그때까지 이 기기는 로그인하지 않은 상태로 보입니다.',
    en: 'Signing out will finish once you are back online. Until then this device is treated as signed out.',
    ja: 'ログアウトはインターネットに接続したときに完了します。それまでこの端末はログインしていない状態として扱われます。',
    zh: '退出登录将在联网后完成。在此之前，此设备按未登录状态处理。',
  },
  'clear.goHome': { ko: '처음 화면으로', en: 'Go to the start screen', ja: '最初の画面へ', zh: '返回首页' },

  // ── 설정 (/settings) ──
  'settings.header': { ko: '설정', en: 'Settings', ja: '設定', zh: '设置' },
  'settings.langTitle': { ko: '언어', en: 'Language', ja: '言語', zh: '语言' },
  'settings.langHint': {
    ko: '화면 언어를 바꿔요. 이 기기에만 저장되고, 내 정보를 지워도 남아요.',
    en: 'Changes the display language. It is saved on this device only and kept when you delete your data.',
    ja: '画面の言語を変更します。この端末にだけ保存され、自分の情報を削除しても残ります。',
    zh: '更改显示语言。只保存在此设备上，删除个人信息后也会保留。',
  },
  'settings.notifyTitle': { ko: '알림', en: 'Notifications', ja: '通知', zh: '通知提醒' },
  'settings.notifyToggle': {
    ko: '복귀·복약·병원 일정 알림 받기',
    en: 'Reminders for return, medication and appointments',
    ja: '帰着・服薬・病院の予定の通知を受け取る',
    zh: '接收返回、服药和医院预约提醒',
  },
  'settings.notifyHint': {
    ko: '켤 때만 브라우저가 알림 권한을 물어요.',
    en: 'Your browser asks for permission only when you turn this on.',
    ja: 'オンにしたときだけ、ブラウザが通知の許可を求めます。',
    zh: '只有在开启时，浏览器才会请求通知权限。',
  },
  'settings.notifyOn': { ko: '알림을 켰어요.', en: 'Reminders are on.', ja: '通知をオンにしました。', zh: '已开启提醒。' },
  'settings.notifyOff': { ko: '알림을 껐어요.', en: 'Reminders are off.', ja: '通知をオフにしました。', zh: '已关闭提醒。' },
  'settings.notifyUnsupported': {
    ko: '이 브라우저는 알림을 지원하지 않아 켤 수 없어요.',
    en: 'This browser does not support notifications, so reminders cannot be turned on.',
    ja: 'このブラウザは通知に対応していないため、オンにできません。',
    zh: '此浏览器不支持通知，因此无法开启提醒。',
  },
  'settings.notifyDenied': {
    ko: '알림 권한이 허용되지 않아 켜지 못했어요. 브라우저 설정에서 허용한 뒤 다시 켜 주세요.',
    en: 'Notification permission was not given, so reminders are still off. Allow it in your browser settings, then turn this on again.',
    ja: '通知が許可されなかったため、オンにできませんでした。ブラウザの設定で許可してから、もう一度オンにしてください。',
    zh: '未获得通知权限，因此提醒仍未开启。请在浏览器设置中允许后再重新开启。',
  },
  // 보기 전용의 이유가 오프라인일 때: 로그인을 권하지 않고 사실과 할 일만 적는다(설정 화면과 받은 일정의 알림 스위치가 함께 쓴다, 사용성 점검 D2 · C2)
  'settings.offlineNote': {
    ko: '인터넷 연결이 없어 지금은 바꿀 수 없어요. 다시 연결된 뒤에 바꿔 주세요.',
    en: 'You are offline, so this cannot be changed right now. Please change it after you reconnect.',
    ja: 'インターネットに接続されていないため、今は変更できません。再接続してから変更してください。',
    zh: '当前未连接网络，暂时无法更改。请在重新连接后再更改。',
  },
  'settings.readOnlyNote': {
    ko: '보기 전용에서는 바꿀 수 없어요. 로그인하면 바꿀 수 있어요.',
    en: 'This cannot be changed in view-only mode. Sign in to change it.',
    ja: '閲覧専用では変更できません。ログインすると変更できます。',
    zh: '只读模式下无法更改。登录后即可更改。',
  },
  'settings.saveFailed': {
    ko: '저장하지 못했어요. 다시 시도해 주세요.',
    en: 'Could not save. Please try again.',
    ja: '保存できませんでした。もう一度お試しください。',
    zh: '未能保存。请重试。',
  },
  'settings.consentTitle': {
    ko: '민감정보 동의',
    en: 'Consent to sensitive information',
    ja: '要配慮情報への同意',
    zh: '敏感信息同意',
  },
  'settings.consentAgreed': {
    ko: '{date}에 동의했어요.',
    en: 'You agreed on {date}.',
    ja: '{date} に同意しました。',
    zh: '您已于 {date} 同意。',
  },
  'settings.consentNone': {
    ko: '동의하지 않은 상태예요. 본인 체크 입력과 병원 연동을 쓰려면 조건 화면에서 동의하세요.',
    en: 'You have not agreed. To enter your own check or link a hospital, agree on the Conditions screen.',
    ja: '同意していない状態です。セルフチェックの入力や病院連携を使うには、条件の画面で同意してください。',
    zh: '您尚未同意。如需填写自查项目或关联医院，请在条件页面同意。',
  },
  'settings.consentWithdraw': { ko: '동의 철회', en: 'Withdraw consent', ja: '同意を撤回', zh: '撤回同意' },
  'settings.consentSheetTitle': {
    ko: '민감정보 동의를 철회할까요?',
    en: 'Withdraw your consent?',
    ja: '要配慮情報への同意を撤回しますか？',
    zh: '要撤回敏感信息同意吗？',
  },
  'settings.consentConfirm': { ko: '철회하기', en: 'Withdraw', ja: '撤回する', zh: '确认撤回' },
  'settings.cancel': { ko: '취소', en: 'Cancel', ja: 'やめる', zh: '取消操作' },
  'settings.consentDone': {
    ko: '동의를 철회했어요. 본인 체크 기간 {periods}개와 병원 연동 지침 {plans}개를 지웠어요.',
    en: 'Consent withdrawn. {periods} self-check periods and {plans} linked hospital plans were deleted.',
    ja: '同意を撤回しました。セルフチェックの期間 {periods} 件と病院連携の指示 {plans} 件を削除しました。',
    zh: '已撤回同意。已删除 {periods} 个自查期间和 {plans} 份医院关联指引。',
  },
  'settings.consentFailed': {
    ko: '철회하지 못했어요. 다시 시도해 주세요.',
    en: 'Could not withdraw consent. Please try again.',
    ja: '撤回できませんでした。もう一度お試しください。',
    zh: '未能撤回同意。请重试。',
  },
  'settings.conditionsLink': {
    ko: '조건 화면으로 가기',
    en: 'Go to Conditions',
    ja: '条件の画面へ移動',
    zh: '转到条件页面',
  },
  'settings.dataTitle': { ko: '내 정보', en: 'Your data', ja: '自分の情報', zh: '我的信息' },

  // ── 서버 알림 (계획 2026-11-15 Task 10). 스위치가 켜져 있거나 이 기기에 지켜보기가 있을 때만 보인다 ──
  'settings.serverPushTitle': { ko: '서버 알림', en: 'Server alerts', ja: 'サーバー通知', zh: '服务器提醒' },
  'settings.serverPushOn': {
    ko: '서버 알림이 켜져 있어요.',
    en: 'Server alerts are turned on.',
    ja: 'サーバー通知はオンになっています。',
    zh: '服务器提醒已开启。',
  },
  'settings.serverPushReplaced': {
    ko: '다른 기기에서 서버 알림을 다시 설정했어요.',
    en: 'Server alerts were set up again on another device.',
    ja: '別の端末でサーバー通知が設定し直されました。',
    zh: '服务器提醒已在其他设备上重新设置。',
  },
  'settings.serverPushOff': {
    ko: '서버 알림이 꺼져 있어요. 보호자 링크를 만들 때 켤 수 있어요.',
    en: 'Server alerts are turned off. You can turn them on when you create a guardian link.',
    ja: 'サーバー通知はオフになっています。付き添い者用リンクを作成するときにオンにできます。',
    zh: '服务器提醒已关闭。您可以在创建陪同者链接时开启。',
  },
  'settings.serverPushTurnOff': { ko: '서버 알림 끄기', en: 'Turn off server alerts', ja: 'サーバー通知をオフにする', zh: '关闭服务器提醒' },
  // 끄기 확인 시트 제목(본문은 safety 의 settings.serverPushTurnOffBody, 화면 검토 M6)
  'settings.serverPushTurnOffTitle': {
    ko: '서버 알림을 끌까요?',
    en: 'Turn off server alerts?',
    ja: 'サーバー通知をオフにしますか？',
    zh: '要关闭服务器提醒吗？',
  },
  'settings.serverPushTurnedOff': {
    ko: '서버 알림을 껐어요. 보호자에게 링크를 다시 보내면 반영돼요.',
    en: 'Server alerts are off. Send the link to your guardian again to update their copy.',
    ja: 'サーバー通知をオフにしました。付き添い者にリンクを送り直すと反映されます。',
    zh: '已关闭服务器提醒。重新向陪同者发送链接后即可更新。',
  },
  'settings.serverPushRemoveAll': {
    ko: '서버에 남은 내 정보 지우기',
    en: 'Delete my data left on the server',
    ja: 'サーバーに残っている自分の情報を削除',
    zh: '删除服务器上留存的我的信息',
  },
  'settings.serverPushRemoveConfirm': {
    ko: "이 계정으로 서버에 남은 서버 알림 정보(날짜별 복귀 마감 시각, '돌아왔어요' 기록, 보호자 알림 받기 등록)를 모두 지울까요? 다른 기기에서 켠 서버 알림도 함께 꺼져요. 되돌릴 수 없어요.",
    en: 'Delete all server alert information left on the server for this account (return deadline times for each day, “I’m back” records, and your guardian’s alert sign-up)? Server alerts turned on from other devices are turned off too. This cannot be undone.',
    ja: 'このアカウントでサーバーに残っているサーバー通知の情報（日ごとの帰着期限の時刻、「戻りました」の記録、付き添い者の通知受け取りの登録）をすべて削除しますか？ほかの端末でオンにしたサーバー通知も一緒にオフになります。元に戻すことはできません。',
    zh: '要删除此账号在服务器上留存的全部服务器提醒信息（每天的返回截止时间、“我已返回”记录、陪同者的提醒接收登记）吗？在其他设备上开启的服务器提醒也会一并关闭。删除后无法恢复。',
  },
  'settings.serverPushRemoved': {
    ko: '서버에서 서버 알림 정보를 지웠어요. (지운 서버 알림 {count}개)',
    en: 'Server alert information was deleted from the server. ({count} server alerts deleted)',
    ja: 'サーバーからサーバー通知の情報を削除しました。（削除したサーバー通知 {count} 件）',
    zh: '已从服务器删除服务器提醒信息。（已删除 {count} 项服务器提醒）',
  },
  'settings.serverPushRemoveLogin': {
    ko: 'Google 또는 카카오로 로그인해야 지울 수 있어요.',
    en: 'To delete it, sign in with Google or Kakao.',
    ja: '削除するには、GoogleまたはKakaoでログインしてください。',
    zh: '需要使用 Google 或 Kakao 登录后才能删除。',
  },
  'settings.serverPushRemoveFailed': {
    ko: '지우지 못했어요. 잠시 뒤 다시 해 주세요.',
    en: 'It could not be deleted. Please try again later.',
    ja: '削除できませんでした。しばらくしてからもう一度お試しください。',
    zh: '未能删除。请稍后重试。',
  },

  // ── 서버 알림 절의 '앱이 닫혀 있어도 마감 알림 받기' 항목 (계획 2026-11-18 Task 7, ja·zh 검수 전) ──
  // 버튼 이름, 아이폰 넷째 단계, 결과 줄. 전달 상태를 말하는 문장은 safety 블록에 있다(components/settings/patientPushView.js)
  'settings.patientPushTitle': {
    ko: '앱이 닫혀 있어도 마감 알림 받기',
    en: 'Get return time alerts even when the app is closed',
    ja: 'アプリが閉じていても戻り期限の通知を受け取る',
    zh: '应用关闭时也接收返回截止提醒',
  },
  // 아이폰 Safari 탭: guardian.pushIosStep1~3 다음 넷째 단계(정한 값 22)
  'settings.patientPushIosStep4': {
    ko: '홈 화면 앱은 Safari와 저장 공간이 따로라, 체류와 서버 알림을 홈 화면 앱에서 다시 설정한 뒤 이 항목을 켜세요.',
    en: 'The Home Screen app keeps its data separately from Safari, so set up your stay and server alerts again in the Home Screen app, then turn this on.',
    ja: 'ホーム画面のアプリはSafariと保存領域が別なので、ホーム画面のアプリで滞在とサーバー通知を設定し直してから、この項目をオンにします。',
    zh: '主屏幕应用与Safari的存储空间是分开的，请在主屏幕应用中重新设置停留信息和服务器提醒，然后开启此项。',
  },
  'settings.patientPushRenew': {
    ko: '다시 켜기',
    en: 'Turn on again',
    ja: 'もう一度オンにする',
    zh: '重新开启',
  },
  'settings.patientPushReload': {
    ko: '새로 고침',
    en: 'Reload',
    ja: '再読み込み',
    zh: '刷新',
  },
  'settings.patientPushDenied': {
    ko: '이 브라우저에서 알림이 차단돼 있어요. 브라우저 설정에서 SafeHour 알림을 허용한 뒤 다시 켜 주세요.',
    en: 'Notifications are blocked in this browser. Allow notifications for SafeHour in your browser settings, then turn this on again.',
    ja: 'このブラウザでは通知がブロックされています。ブラウザの設定でSafeHourの通知を許可してから、もう一度オンにしてください。',
    zh: '此浏览器已阻止通知。请在浏览器设置中允许SafeHour的通知后再重新开启。',
  },
  'settings.patientPushUnsupported': {
    ko: '이 브라우저에서는 앱이 닫혀 있을 때 알림을 받을 수 없어요.',
    en: "This browser can't get alerts while the app is closed.",
    ja: 'このブラウザでは、アプリが閉じているときに通知を受け取れません。',
    zh: '此浏览器无法在应用关闭时接收提醒。',
  },
  'settings.patientPushSwNotReady': {
    ko: '앱을 새로 고친 뒤 다시 켜 주세요.',
    en: 'Reload the app, then turn this on again.',
    ja: 'アプリを再読み込みしてから、もう一度オンにしてください。',
    zh: '请刷新应用后再重新开启。',
  },
  'settings.patientPushFailed': {
    ko: '이 휴대폰에서 알림 주소를 만들지 못했어요. 앱을 새로 고친 뒤 다시 시도해 주세요.',
    en: "This phone couldn't create an alert address. Reload the app and try again.",
    ja: 'このスマートフォンで通知先を作成できませんでした。アプリを再読み込みしてから、もう一度お試しください。',
    zh: '此手机未能创建通知接收地址。请刷新应用后再试。',
  },
  'settings.patientPushRateLimited': {
    ko: '요청이 많아 지금은 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.',
    en: "Too many requests, so this didn't turn on. Please try again in a little while.",
    ja: 'リクエストが多いため、今はオンにできませんでした。しばらくしてから、もう一度お試しください。',
    zh: '请求过多，暂时无法开启。请稍后再试。',
  },
  'settings.patientPushNetwork': {
    ko: '연결되지 않아 켜지 못했어요. 연결된 뒤 다시 시도해 주세요.',
    en: "You're offline, so this didn't turn on. Try again once you're connected.",
    ja: '接続されていないため、オンにできませんでした。接続してから、もう一度お試しください。',
    zh: '未连接网络，无法开启。请连接后再试。',
  },
  'settings.patientPushUnavailable': {
    ko: '지금 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.',
    en: "Couldn't turn this on right now. Please try again later.",
    ja: '今はオンにできませんでした。しばらくしてから、もう一度お試しください。',
    zh: '暂时无法开启。请稍后再试。',
  },
  // 실행기 결과 GONE(404): 이 휴대폰의 서버 알림 정보가 서버에 없다(다른 기기가 다시 설정했을 수 있다).
  // 켜기 실패뿐 아니라 받는 중에 다시 맞추기·다시 켜기가 남기기도 해서 켜기와 무관하게 읽히게 쓴다(Task 7 검토, ja·zh 검수 전)
  'settings.patientPushGone': {
    ko: '서버에서 이 휴대폰의 서버 알림을 찾지 못했어요. 다른 기기에서 서버 알림을 다시 설정했을 수 있어요.',
    en: "The server couldn't find this phone's server alerts. Server alerts may have been set up again on another device.",
    ja: 'サーバーでこのスマートフォンのサーバー通知が見つかりませんでした。別の端末でサーバー通知が設定し直された可能性があります。',
    zh: '服务器上找不到此手机的服务器提醒。服务器提醒可能已在其他设备上重新设置。',
  },
  // 실행기 결과 OFF: 화면을 연 뒤 서버 알림 스위치가 꺼져 켜기·다시 켜기가 끝나지 못했다(절은 아직 켜져 있다고 보일 수 있다).
  // ja·zh 검수 전
  'settings.patientPushServerOff': {
    ko: '서버 알림이 지금 멈춰 있어 켜지 못했어요.',
    en: "Server alerts are paused right now, so this didn't turn on.",
    ja: 'サーバー通知が現在止まっているため、オンにできませんでした。',
    zh: '服务器提醒目前已暂停，因此无法开启。',
  },

  // ── 더보기 (/more) ──
  'settings.moreHeader': { ko: '더보기', en: 'More', ja: 'その他', zh: '更多' },
  'settings.moreMenuAria': { ko: '더보기 메뉴', en: 'More menu', ja: 'その他のメニュー', zh: '更多菜单' },
  'settings.moreGroupTools': { ko: '도구', en: 'Tools', ja: 'ツール', zh: '工具' },
  'settings.moreGroupInfo': { ko: '정보', en: 'Information', ja: '情報', zh: '信息' },
  'settings.moreCardsDesc': {
    ko: '식당·택시에서 보여 줄 한국어 문장',
    en: 'Korean sentences to show at restaurants and in taxis',
    ja: '飲食店やタクシーで見せる韓国語の文',
    zh: '在餐厅和出租车上出示的韩语句子',
  },
  // 보호자 사본이 이 기기에 있을 때만 도구 맨 위에 보인다(components/settings/moreMenu.js)
  'settings.moreReceived': { ko: '받은 일정 (보호자)', en: 'Received schedule (companion)', ja: '受け取った予定（同行者）', zh: '收到的日程（陪同者）' },
  'settings.moreReceivedDesc': {
    ko: '환자에게 받은 일정을 다시 열어요',
    en: 'Open the schedule you received from the patient again',
    ja: '患者から受け取った予定をもう一度開きます',
    zh: '再次打开从患者那里收到的日程',
  },
  'settings.moreGuardian': { ko: '보호자 링크', en: 'Companion link', ja: '同行者リンク', zh: '陪同者链接' },
  'settings.moreGuardianDesc': {
    ko: '일정 사본을 PIN으로 잠가 보호자에게 보내요',
    en: 'Send a PIN-locked copy of your plan to your companion',
    ja: '予定の写しをPINでロックして同行者に送ります',
    zh: '将行程副本用 PIN 锁定后发送给陪同者',
  },
  'settings.moreConditionsDesc': {
    ko: '본인 체크 기간과 병원 연동',
    en: 'Self-check periods and hospital link',
    ja: 'セルフチェックの期間と病院連携',
    zh: '自查期间与医院关联',
  },
  'settings.moreStay': {
    ko: '체류 정보 수정',
    en: 'Edit stay details',
    ja: '滞在情報の修正',
    zh: '修改停留信息',
  },
  'settings.moreStayDesc': {
    ko: '입국·출국, 숙소, 병원과 병원 일정',
    en: 'Arrival and departure, accommodation, hospitals and appointments',
    ja: '入国・出国、宿泊先、病院と病院の予定',
    zh: '入境与出境、住处、医院及医院预约',
  },
  'settings.moreSettingsDesc': {
    ko: '언어·알림·동의 철회·내 정보 지우기',
    en: 'Language, notifications, consent and deleting your data',
    ja: '言語・通知・同意の撤回・自分の情報の削除',
    zh: '语言、通知、撤回同意、删除个人信息',
  },
  'settings.morePrivacyDesc': {
    ko: '무엇을 받고 어디에 남기는지',
    en: 'What we ask for and where it is kept',
    ja: '何を受け取り、どこに残すか',
    zh: '我们收集什么、保存在哪里',
  },
};

/** 안전 문구 — 고지 */
export const safety = {
  'settings.notifyDisclosure': {
    ko: '앱이 완전히 닫혀 있으면 알림을 받지 못할 수 있습니다.',
    en: 'You may not receive notifications if the app is fully closed.',
    ja: 'アプリが完全に閉じていると、通知を受け取れないことがあります。',
    zh: '如果应用已完全关闭，您可能收不到通知。',
  },
  'settings.consentEffectIntro': {
    ko: '철회하면 다음이 일어납니다.',
    en: 'If you withdraw, the following happens.',
    ja: '撤回すると、次のようになります。',
    zh: '撤回后将发生以下情况。',
  },
  'settings.consentEffect1': {
    ko: '본인 체크 기간과 병원 연동 지침 사본(연결 코드 포함)을 이 기기에서 지웁니다.',
    en: 'Your self-check periods and the copies of linked hospital plans (including the link codes) are deleted from this device.',
    ja: 'セルフチェックの期間と、病院連携の指示の写し（連携コードを含む）をこの端末から削除します。',
    zh: '从此设备删除自查期间和医院关联指引的副本（包括关联代码）。',
  },
  'settings.consentEffect2': {
    ko: '수술·시술 날짜부터는 “동의 필요”로 바뀌어 일정이 만들어지지 않습니다. 그 전 날짜에는 조건 없는 일정만 만들어집니다.',
    en: 'From your procedure date onward, days change to “consent needed” and no plan is made. Days before that get plans without any conditions.',
    ja: '手術・施術の日以降は「同意が必要」に変わり、予定は作られません。それより前の日は、条件なしの予定だけが作られます。',
    zh: '从手术或治疗当天起，日期将变为“需要同意”，不会生成行程。在此之前的日期只生成不含条件的行程。',
  },
  'settings.consentEffect3': {
    ko: '일정을 다시 계산합니다. 지운 조건은 되돌릴 수 없어, 다시 동의한 뒤 새로 입력해야 합니다.',
    en: 'Your plan is recalculated. Deleted conditions cannot be restored — after agreeing again you need to enter them again.',
    ja: '予定を計算し直します。削除した条件は元に戻せないため、もう一度同意したあとで入力し直す必要があります。',
    zh: '将重新计算行程。已删除的条件无法恢复，重新同意后需要再次填写。',
  },
  // 서버 알림 상태 줄: 이 기기의 지켜보기가 켜져 있는데 서버가 스위치가 꺼졌다고 답했을 때(보호자에게 알림이 가지 않는다)
  'settings.serverPushPaused': {
    ko: '서버 알림이 지금 멈춰 있어요. 그동안 보호자에게 서버 알림이 가지 않아요.',
    en: 'Server alerts are paused right now. While they are paused, your guardian will not get server alerts.',
    ja: 'サーバー通知は現在止まっています。その間、付き添い者にサーバー通知は届きません。',
    zh: '服务器提醒目前已暂停。在此期间，陪同者不会收到服务器提醒。',
  },
  // 서버 알림 끄기 확인 시트 본문(화면 검토 M6). 보호자에게 알림이 가는지를 말하는 문장이다.
  // 서버에서 지우지 못하면 연결될 때까지 알림이 갈 수 있으므로(serverPushTurnOffPending) '지워진 뒤부터'라고 쓴다(검토 M6)
  'settings.serverPushTurnOffBody': {
    ko: '끄면 서버에서 정보가 지워진 뒤부터 보호자에게 서버 알림이 가지 않아요. 다시 켜려면 보호자 링크를 새로 만들어 보내야 해요.',
    en: 'If you turn them off, your guardian will stop getting server alerts once the information on the server is deleted. To turn them on again, you need to create and send a new guardian link.',
    ja: 'オフにすると、サーバーの情報が削除されたあとは、付き添い者にサーバー通知が届かなくなります。もう一度オンにするには、付き添い者用リンクを新しく作成して送る必要があります。',
    zh: '关闭后，服务器上的信息删除之后，陪同者就不会再收到服务器提醒。如需重新开启，需要重新创建并发送陪同者链接。',
  },
  // 서버 알림 끄기 결과 중 보호자에게 알림이 갈 수 있는지를 말하는 줄(계획 2026-11-15 Task 10, 작업 7 검토 반영)
  'settings.serverPushTurnOffPending': {
    ko: '이 기기에서는 껐어요. 서버에 남은 정보는 연결되면 지워요. 그 전까지는 보호자에게 알림이 갈 수 있어요.',
    en: 'Turned off on this device. The information left on the server will be deleted once you are connected. Until then, your guardian may still get alerts.',
    ja: 'この端末ではオフにしました。サーバーに残っている情報は、接続されたときに削除します。それまでは付き添い者に通知が届く可能性があります。',
    zh: '已在此设备上关闭。服务器上剩余的信息会在连接后删除。在此之前，陪同者仍可能收到提醒。',
  },
  'settings.serverPushTurnOffFailed': {
    ko: '서버 알림을 끄지 못했어요. 연결과 로그인을 확인한 뒤 다시 해 주세요.',
    en: 'Server alerts could not be turned off. Check your connection and sign-in, then try again.',
    ja: 'サーバー通知をオフにできませんでした。接続とログインを確認してから、もう一度お試しください。',
    zh: '未能关闭服务器提醒。请检查网络连接和登录状态后重试。',
  },
  // '앱이 닫혀 있어도 마감 알림 받기' 항목(계획 2026-11-18 Task 7, ja·zh 검수 전). 이 휴대폰에 마감 알림이 오는지, 서버에 무엇을
  // 보관하는지를 말하는 문장이라 두 언어로 보인다
  'settings.patientPushOn': {
    ko: '이 휴대폰에서 앱이 닫혀 있어도 복귀 마감 시각에 알림을 받아요.',
    en: 'This phone gets an alert at your return time even when the app is closed.',
    ja: 'このスマートフォンでは、アプリが閉じていても戻り期限の時刻に通知を受け取ります。',
    zh: '即使应用已关闭，此手机也会在返回截止时间收到提醒。',
  },
  'settings.patientPushOffDone': {
    ko: '껐어요. 서버에서 이 휴대폰의 알림 주소를 지웠어요.',
    en: "Turned off. We deleted this phone's alert address from the server.",
    ja: 'オフにしました。サーバーからこのスマートフォンの通知先を削除しました。',
    zh: '已关闭。已从服务器删除此手机的通知接收地址。',
  },
  // 해지를 서버가 받지 않아(400) 이 휴대폰 기록만 지웠다. 서버에서 지웠다고 말하지 않는다(전체 검토 보안 Low 1).
  // '서버 알림 끄기' 버튼은 항목이 보일 때는 이 줄 아래, 항목이 숨었을 때는 위에 있어 위치 말은 쓰지 않는다. ja·zh 검수 전
  'settings.patientPushOffLocal': {
    ko: '이 휴대폰에서 껐어요. 서버에서는 지우지 못했어요. 마감 알림이 계속 오면 서버 알림을 꺼 주세요.',
    en: "Turned off on this phone. We couldn't delete it from the server. If return time alerts keep coming, turn off server alerts.",
    ja: 'このスマートフォンではオフにしました。サーバーからは削除できませんでした。期限の通知が届き続ける場合は、サーバー通知をオフにしてください。',
    zh: '已在此手机上关闭。未能从服务器删除。如果仍持续收到截止提醒，请关闭服务器提醒。',
  },
  // 끄는 중이면 결과와 무관하게 보인다(서버 해지가 닿기 전까지 알림이 올 수 있다)
  'settings.patientPushOffPending': {
    ko: '이 휴대폰에서는 껐어요. 연결되면 서버에서도 지워요. 그 전까지 마감 알림이 올 수 있어요.',
    en: "Turned off on this phone. We'll delete it from the server once you're online. Until then, return time alerts may still arrive.",
    ja: 'このスマートフォンではオフにしました。接続されたらサーバーからも削除します。それまでは期限の通知が届くことがあります。',
    zh: '已在此手机上关闭。连接网络后也会从服务器删除。在此之前仍可能收到截止提醒。',
  },
  // 켜진 기록이 있는데 서버 알림 스위치가 꺼졌다고 서버가 답했을 때. 절의 멈춤 줄(settings.serverPushPaused) 바로 뒤에 늘 함께
  // 보이므로 그 줄을 되풀이하지 않고 이 휴대폰에 미치는 영향만 말한다('그동안'은 절 줄의 '멈춰 있는' 동안이다, Task 7 검토,
  // ja·zh 검수 전)
  'settings.patientPushPaused': {
    ko: '그동안 앱이 닫혀 있으면 이 휴대폰에 마감 알림이 오지 않아요. 앱이 열려 있을 때 알림은 그대로 받아요.',
    en: "While they are paused, this phone won't get return time alerts when the app is closed. You still get alerts while the app is open.",
    ja: 'その間、アプリが閉じていると、このスマートフォンに期限の通知は届きません。アプリが開いているときの通知はこれまでどおり受け取れます。',
    zh: '在此期间，应用关闭时此手机不会收到截止提醒。应用打开时仍会照常收到提醒。',
  },
  // 켜진 기록이 있는데 다시 켜기가 필요할 때(설정 키가 바뀌었거나 브라우저 구독이 없다). guardian.pushRenew 와 같은 뜻이고
  // 이 휴대폰에 알림이 오는지를 말하는 문장이라 두 언어로 보인다(Task 7 검토, ja·zh 검수 전)
  'settings.patientPushRenewNeeded': {
    ko: '알림 설정이 바뀌어 다시 켜야 해요. 다시 켜기 전까지 앱이 닫혀 있으면 이 휴대폰에 마감 알림이 오지 않아요.',
    en: "Alert settings changed, so you need to turn this on again. Until you do, this phone won't get return time alerts while the app is closed.",
    ja: '通知の設定が変わったため、もう一度オンにする必要があります。オンにし直すまでは、アプリが閉じているとこのスマートフォンに期限の通知は届きません。',
    zh: '提醒设置已变更，需要重新开启。重新开启之前，应用关闭时此手机不会收到截止提醒。',
  },
  'settings.patientPushPermissionLost': {
    ko: '알림 권한이 꺼져 마감 알림도 껐어요.',
    en: 'Notification permission was turned off, so we turned off return time alerts too.',
    ja: '通知の許可がオフになったため、期限の通知もオフにしました。',
    zh: '通知权限已关闭，因此截止提醒也已关闭。',
  },
  // 항목이 보이는 동안 늘 보인다(정한 값 23, 배지 없이 conditions.consentLegalReview 와 함께)
  'settings.patientPushNoGuarantee': {
    ko: '알림은 늦거나 오지 않을 수 있어요. 복귀 마감 시각은 직접 챙겨 주세요.',
    en: 'Alerts may be late or may not arrive. Keep track of your return time yourself.',
    ja: '通知は遅れたり、届かなかったりすることがあります。戻り期限の時刻はご自身でも確認してください。',
    zh: '提醒可能会延迟或无法送达。请自行留意返回截止时间。',
  },
  'settings.patientPushStored': {
    ko: '이 휴대폰의 알림 주소를 SafeHour 서버에 보관합니다. 이 알림이나 서버 알림을 끄면, 또는 출국 7일 뒤 지워집니다.',
    en: "We keep this phone's alert address on the SafeHour server. It is deleted when you turn off this alert or server alerts, or 7 days after you leave Korea.",
    ja: 'このスマートフォンの通知先をSafeHourのサーバーに保管します。この通知かサーバー通知をオフにすると、または出国7日後に削除されます。',
    zh: '此手机的通知接收地址会保存在SafeHour服务器上。关闭此提醒或服务器提醒时，或出境7天后会被删除。',
  },
};
