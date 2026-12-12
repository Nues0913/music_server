import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, rename } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { InvalidAudioError } from './errors.js';

export async function copyAudio(source: string, temporary: string, expectedSize: number, maxBytes: number) {
  let bytes = 0;
  const hash = createHash('sha256');
  const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    bytes += chunk.length;
    if (bytes > expectedSize || bytes > maxBytes) return callback(new InvalidAudioError('Input grew during import'));
    hash.update(chunk);
    callback(null, chunk);
  } });
  await pipeline(createReadStream(source), meter, createWriteStream(temporary, { flags: 'wx' }));
  if (bytes !== expectedSize) throw new InvalidAudioError('Input changed during import');
  return { byteSize: bytes, sha256: hash.digest('hex') };
}

/** Move a private, completed upload into the library's temporary namespace. Separate mounts require a copy. */
export async function moveUpload(source: string, temporary: string, expectedSize: number) {
  try { await rename(source, temporary); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EXDEV') return null;
    throw error;
  }
  const file = await lstat(temporary);
  if (!file.isFile() || file.nlink !== 1) throw new InvalidAudioError('Expected a private upload file');
  const sha256 = await audioDigest(temporary, expectedSize);
  if (!sha256) throw new InvalidAudioError('Input changed during import');
  return { byteSize: expectedSize, sha256 };
}

async function audioDigest(path: string, size: number) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    if (bytes > size) return null;
    hash.update(chunk);
  }
  return bytes === size ? hash.digest('hex') : null;
}

export async function audioMatches(path: string, size: number, sha256: string): Promise<boolean> {
  return (await audioDigest(path, size)) === sha256;
}
