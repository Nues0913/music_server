import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PlaylistService } from '../src/modules/playlists/service.js';

test('full playlist moves and removals persist dense positions in at most one batch update', async t => {
  const root = await mkdtemp(join(tmpdir(), 'playlist-positions-'));
  const url = `file:${join(root, 'db.sqlite')}?connection_limit=1`;
  const db = new PrismaClient({ datasourceUrl: url, log: [{ level: 'query', emit: 'event' }] });
  t.after(async () => {
    await db.$disconnect();
    await rm(root, { recursive: true, force: true });
  });
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
    { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
  const service = new PlaylistService(db), owner = '123456789012345678';
  const track = { source: 'local', id: 'duplicate', title: 'Repeated track' } as const;
  let playlist = await service.create(owner, 'full', Array(100).fill(track));
  const { id } = playlist;
  const expected = playlist.entries.map(entry => entry.entryId);

  let updates = 0;
  db.$on('query', ({ query }) => {
    if (/UPDATE\s+[^\s]*playlist_entries/i.test(query)) updates++;
  });
  async function check(revision: number, expectedUpdates: number) {
    assert.equal(updates, expectedUpdates);
    updates = 0;
    assert.equal(playlist.revision, revision);
    assert.deepEqual(playlist.entries.map(entry => entry.entryId), expected);
    const stored = await db.playlistEntry.findMany({ where: { playlistId: id }, orderBy: { position: 'asc' },
      select: { entryId: true, position: true } });
    assert.deepEqual(stored, expected.map((entryId, position) => ({ entryId, position })));
  }
  playlist = await service.move(owner, id, 1, expected[0]!, 100);
  expected.push(expected.shift()!);
  await check(2, 1);
  playlist = await service.move(owner, id, 2, expected[99]!, 80);
  expected.splice(79, 0, expected.pop()!);
  await check(3, 1);
  playlist = await service.move(owner, id, 3, expected[79]!, 80);
  await check(4, 0);
  playlist = await service.remove(owner, id, 4, expected[41]!);
  expected.splice(41, 1);
  await check(5, 1);
  playlist = await service.remove(owner, id, 5, expected.pop()!);
  await check(6, 0);
});
