import { parseFile } from 'music-metadata';

/** Covers are not stored separately: they are read from the audio tags on request. */
const maxCoverBytes = 5 * 1024 * 1024;
const ascii = (data: Uint8Array, start: number, end: number) => Buffer.from(data.subarray(start, end)).toString('latin1');
const coverTypes = [
  { mimeType: 'image/jpeg', matches: (data: Uint8Array) => data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff },
  { mimeType: 'image/png', matches: (data: Uint8Array) => ascii(data, 0, 8) === '\x89PNG\r\n\x1a\n' },
  { mimeType: 'image/webp', matches: (data: Uint8Array) => ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 12) === 'WEBP' },
];

/**
 * Front cover (or the first picture) embedded in the audio tags. The MIME type comes from the image
 * bytes, not the tag. Missing, unsupported, oversized or unreadable artwork returns null.
 */
export async function embeddedCover(path: string) {
  const metadata = await parseFile(path, { duration: false, skipCovers: false }).catch(() => null);
  const pictures = metadata?.common.picture ?? [];
  const data = (pictures.find(picture => /front/i.test(picture.type ?? '')) ?? pictures[0])?.data;
  if (!data?.length || data.length > maxCoverBytes) return null;
  const type = coverTypes.find(candidate => candidate.matches(data));
  return type ? { data: Buffer.from(data), mimeType: type.mimeType } : null;
}
