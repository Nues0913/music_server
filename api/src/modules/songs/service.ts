import type { PrismaClient } from '@prisma/client';
import { inspectAudio } from '../../storage/audioFiles.js';
import { CoverCache } from './coverCache.js';

const publicFields = { id: true, title: true, artist: true, album: true, genre: true, year: true, trackNumber: true, durationSeconds: true,
  mimeType: true, byteSize: true, sha256: true, updatedAt: true } as const;
export interface SongQuery { query?: string; cursor?: string; limit?: number; }
export class SongError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export class SongService {
  private readonly covers = new CoverCache();
  constructor(private readonly db: PrismaClient, private readonly audioRoot: string) {}
  async list({ query: rawQuery, cursor, limit = 25 }: SongQuery) {
    const query = rawQuery?.trim();
    const rows = await this.db.song.findMany({
      where: { status: 'active', ...(cursor ? { id: { gt: cursor } } : {}),
        ...(query ? { OR: [{ title: { contains: query } }, { artist: { contains: query } }] } : {}) },
      orderBy: { id: 'asc' }, take: limit + 1, select: publicFields,
    });
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
  }
  async get(id: string) {
    const song = await this.db.song.findFirst({ where: { id, status: 'active' }, select: publicFields });
    if (!song) throw new SongError(404, 'Song not found');
    return song;
  }
  private async recording(id: string) {
    const song = await this.db.song.findFirst({ where: { id, status: 'active' },
      select: { fileKey: true, mimeType: true, byteSize: true, sha256: true } });
    if (!song) throw new SongError(404, 'Song not found');
    const file = await inspectAudio(this.audioRoot, song.fileKey).catch(() => null);
    if (!file || file.entry.size !== song.byteSize) throw new SongError(404, 'Audio unavailable');
    return { song, ...file };
  }
  async audio(id: string) {
    const { song } = await this.recording(id);
    return { fileKey: song.fileKey, mimeType: song.mimeType };
  }
  /** Artwork embedded in the audio file; the audio SHA-256 doubles as the cover's ETag. */
  async cover(id: string) {
    const { song, path, entry } = await this.recording(id);
    // A repair can atomically replace a file while keeping the song ID and original SHA.
    const key = `${song.sha256}:${entry.ino}:${entry.mtimeMs}:${entry.ctimeMs}`;
    const cover = await this.covers.get(key, path).catch(() => null);
    if (!cover) throw new SongError(404, 'Cover not found');
    return { ...cover, etag: `"${song.sha256}"` };
  }
}
