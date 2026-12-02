import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Cross-process lock for publishing or removing library audio. mkdir fails with EEXIST while another
 * import/delete owns it; a lock left by a crash needs operator inspection, so it is never stolen.
 */
export async function withImportLock<T>(audioRoot: string, run: () => Promise<T>) {
  await mkdir(audioRoot, { recursive: true });
  const lock = join(audioRoot, '.import-lock');
  await mkdir(lock);
  try { return await run(); }
  finally { await rm(lock, { recursive: true }); }
}
