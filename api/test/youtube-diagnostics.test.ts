import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import Fastify, { LogController } from 'fastify';
import { UploadError } from '../src/modules/uploads/errors.js';
import { registerYoutube } from '../src/modules/uploads/routes.js';
import { UploadService } from '../src/modules/uploads/service.js';
import { BotCheckError, downloaderEnvironment } from '../src/modules/uploads/youtube.js';

test('the downloader inherits network settings without API credentials, unrelated secrets or the API heap cap', () => {
  const runtime = { PATH: '/usr/bin', LANG: 'C.UTF-8', YOUTUBE_PROXY: 'socks5h://warp:1080', SSL_CERT_FILE: '/certs/root.pem' };
  const env = downloaderEnvironment({
    ...runtime, API_TOKEN: 'private', ADMIN_TOKEN: 'private', DATABASE_URL: 'private', OTHER_SECRET: 'private',
    NODE_OPTIONS: '--max-old-space-size=128', YOUTUBE_EGRESS_CONTROL: 'warp:1081',
  });
  assert.deepEqual(env, runtime);
  assert.deepEqual(downloaderEnvironment({ YOUTUBE_PROXY: '' }), { YOUTUBE_PROXY: '' });
});

test('background YouTube jobs emit one timed outcome without URLs, credentials or error details', async t => {
  const root = await mkdtemp(join(tmpdir(), 'youtube-log-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = '00000000-0000-4000-8000-000000000001', fileKey = id + '.m4a';
  const audio = Buffer.from('duplicate fixture');
  await writeFile(join(root, fileKey), audio);
  const song = { id, fileKey, status: 'active', byteSize: audio.length, sha256: createHash('sha256').update(audio).digest('hex') };
  const token = 'private-admin-token', url = 'https://youtu.be/abcDEF123_-?si=private';
  const failures = [new BotCheckError(422, 'bot challenge'), new UploadError(504, 'download timeout'),
    new Error('private stderr ' + url + ' ' + token)];
  // Simulate a failure or an already imported song before any external download can run.
  const db = { youtubeSource: { async findUnique() {
    const error = failures.shift();
    if (error) throw error;
    return { song };
  } } } as unknown as PrismaClient;
  const service = new UploadService(db, root, { maxBytes: 1000, minFreeBytes: 1, quotaBytes: 1000 });
  const logs: string[] = [];
  const app = Fastify({ logController: new LogController({ disableRequestLogging: true }),
    logger: { stream: { write(line: string) { logs.push(line); } } } });
  registerYoutube(app, service, token);
  t.after(() => app.close());
  for (const expected of [
    { state: 'failed', level: 40, status: 422, botCheck: true },
    { state: 'failed', level: 40, status: 504, botCheck: false },
    { state: 'failed', level: 50, status: 503, botCheck: false },
    { state: 'duplicate', level: 30 },
  ]) {
    const result = await app.inject({ method: 'POST', url: '/youtube', headers: { authorization: 'Bearer ' + token }, payload: { url } });
    assert.equal(result.statusCode, 202);
    await service.drain();
    const job = service.job(result.json().id);
    assert.equal(job.state, expected.state);
    assert.doesNotMatch(JSON.stringify(job), /private|stderr|youtu\.be/);
    assert.equal(logs.length, 1);
    const line = logs.shift()!;
    assert.doesNotMatch(line, /private|stderr|abcDEF123_-|youtu\.be|bot challenge|download timeout/);
    const event = JSON.parse(line);
    for (const [key, value] of Object.entries(expected)) assert.equal(event[key], value);
    assert.ok(Number.isInteger(event.durationMs) && event.durationMs >= 0);
  }
});
