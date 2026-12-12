import { embeddedCover } from '../ingestion/cover.js';

type Cover = Awaited<ReturnType<typeof embeddedCover>>;

/** Per-process LRU. Only the artwork is shared, never an authorization or file check. */
export class CoverCache {
  private readonly entries = new Map<string, Cover>();
  private readonly pending = new Map<string, Promise<Cover>>();
  private readonly waiting: Array<() => void> = [];
  private parsing = 0;
  private bytes = 0;

  constructor(private readonly read = embeddedCover, private readonly maxBytes = 48 * 1024 * 1024,
    private readonly maxEntries = 256) {}

  async get(key: string, path: string): Promise<Cover> {
    const cached = this.entries.get(key);
    if (cached !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached;
    }
    const current = this.pending.get(key);
    if (current) return current;
    const reading = this.extract(path);
    this.pending.set(key, reading);
    try {
      // null is a successful parse without artwork. A rejected parse is never cached.
      const cover = await reading;
      const size = cover?.data.length ?? 0;
      if (size <= this.maxBytes && this.maxEntries > 0) {
        while (this.bytes + size > this.maxBytes || this.entries.size >= this.maxEntries) {
          const oldest = this.entries.keys().next().value!;
          this.bytes -= this.entries.get(oldest)?.data.length ?? 0;
          this.entries.delete(oldest);
        }
        this.bytes += size;
        this.entries.set(key, cover);
      }
      return cover;
    } finally {
      this.pending.delete(key);
    }
  }

  // Limit cold scans of distinct files. Large tags are allocated before the parser
  // can apply our picture size limit, and playback still needs filesystem workers.
  private async extract(path: string) {
    if (this.parsing < 3) this.parsing++;
    else await new Promise<void>(resolve => this.waiting.push(resolve));
    try { return await this.read(path); }
    finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.parsing--;
    }
  }
}
