'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PMTiles = require('../lib/microMap.pmtiles.js');

// An uncompressed v3 archive with a single z0 tile behind a leaf directory.
const header = 0, root = 127, leaf = 134, tile = 139;
function mockArchive(onRead) {
  const bytes = new Uint8Array(tile + 1);
  bytes.set(Buffer.from('PMTiles'));
  bytes[7] = 3;
  const view = new DataView(bytes.buffer);
  [root, 5, root + 5, 2, leaf, 5, tile, 1, 1, 1, 1].forEach((value, i) => {
    view.setBigUint64(8 + i * 8, BigInt(value), true);
  });
  bytes.set([1, 1, 1, 1], 96); // clustered, no compression, MVT
  bytes.set([1, 0, 0, 5, 1], root);
  bytes.set(Buffer.from('{}'), root + 5);
  bytes.set([1, 0, 1, 1, 1], leaf);
  bytes[tile] = 42;
  const reads = [];
  const archive = new PMTiles('mock.pmtiles', {
    fetch(url, { headers }) {
      const [start, end] = headers.Range.slice('bytes='.length).split('-').map(Number);
      reads.push(start);
      const response = new Response(bytes.slice(start, end + 1), {
        status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, ETag: '"v1"' }
      });
      return onRead(start, response);
    }
  });
  return { archive, reads };
}

test('a synchronous fetch failure rejects the shared PMTiles initialization', async () => {
  let first = true;
  const { archive } = mockArchive((start, response) => {
    if (first) {
      first = false;
      throw new Error('offline');
    }
    return response;
  });
  const initial = archive.getHeader();
  assert.equal(archive.getHeader(), initial);
  await assert.rejects(initial, /offline/);
  assert.equal((await archive.getHeader()).rootOffset, root);
});

test('PMTiles can reopen after an ETag change during initialization but cannot mix archive versions', async () => {
  let etag = '"v1"';
  const { archive } = mockArchive((start, response) => {
    if (start === root) etag = '"v2"';
    response.headers.set('ETag', etag);
    return response;
  });
  await assert.rejects(archive.getHeader(), /archive changed/);
  await archive.getHeader();
  etag = '"v3"';
  await assert.rejects(archive.getTile(0, 0, 0), /archive changed/);
  etag = '"v2"';
  assert.deepEqual((await archive.getTile(0, 0, 0)).data, Uint8Array.of(42));
});

test('a failed old PMTiles leaf read cannot evict its successful replacement', async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let first = true;
  const { archive, reads } = mockArchive((start, response) => {
    if (start === leaf && first) {
      first = false;
      started.resolve();
      return pending.promise;
    }
    return response;
  });
  const initial = archive.getTile(0, 0, 0);
  await started.promise;
  archive.leaves.clear(); // Simulate eviction while the first read is pending.
  await archive.getTile(0, 0, 0);
  pending.reject(new Error('late failure'));
  await assert.rejects(initial, /late failure/);
  await archive.getTile(0, 0, 0);
  assert.deepEqual(reads, [header, root, leaf, leaf, tile, tile]);
});

for (const [section, offset, expected] of [
  ['header', header, [header, header, root, leaf, tile]],
  ['root', root, [header, root, header, root, leaf, tile]],
  ['leaf', leaf, [header, root, leaf, leaf, tile]]
]) {
  test(`retries a failed PMTiles ${section} read and shares successful directory reads`, async () => {
    const failure = new Error('connection lost');
    let failOnce = true;
    const { archive, reads } = mockArchive((start, response) => {
      if (start === offset && failOnce) {
        failOnce = false;
        return Promise.reject(failure);
      }
      return response;
    });
    const getTile = () => archive.getTile(0, 0, 0);
    const results = await Promise.allSettled([getTile(), getTile()]);
    assert.deepEqual(results.map(result => result.reason), [failure, failure]);
    assert.deepEqual((await getTile()).data, Uint8Array.of(42));
    assert.deepEqual(reads, expected);
    await getTile();
    assert.deepEqual(reads, [...expected, tile]);
  });
}
