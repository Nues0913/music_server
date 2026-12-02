import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { fileKeyPattern } from '../../storage/audioFiles.js';
import { withImportLock } from '../../storage/importLock.js';

/** Admin view: includes disabled and half-deleted songs so they can be fixed or removed. */
const adminFields = { id: true, title: true, artist: true, album: true, genre: true, year: true, trackNumber: true, status: true } as const;
const pageSize = 25;

export interface CatalogQuery { query?: string; cursor?: string; }
export interface SongEdit {
  title?: string;
  artist?: string | null;
  album?: string | null;
  genre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
}
export class CatalogError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export class CatalogService {
  constructor(private readonly db: PrismaClient, private readonly audioRoot: string) {}

  async list({ query: rawQuery, cursor }: CatalogQuery) {
    const query = rawQuery?.trim();
    const rows = await this.db.song.findMany({
      where: { ...(cursor ? { id: { gt: cursor } } : {}),
        ...(query ? { OR: [{ title: { contains: query } }, { artist: { contains: query } }] } : {}) },
      orderBy: { id: 'asc' }, take: pageSize + 1, select: adminFields,
    });
    const items = rows.slice(0, pageSize);
    return { items, nextCursor: rows.length > pageSize ? items.at(-1)!.id : null };
  }

  /** Edits labels only; the stored audio and its SHA-256 stay unchanged. */
  async edit(id: string, edit: SongEdit) {
    const data = { ...edit };
    if (data.title !== undefined) {
      data.title = data.title.trim();
      if (!data.title) throw new CatalogError(400, '歌名不可留空');
    }
    for (const key of ['artist', 'album', 'genre'] as const) {
      if (data[key] !== undefined) data[key] = data[key]?.trim() || null;
    }
    const result = await this.db.song.updateMany({ where: { id, status: { not: 'deleting' } }, data });
    if (!result.count) throw new CatalogError(404, '找不到歌曲');
  }

  /**
   * Permanently removes the song row and its audio. Playlist entries keep their own snapshot.
   * Idempotent: the song is hidden first, so an I/O failure can be retried with the same request.
   */
  async remove(id: string) {
    try {
      await withImportLock(this.audioRoot, async () => {
        const song = await this.db.song.findUnique({ where: { id } });
        if (!song) return;
        if (!fileKeyPattern.test(song.fileKey)) throw new Error('Invalid stored audio key');
        await this.db.song.update({ where: { id }, data: { status: 'deleting' } });
        await rm(join(this.audioRoot, song.fileKey), { force: true });
        await this.db.song.delete({ where: { id } });
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new CatalogError(409, '曲庫正在匯入或刪除，請稍後重試');
      throw error;
    }
  }
}
