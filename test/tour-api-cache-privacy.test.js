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
let tourApiCachePath;
let TOUR_API_PATHS;

before(async () => {
  ({ callTourApi, tourApiCachePath } = await import('../src/tour-api/client.js'));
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

test('위치 기반 목록 캐시 본문에서 기준점과의 거리 값(dist)을 빼고, 호출한 쪽 응답은 그대로다', async () => {
  const before = new Set(fs.readdirSync(TOUR_API_PATHS.cache));
  const parameters = { mapX: '126.9001', mapY: '37.5001', radius: '10000', numOfRows: '100', pageNo: '7' };
  const first = await callTourApi({
    serviceName: 'korean',
    operation: 'locationBasedList2',
    parameters,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          response: {
            header: { resultCode: '0000', resultMsg: 'OK' },
            body: {
              items: {
                item: [
                  { contentid: '1', mapx: '126.91', mapy: '37.51', dist: '1234.5' },
                  { contentid: '2', mapx: '126.92', mapy: '37.52', dist: '2345.6' },
                ],
              },
              totalCount: 2,
            },
          },
        }),
    }),
  });
  // 호출한 쪽이 받는 응답은 바꾸지 않는다
  assert.equal(first.payload.response.body.items.item[0].dist, '1234.5');

  const added = fs.readdirSync(TOUR_API_PATHS.cache).filter((f) => f.endsWith('.json') && !before.has(f));
  assert.equal(added.length, 1);
  const raw = fs.readFileSync(path.join(TOUR_API_PATHS.cache, added[0]), 'utf8');
  assert.equal(raw.includes('"dist"'), false, '거리 값이 캐시 본문에 남았다');
  const stored = JSON.parse(raw);
  assert.equal(stored.payload.response.body.items.item.length, 2);
  // 장소 자체의 정보(좌표 포함)는 재사용을 위해 남는다(docs/tracking/findings.md 21의 남은 한계)
  assert.equal(stored.payload.response.body.items.item[1].mapx, '126.92');
});

test('항목이 하나라 배열이 아닌 응답에서도 거리 값을 뺀다', async () => {
  const before = new Set(fs.readdirSync(TOUR_API_PATHS.cache));
  await callTourApi({
    serviceName: 'korean',
    operation: 'locationBasedList2',
    parameters: { mapX: '126.9002', mapY: '37.5002', radius: '10000', numOfRows: '100', pageNo: '1' },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          response: {
            header: { resultCode: '0000', resultMsg: 'OK' },
            body: { items: { item: { contentid: '3', mapx: '126.93', mapy: '37.53', dist: '99.9' } }, totalCount: 1 },
          },
        }),
    }),
  });
  const added = fs.readdirSync(TOUR_API_PATHS.cache).filter((f) => f.endsWith('.json') && !before.has(f));
  assert.equal(added.length, 1);
  const stored = JSON.parse(fs.readFileSync(path.join(TOUR_API_PATHS.cache, added[0]), 'utf8'));
  assert.equal('dist' in stored.payload.response.body.items.item, false);
  assert.equal(stored.payload.response.body.items.item.contentid, '3');
});

test('수명이 지난 캐시 파일은 읽는 자리에서 지워져, 다시 받기가 실패해도 예전 응답이 남지 않는다', async () => {
  const parameters = { contentId: '5555555', numOfRows: '20', pageNo: '9' };
  await callTourApi({ serviceName: 'korean', operation: 'detailCommon2', parameters, fetchImpl: okFetch() });
  const file = tourApiCachePath('korean', 'detailCommon2', parameters);
  const old = (Date.now() - 16 * 60 * 1000) / 1000;
  fs.utimesSync(file, old, old);

  await assert.rejects(
    callTourApi({
      serviceName: 'korean',
      operation: 'detailCommon2',
      parameters,
      fetchImpl: async () => {
        throw new Error('down');
      },
    }),
  );
  assert.equal(fs.existsSync(file), false, '수명이 지난 파일이 남았다');
});

test('캐시를 쓸 때 다른 요청의 수명 지난 파일도 지우고, 수명 안의 파일은 둔다', async () => {
  const oldParams = { mapX: '126.8001', mapY: '37.4001', radius: '10000', numOfRows: '100', pageNo: '1' };
  const freshParams = { mapX: '126.8002', mapY: '37.4002', radius: '10000', numOfRows: '100', pageNo: '1' };
  const op = { serviceName: 'korean', operation: 'locationBasedList2' };
  await callTourApi({ ...op, parameters: oldParams, fetchImpl: okFetch() });
  await callTourApi({ ...op, parameters: freshParams, fetchImpl: okFetch() });
  const oldFile = tourApiCachePath(op.serviceName, op.operation, oldParams);
  const freshFile = tourApiCachePath(op.serviceName, op.operation, freshParams);
  // 지우는 기준은 읽는 기준과 같은 15분이다. 14분 된 파일은 아직 쓰이므로 남아야 한다(docs/engineering-notes.md)
  const sixteenMinutesAgo = (Date.now() - 16 * 60 * 1000) / 1000;
  const fourteenMinutesAgo = (Date.now() - 14 * 60 * 1000) / 1000;
  fs.utimesSync(oldFile, sixteenMinutesAgo, sixteenMinutesAgo);
  fs.utimesSync(freshFile, fourteenMinutesAgo, fourteenMinutesAgo);

  // 같은 요청이 다시 오지 않아도, 다른 요청이 캐시를 쓰면 지난 파일이 정리된다
  await callTourApi({
    ...op,
    parameters: { mapX: '126.8003', mapY: '37.4003', radius: '10000', numOfRows: '100', pageNo: '1' },
    fetchImpl: okFetch(),
  });
  assert.equal(fs.existsSync(oldFile), false, '수명이 지난 다른 요청의 파일이 남았다');
  assert.equal(fs.existsSync(freshFile), true, '수명 안의 파일까지 지웠다');
});
