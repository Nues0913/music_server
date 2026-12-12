import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { UploadError } from './errors.js';

/** Extracts the video ID from a single YouTube or YouTube Music video/track link (playlist parameters are ignored). */
export function youtubeId(input: string) {
  let url: URL;
  try { url = new URL(input); } catch { throw new UploadError(400, '請輸入有效的 YouTube 影片網址'); }
  let id: string | null | undefined;
  if (url.protocol === 'https:' && !url.port && !url.username && !url.password) {
    if (url.hostname === 'youtu.be') id = url.pathname.slice(1);
    if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(url.hostname)) {
      id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    }
  }
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) throw new UploadError(400, '請貼上單一 YouTube 影片的 HTTPS 網址');
  return id;
}

/** YouTube rejected the current egress IP as a bot; a new egress IP usually succeeds. */
export class BotCheckError extends UploadError {}

/**
 * Downloads one track into staging. On a bot check, asks `rotateEgress` (the WARP sidecar) for a new
 * egress IP and retries once; jobs are serialized by UploadService, so rotations never overlap.
 */
export async function downloadYoutube(videoId: string, staging: string, limit: number, rotateEgress?: () => Promise<boolean>) {
  try { return await runDownloader(videoId, staging, limit); }
  catch (error) {
    if (!(error instanceof BotCheckError) || !rotateEgress || !await rotateEgress()) throw error;
    return runDownloader(videoId, staging, limit);
  }
}

/** Only forward runtime, locale and network settings. Child processes do not need API credentials or the API heap cap. */
export function downloaderEnvironment(source: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LANG', 'LC_ALL', 'LC_CTYPE', 'PYTHONPATH',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'YOUTUBE_PROXY',
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  ]) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  return env;
}

const script = fileURLToPath(new URL('../../../scripts/download-youtube.py', import.meta.url));
async function runDownloader(videoId: string, staging: string, limit: number) {
  const { stdout } = await promisify(execFile)('python3', [script, videoId, String(limit)], {
    cwd: staging, env: downloaderEnvironment(process.env), timeout: 8 * 60_000, maxBuffer: 256 * 1024, killSignal: 'SIGKILL',
  }).catch((error: Error & { code?: number; stderr?: string; killed?: boolean }) => {
    if (error.code === 3) throw new UploadError(413, '音檔超過下載容量');
    if (error.stderr?.includes('confirm you’re not a bot') || error.stderr?.includes("confirm you're not a bot")) {
      throw new BotCheckError(422, 'YouTube 要求伺服器登入驗證，更換出口 IP 後仍被判定為機器人，請稍後再試。');
    }
    if (error.killed) throw new UploadError(504, '下載逾時，請稍後再試');
    throw new UploadError(422, '無法下載此影片。請確認影片公開、已結束直播，且能從伺服器播放。');
  });
  const item = JSON.parse(stdout);
  if (!['webm', 'm4a'].includes(item.ext)) throw new UploadError(422, '沒有支援的音訊格式');
  return { source: join(staging, 'audio.' + item.ext), labels: { title: String(item.title || videoId), artist: String(item.artist || '') } };
}
