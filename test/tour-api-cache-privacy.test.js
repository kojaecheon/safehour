// 응답 캐시 파일에 사용자 기준점 좌표가 남지 않는다 (spec §4.19 — 서버는 체류 정보를 저장하지 않는다)
//
// 캐시 파일명은 요청 파라미터의 해시라 좌표를 되돌릴 수 없지만, 파일 본문에 파라미터를
// 그대로 쓰면 숙소 좌표가 15분간 서버 디스크에 남는다. 본문에는 가린 값만 쓴다.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'safehour-cache-privacy-'));
process.env.SAFEHOUR_DATA_ROOT = DATA_ROOT;
process.env.TOUR_API_KEY = 'test-service-key-do-not-log';

let callTourApi;
let TOUR_API_PATHS;

before(async () => {
  ({ callTourApi } = await import('../src/tour-api/client.js'));
  ({ TOUR_API_PATHS } = await import('../src/tour-api/config.js'));
});

after(() => {
  fs.rmSync(DATA_ROOT, { recursive: true, force: true });
});

function okFetch() {
  return async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        response: {
          header: { resultCode: '0000', resultMsg: 'OK' },
          body: { items: { item: [] }, totalCount: 0 },
        },
      }),
  });
}

test('캐시 파일 본문에 기준점 좌표가 없고, 같은 요청은 캐시에서 다시 읽힌다', async () => {
  const parameters = { mapX: '127.0276123', mapY: '37.4979456', radius: '10000', numOfRows: '100', pageNo: '1' };
  const first = await callTourApi({
    serviceName: 'korean',
    operation: 'locationBasedList2',
    parameters,
    fetchImpl: okFetch(),
  });
  assert.equal(first.meta.fromCache, false);

  const files = fs.readdirSync(TOUR_API_PATHS.cache).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 1);
  const body = fs.readFileSync(path.join(TOUR_API_PATHS.cache, files[0]), 'utf8');
  assert.equal(body.includes('127.0276123'), false);
  assert.equal(body.includes('37.4979456'), false);
  assert.match(body, /REDACTED/);

  let calls = 0;
  const second = await callTourApi({
    serviceName: 'korean',
    operation: 'locationBasedList2',
    parameters,
    fetchImpl: async () => {
      calls += 1;
      throw new Error('캐시에서 읽혀야 한다');
    },
  });
  assert.equal(calls, 0);
  assert.equal(second.meta.fromCache, true);
});

test('장소 상세 캐시 본문의 요청 파라미터에 장소 번호가 없고, 같은 요청은 캐시에서 다시 읽힌다', async () => {
  const before = new Set(fs.readdirSync(TOUR_API_PATHS.cache));
  const parameters = { contentId: '8765432', numOfRows: '20', pageNo: '1' };
  const first = await callTourApi({
    serviceName: 'korean',
    operation: 'detailCommon2',
    parameters,
    fetchImpl: okFetch(),
  });
  assert.equal(first.meta.fromCache, false);
  // 호출한 쪽이 받는 결과에는 원래 파라미터가 그대로 있다(가리는 것은 파일에 쓰는 본문뿐)
  assert.equal(first.parameters.contentId, '8765432');

  const added = fs.readdirSync(TOUR_API_PATHS.cache).filter((f) => f.endsWith('.json') && !before.has(f));
  assert.equal(added.length, 1);
  const stored = JSON.parse(fs.readFileSync(path.join(TOUR_API_PATHS.cache, added[0]), 'utf8'));
  // 가리는 것은 요청 파라미터뿐이다. 응답 본문(payload)은 그대로 남는다(docs/tracking/findings.md 21).
  assert.equal(JSON.stringify(stored.parameters).includes('8765432'), false, '장소 번호가 캐시 본문의 요청 파라미터에 남았다');
  assert.equal(stored.parameters.contentId, 'REDACTED');

  let calls = 0;
  const second = await callTourApi({
    serviceName: 'korean',
    operation: 'detailCommon2',
    parameters,
    fetchImpl: async () => {
      calls += 1;
      throw new Error('캐시에서 읽혀야 한다');
    },
  });
  assert.equal(calls, 0);
  assert.equal(second.meta.fromCache, true);
  // 캐시에서 읽어도 호출한 쪽은 원래 파라미터를 받는다(파일의 가린 값이 새어 나오지 않는다)
  assert.equal(second.parameters.contentId, '8765432');
});
