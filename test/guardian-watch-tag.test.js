// 보호자 마감 알림의 알림 칸 태그 (src/guardian/watchTag.js)
//
// 서버 푸시(lib/server/watch/text.js pushPayload)와 보호자 기기 알림(lib/notify/device.js notificationTagOf)이 같은 함수로 태그를
// 만든다. 이 파일은 그 함수 둘을 고정한다.
//   - watchTagPart(subId): 구독 id(SUB_ID_RE, 22자 base64url)를 FNV-1a 32비트로 줄인 8자 16진수. 형식이 틀리면 null
//   - watchNotificationTag(date, time, part): part 가 8자 소문자 16진수면 끝에 붙이고, 아니면 옛 모양 그대로
// 서버·서비스 워커·기기와 이은 시험은 test/watch-outbound.test.js, test/pwa-sw.test.js, test/notify-device.test.js,
// test/watch-client-seam.test.js 에 있다.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SUB_ID_RE } from '../src/guardian/pushRequests.js';
import { watchNotificationTag, watchTagPart } from '../src/guardian/watchTag.js';
import { newSubId } from '../lib/server/watch/keys.js';

const DATE = '2026-12-13';

describe('watchTagPart: 구독 id 를 8자 16진수로 줄인다', () => {
  test('고정 벡터: FNV-1a 32비트', () => {
    // 직접 계산한 값이다(offset 0x811c9dc5, prime 0x01000193, 글자 코드마다 xor 뒤 곱). 서버와 기기가 같은 값을 내야 하므로
    // 구현이 바뀌어 값이 달라지면 배포 경계에서 태그가 어긋난다
    assert.equal(watchTagPart('s'.repeat(22)), 'e1234e67');
    assert.equal(watchTagPart('A'.repeat(22)), '148b919b');
    assert.equal(watchTagPart('B'.repeat(22)), '1c7e2345');
  });

  test('서버가 만든 구독 id 마다 늘 8자 소문자 16진수이고 같은 입력이면 같은 값이다', () => {
    for (let i = 0; i < 200; i += 1) {
      const subId = newSubId();
      assert.match(subId, SUB_ID_RE);
      const part = watchTagPart(subId);
      assert.match(part, /^[0-9a-f]{8}$/, subId);
      assert.equal(watchTagPart(subId), part);
    }
    // 앞자리가 0 이어도 8자를 채운다(0 으로 시작하는 값을 찾아 확인한다)
    let padded = null;
    for (let i = 0; i < 5000 && padded === null; i += 1) {
      const part = watchTagPart(`${String(i).padStart(21, 'x')}_`);
      if (part.startsWith('0')) padded = part;
    }
    assert.ok(padded, '0 으로 시작하는 값을 찾지 못했다');
    assert.equal(padded.length, 8);
  });

  test('구독 id 형식(SUB_ID_RE)이 아니면 null 이다', () => {
    const bad = [
      '',
      null,
      undefined,
      42,
      true,
      {},
      ['s'.repeat(22)],
      's'.repeat(21),
      's'.repeat(23),
      `${'s'.repeat(21)}=`,
      `${'s'.repeat(21)}+`,
      `${'s'.repeat(21)} `,
      ` ${'s'.repeat(21)}`,
      `${'s'.repeat(22)}\n`,
      '가'.repeat(22),
    ];
    for (const value of bad) assert.equal(watchTagPart(value), null, JSON.stringify(value));
  });

  test('구독 id 원문은 값에 남지 않는다', () => {
    const subId = 'SUBidFixture_0123-abcd';
    assert.match(subId, SUB_ID_RE);
    const part = watchTagPart(subId);
    assert.match(part, /^[0-9a-f]{8}$/);
    const tag = watchNotificationTag(DATE, '18:00', part);
    assert.equal(tag.length, `sh-watch-${DATE}-18:00-`.length + 8);
    assert.ok(!tag.includes(subId));
  });
});

describe('watchNotificationTag: 구분 값이 맞을 때만 끝에 붙인다', () => {
  test('8자 소문자 16진수면 sh-watch-<날짜>-<HH:MM>-<8자>', () => {
    assert.equal(watchNotificationTag(DATE, '18:00', 'e1234e67'), `sh-watch-${DATE}-18:00-e1234e67`);
    assert.equal(watchNotificationTag(DATE, '23:55', '00000000'), `sh-watch-${DATE}-23:55-00000000`);
    assert.equal(watchNotificationTag(DATE, '00:05', watchTagPart('A'.repeat(22))), `sh-watch-${DATE}-00:05-148b919b`);
  });

  test('구분 값이 없거나 형식이 틀리면 옛 모양 sh-watch-<날짜>-<HH:MM> 그대로다', () => {
    const old = `sh-watch-${DATE}-18:00`;
    assert.equal(watchNotificationTag(DATE, '18:00'), old);
    const bad = [null, undefined, '', 'e1234e6', 'e1234e670', 'E1234E67', 'e1234e6g', ' e1234e67', 'e1234e67\n', 0xe1234e67, 12345678, true, {}, ['e1234e67']];
    for (const part of bad) assert.equal(watchNotificationTag(DATE, '18:00', part), old, JSON.stringify(part));
    // 형식이 틀린 구독 id 에서 나온 null 도 옛 모양이다
    assert.equal(watchNotificationTag(DATE, '18:00', watchTagPart('short')), old);
  });

  test('구분 값이 다르면 태그가 다르고, 같으면 같다', () => {
    const a = watchNotificationTag(DATE, '18:00', watchTagPart('A'.repeat(22)));
    const b = watchNotificationTag(DATE, '18:00', watchTagPart('B'.repeat(22)));
    assert.notEqual(a, b);
    assert.equal(a, watchNotificationTag(DATE, '18:00', watchTagPart('A'.repeat(22))));
    assert.notEqual(a, watchNotificationTag(DATE, '18:00'));
  });
});

describe('모듈 경계', () => {
  test('순수 모듈이다: 가져오는 것은 구독 id 형식뿐이고 브라우저·서버 전용 API 를 쓰지 않는다', () => {
    const source = readFileSync(new URL('../src/guardian/watchTag.js', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^\s*(?:import|export)\s[^'"]*?\sfrom\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    assert.deepEqual(specifiers, ['./pushRequests.js']);
    for (const word of ['window', 'document', 'localStorage', 'navigator', 'console.', 'Date.now', 'Math.random']) {
      assert.ok(!source.includes(word), word);
    }
  });

  test('서버 문구와 기기 알림이 태그를 따로 조립하지 않고 이 모듈을 부른다', () => {
    for (const file of ['../lib/server/watch/text.js', '../lib/notify/device.js']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      assert.match(source, /from '[./]+\/src\/guardian\/watchTag\.js'/, `${file} 이 watchTag.js 를 가져온다`);
      assert.doesNotMatch(source, /`sh-watch-\$\{/, `${file} 에 따로 조립한 sh-watch 태그가 없다`);
    }
  });
});
