import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import type { Multipart } from '@fastify/multipart';
import { uploadDiskBudget, type CapacityLimits } from '../../storage/capacity.js';
import { importStagedUpload, findYoutubeRecording } from '../ingestion/importer.js';
import { receiveMultipart } from './multipart.js';
import { BotCheckError, downloadYoutube } from './youtube.js';
import { rotateEgress } from './egress.js';
import type { ImportLabels } from '../ingestion/metadata.js';
import { UploadError, uploadFailure } from './errors.js';

export type UploadOptions = CapacityLimits & { adminToken: string; youtubeEgressControl?: string; };
type IngestOptions = Omit<UploadOptions, 'adminToken'>;
export interface YoutubeJob { state: 'downloading' | 'imported' | 'duplicate' | 'failed'; message?: string; songId?: string; }
type YoutubeOutcome = { state: 'imported' | 'duplicate' } | { state: 'failed'; status: number; botCheck: boolean };
const maxJobs = 32;

/**
 * Owns the in-process ingest slot shared by multipart uploads and YouTube imports. YouTube jobs run in
 * the background (downloads can take minutes); their results stay in memory for polling and are lost on restart.
 */
export class UploadService {
  private uploading = false;
  private readonly jobs = new Map<string, YoutubeJob>();
  private running?: Promise<void>;
  constructor(private readonly db: PrismaClient, private readonly audioRoot: string, private readonly limits: IngestOptions) {}
  async upload(parts: AsyncIterable<Multipart>) {
    if (this.running) throw new UploadError(409, '已有匯入正在處理', '5');
    return this.ingest((staging, budget) => receiveMultipart(parts, staging, this.limits.maxBytes, budget));
  }

  startYoutube(videoId: string, onComplete: (outcome: YoutubeOutcome) => void) {
    if (this.uploading || this.running) throw new UploadError(409, '已有匯入正在處理');
    const id = randomUUID();
    if (this.jobs.size >= maxJobs) this.jobs.delete(this.jobs.keys().next().value!);
    this.jobs.set(id, { state: 'downloading' });
    this.running = this.fromYoutube(videoId).then(result => {
      this.jobs.set(id, { state: result.status, songId: result.id });
      onComplete({ state: result.status });
    }, error => {
      const failure = uploadFailure(error);
      this.jobs.set(id, { state: 'failed', message: failure.error });
      // Downloader exceptions may contain the submitted URL, stderr or credentials.
      onComplete({ state: 'failed', status: failure.status, botCheck: error instanceof BotCheckError });
    }).finally(() => { this.running = undefined; });
    return { id };
  }

  private async fromYoutube(videoId: string): Promise<{ status: 'imported' | 'duplicate'; id: string }> {
    // Skip the download entirely when this video is already in the library with intact audio.
    const known = await findYoutubeRecording(this.db, this.audioRoot, videoId);
    if (known?.valid) return { status: 'duplicate', id: known.song.id };
    const control = this.limits.youtubeEgressControl;
    const rotate = control ? () => rotateEgress(control) : undefined;
    const result = await this.ingest((staging, budget) =>
      downloadYoutube(videoId, staging, Math.min(budget, this.limits.maxBytes), rotate), videoId);
    return result.body;
  }

  job(id: string): YoutubeJob {
    const result = this.jobs.get(id);
    if (!result) throw new UploadError(404, '找不到匯入工作，可重新提交相同網址');
    return result;
  }

  /** Lets an in-flight YouTube import finish before the database disconnects on shutdown. */
  async drain() { await this.running; }

  private async ingest(prepare: (staging: string, budget: number) => Promise<{ source: string; labels: ImportLabels }>, videoId?: string) {
    if (this.uploading) throw new UploadError(409, '已有上傳正在處理，請稍後再試', '5');
    this.uploading = true;
    let staging: string | undefined;
    try {
      const stagingRoot = join(this.audioRoot, '.uploads');
      await mkdir(stagingRoot, { recursive: true });
      const diskBudget = await uploadDiskBudget(stagingRoot, this.limits.minFreeBytes);
      if (diskBudget <= 0) throw new UploadError(507, '磁碟可用空間不足');
      staging = await mkdtemp(join(stagingRoot, 'upload-'));
      const { source, labels } = await prepare(staging, diskBudget);
      const result = await importStagedUpload({ ...this.limits, db: this.db, audioRoot: this.audioRoot, inbox: staging, videoId }, source, labels);
      const song = await this.db.song.findUniqueOrThrow({ where: { id: result.id }, select: { id: true, title: true, artist: true, status: true } });
      return { status: result.status === 'imported' ? 201 : 200, body: { ...result, song } };
    } finally {
      try { if (staging) await rm(staging, { recursive: true, force: true }); }
      finally { this.uploading = false; }
    }
  }
}
