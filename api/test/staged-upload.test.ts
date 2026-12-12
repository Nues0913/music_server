import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { importFile, importStagedUpload } from '../src/modules/ingestion/importer.js';

async function fixture(t: TestContext) {
  const audioRoot = await mkdtemp(join(tmpdir(), 'music-staging-'));
  t.after(() => rm(audioRoot, { recursive: true, force: true }));
  await mkdir(join(audioRoot, '.uploads'));
  const inbox = await mkdtemp(join(audioRoot, '.uploads', 'upload-'));
  const bytes = Buffer.from('already indexed audio');
  const id = '00000000-0000-4000-8000-000000000001', fileKey = id + '.m4a';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const db = { song: { async findUnique({ where }: { where: { sha256: string } }) {
    assert.equal(where.sha256, sha256);
    return { id, fileKey, status: 'active', sha256, byteSize: bytes.length };
  } } } as unknown as PrismaClient;
  const options = { audioRoot, inbox, db, maxBytes: 1024, minFreeBytes: 1, quotaBytes: 1 };
  return { options, bytes, id, source: join(inbox, 'audio.m4a'), destination: join(audioRoot, fileKey) };
}

test('a private download repairs a damaged song using its original inode and grants Nginx read access', async t => {
  const { options, bytes, id, source, destination } = await fixture(t);
  await writeFile(source, bytes, { mode: 0o600 });
  await writeFile(destination, Buffer.alloc(bytes.length));
  const before = await stat(source);
  assert.deepEqual(await importStagedUpload(options, source, {}), { status: 'duplicate', id });
  const after = await stat(destination);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mode & 0o777, 0o644);
  assert.deepEqual(await readFile(destination), bytes);
  assert.deepEqual(await readdir(options.inbox), []);

  // Even inside a staging directory, the ordinary importer must keep its source.
  await writeFile(source, bytes);
  assert.deepEqual(await importFile(options, source), { status: 'duplicate', id });
  assert.deepEqual(await readFile(source), bytes);
  assert.equal((await stat(destination)).ino, after.ino);
});

test('staged imports enforce ownership, disk reserve and cleanup after moving a file', async t => {
  const { options, bytes, source } = await fixture(t);
  const other = join(options.audioRoot, 'inbox.m4a');
  await writeFile(other, bytes, { mode: 0o600 });
  await assert.rejects(importStagedUpload({ ...options, inbox: options.audioRoot }, other, {}), /server upload directory/);
  await link(other, source);
  await assert.rejects(importStagedUpload(options, source, {}), /private upload file/);
  assert.equal((await stat(other)).mode & 0o777, 0o600);
  await writeFile(source, bytes);
  await assert.rejects(importStagedUpload({ ...options, minFreeBytes: Number.MAX_SAFE_INTEGER }, source, {}), /disk/);
  assert.deepEqual(await readFile(source), bytes);
  const db = { song: { async findUnique() { throw new Error('database unavailable'); } } } as unknown as PrismaClient;
  await assert.rejects(importStagedUpload({ ...options, db }, source, {}), /database unavailable/);
  assert.deepEqual(await readdir(options.inbox), []);
  assert.deepEqual((await readdir(options.audioRoot)).sort(), ['.uploads', 'inbox.m4a']);
});
