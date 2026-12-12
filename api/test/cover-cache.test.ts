import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { CoverCache } from '../src/modules/songs/coverCache.js';

const jpeg = (size: number) => ({ data: Buffer.alloc(size), mimeType: 'image/jpeg' });

test('concurrent cover requests share a read, missing artwork is cached and read errors are retried', async () => {
  const calls: string[] = [];
  const cache = new CoverCache(async path => {
    calls.push(path);
    await setImmediate();
    if (calls.length === 1) throw new Error('temporary failure');
    return path === 'empty' ? null : jpeg(4);
  });
  const batch = () => Promise.allSettled(Array.from({ length: 8 }, () => cache.get('key', 'song')));
  assert.ok((await batch()).every(r => r.status === 'rejected'));
  assert.ok((await batch()).every(r => r.status === 'fulfilled' && r.value?.data.length === 4));
  assert.equal((await cache.get('key', 'song'))?.data.length, 4);
  assert.equal(await cache.get('missing', 'empty'), null);
  assert.equal(await cache.get('missing', 'empty'), null);
  assert.deepEqual(calls, ['song', 'song', 'empty']);
});

test('cover LRU bounds both bytes and entries, and oversized results do not evict smaller ones', async () => {
  const reads: string[] = [];
  const cache = new CoverCache(async path => {
    reads.push(path);
    return path.startsWith('empty') ? null : jpeg(path === 'large' ? 9 : 4);
  }, 8, 3);
  for (const key of ['a', 'b', 'a', 'c', 'large', 'large', 'a', 'b', 'empty1', 'empty2', 'a']) {
    await cache.get(key, key);
  }
  assert.deepEqual(reads, ['a', 'b', 'c', 'large', 'large', 'b', 'empty1', 'empty2', 'a']);
});

test('cold artwork reads have bounded concurrency and release their slots even on failure', async () => {
  let running = 0, peak = 0, reads = 0;
  const cache = new CoverCache(async path => {
    reads++;
    peak = Math.max(++running, peak);
    await setImmediate();
    running--;
    if (path === '1') throw new Error('bad file');
    return jpeg(4);
  });
  const result = await Promise.allSettled(Array.from({ length: 24 }, (_, i) => cache.get(String(i % 12), String(i % 12))));
  assert.equal(peak, 3);
  assert.equal(reads, 12);
  assert.equal(result.filter(r => r.status === 'rejected').length, 2);
});
