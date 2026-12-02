import { randomUUID } from 'node:crypto';
import { lstat, readdir, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { inspectImportSource } from '../../storage/importSource.js';
import { assertDiskCapacity, assertLibraryQuota, type CapacityLimits } from '../../storage/capacity.js';
import { audioMatches, copyAudio } from '../../storage/copyAudio.js';
import { fileKeyPattern, resolveAudio } from '../../storage/audioFiles.js';
import { audioMimeType } from '../../storage/formats.js';
import { withImportLock } from '../../storage/importLock.js';
import { ImportConflictError } from './errors.js';
import { readSongMetadata, type ImportLabels } from './metadata.js';

/** videoId links the imported song to its YouTube source so the same video is not downloaded twice. */
export type ImportOptions = CapacityLimits & { db: PrismaClient; audioRoot: string; inbox: string; videoId?: string; };

/** Returns the song already imported from this video, and whether its stored audio is still intact. */
export async function findYoutubeRecording(db: PrismaClient, audioRoot: string, videoId: string) {
  const source = await db.youtubeSource.findUnique({ where: { videoId }, include: { song: true } });
  if (!source) return null;
  const { song } = source;
  if (song.status === 'deleting') throw new ImportConflictError('歌曲正在刪除，請稍後再試');
  const valid = await resolveAudio(audioRoot, song.fileKey)
    .then(path => audioMatches(path, song.byteSize, song.sha256))
    .catch(error => { if (error.code === 'ENOENT') return false; throw error; });
  return { song, valid };
}

export async function importFile(options: ImportOptions, source: string, labels: ImportLabels = {}) {
  const { db, audioRoot } = options;
  const input = await inspectImportSource(options.inbox, source, options.maxBytes);
  // One importer owns publication and capacity checks.
  return withImportLock(audioRoot, () => publish(options, input, labels));
}

async function publish(options: ImportOptions, input: Awaited<ReturnType<typeof inspectImportSource>>, labels: ImportLabels) {
  const { db, audioRoot, videoId } = options;
  const fileKey = `${randomUUID()}${input.extension}`;
  const temporary = join(audioRoot, `${fileKey}.part`), destination = join(audioRoot, fileKey);
  let published = false;
  try {
    const known = videoId ? await findYoutubeRecording(db, audioRoot, videoId) : null;
    if (known?.valid) return { status: 'duplicate' as const, id: known.song.id };
    await assertDiskCapacity(audioRoot, input.size, options.minFreeBytes);
    const fingerprint = await copyAudio(input.path, temporary, input.size, options.maxBytes);
    if (known && fingerprint.sha256 !== known.song.sha256) throw new ImportConflictError('曲庫中的原音檔已損壞且重新下載的內容不同，請先刪除該歌曲再匯入');
    const duplicate = await db.song.findUnique({ where: { sha256: fingerprint.sha256 } });
    if (duplicate) {
      if (duplicate.status === 'deleting') throw new ImportConflictError('歌曲正在刪除，請稍後再試');
      // Preserve ID, labels, status and file key when repairing missing/corrupted content.
      if (!fileKeyPattern.test(duplicate.fileKey)) throw new Error('Invalid stored audio key');
      const existing = join(await realpath(audioRoot), duplicate.fileKey);
      const entry = await lstat(existing).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined; });
      if (entry && (!entry.isFile() || entry.isSymbolicLink())) throw new Error('Not a regular stored audio file');
      if (!entry || !await audioMatches(existing, fingerprint.byteSize, fingerprint.sha256)) await rename(temporary, existing);
      if (videoId && !known) await db.youtubeSource.create({ data: { videoId, songId: duplicate.id } });
      return { status: 'duplicate' as const, id: duplicate.id };
    }
    await assertLibraryQuota(db, input.size, options.quotaBytes);
    const metadata = await readSongMetadata(temporary, input.path, labels);
    await rename(temporary, destination);
    const song = await db.song.create({ data: { fileKey, mimeType: input.mimeType, ...fingerprint, ...metadata,
      ...(videoId ? { youtubeSources: { create: { videoId } } } : {}) } });
    published = true;
    return { status: 'imported' as const, id: song.id };
  } finally {
    await rm(temporary, { force: true });
    if (!published) await rm(destination, { force: true });
  }
}

export async function importInbox(options: ImportOptions) {
  const results: { file: string; status: string; id?: string; error?: string }[] = [];
  const root = await realpath(options.inbox);
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !audioMimeType(entry.name)) continue;
    try { results.push({ file: entry.name, ...await importFile(options, join(root, entry.name)) }); }
    catch (error) { results.push({ file: entry.name, status: 'failed', error: (error as Error).message }); }
  }
  return results;
}
