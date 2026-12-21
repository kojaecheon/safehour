// 보호자 마감 알림의 알림 칸 태그 (ADR-0012 · docs/contracts.md '서비스 워커의 push' · docs/business-rules.md '서버 알림의 보호자 쪽' R4)
//
//   sh-watch-<날짜>-<HH:MM>-<구분 값>     보호자 구독이 있는 지켜보기의 마감 지남, 복귀 확인
//   sh-watch-<날짜>-<HH:MM>               구분 값을 만들 수 없을 때의 옛 모양(구독 기록이 없는 보호자 기기 알림 등)
//
// 같은 태그의 알림은 알림 칸에서 한 줄이다. 날짜와 시각만으로는 환자를 가리지 못해, 한 기기에서 두 환자를 구독한 보호자에게
// 같은 분 마감의 알림이 서로 갈아 끼웠다. 그래서 그 지켜보기의 보호자 구독 id(subId)를 줄인 8자를 끝에 붙인다.
// - 구분 값은 subId 의 FNV-1a 32비트 값을 8자 소문자 16진수로 적은 것이다. subId 원문은 태그에 싣지 않는다
//   (subId 는 해지·상태 조회·함께 있음의 권한 값이다, docs/security.md).
// - 조립은 이 파일 한 곳이다. 서버 푸시(lib/server/watch/text.js pushPayload)와 보호자 기기 알림(lib/notify/device.js
//   notificationTagOf)이 같은 함수를 부른다. 서버는 보낼 때 읽은 구독의 subId 로, 기기는 자기 구독 기록(guardianPush.subs)의
//   subId 로 만든다. 두 subId 가 같을 때만 태그가 같다(다시 구독하면 서버 subId 가 바뀐다, docs/engineering-notes.md
//   '보호자 마감 태그의 구분 값은 구독 id를 따른다').
// - 서비스 워커(public/sw.js PUSH_TAG_RE)는 스크립트라 이 파일을 가져오지 못한다. 두 모양을 모두 받는지는
//   test/pwa-sw.test.js 가 실제 pushPayload 출력으로 본다.
// - 위치: 서버(lib/server)와 기기(lib/notify)가 함께 가져올 수 있는 순수 모듈 자리이고(docs/standards.md '모듈 경계'),
//   구독 id 형식(SUB_ID_RE)이 같은 폴더에 있다.
//
// 순수 함수다. 시계·난수·네트워크·저장소·브라우저 API 를 쓰지 않는다.

import { SUB_ID_RE } from './pushRequests.js';

/** 구분 값의 모양: 8자 소문자 16진수 (public/sw.js PUSH_TAG_RE 의 꼬리와 같다) */
const TAG_PART_RE = /^[0-9a-f]{8}$/;

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * 구독 id 를 태그에 붙일 8자로 줄인다. 구독 id 형식(SUB_ID_RE, 22자 base64url)이 아니면 null 이다.
 * 글자가 모두 ASCII 라 글자 코드가 곧 바이트다.
 * @param {unknown} subId
 * @returns {string | null}
 */
export function watchTagPart(subId) {
  if (typeof subId !== 'string' || !SUB_ID_RE.test(subId)) return null;
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < subId.length; i += 1) {
    hash ^= subId.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 지켜보기 마감 알림의 태그. part 가 8자 소문자 16진수면 끝에 붙이고, 아니면 옛 모양 그대로다(알림을 버리지 않는다).
 * @param {string} date  KST 날짜 YYYY-MM-DD
 * @param {string} time  마감 시각 HH:MM
 * @param {unknown} [part]  watchTagPart 의 결과
 * @returns {string}
 */
export function watchNotificationTag(date, time, part = null) {
  const base = `sh-watch-${date}-${time}`;
  return typeof part === 'string' && TAG_PART_RE.test(part) ? `${base}-${part}` : base;
}
