import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { bearerAuth } from '../../shared/http/auth.js';
import { boundedString, idParams, objectSchema } from '../../shared/http/schemas.js';
import { UploadError, uploadFailure } from './errors.js';
import { UploadService, type UploadOptions } from './service.js';
import { youtubeId } from './youtube.js';

export async function registerUpload(app: FastifyInstance, service: Pick<UploadService, 'upload'>, options: UploadOptions) {
  await app.register(multipart, { limits: { files: 1, fields: 2, parts: 3, fieldNameSize: 50,
    fieldSize: 2000, fileSize: options.maxBytes, headerPairs: 100 } });
  app.post('/v1/songs', { onRequest: bearerAuth(options.adminToken, '需要管理者上傳金鑰（ADMIN_TOKEN）') }, async (request, reply) => {
    if (!request.isMultipart()) return reply.code(415).send({ error: '請使用 multipart/form-data 上傳' });
    try {
      const result = await service.upload(request.parts());
      return reply.code(result.status).send(result.body);
    } catch (error) {
      const failure = uploadFailure(error);
      if (failure.unexpected) request.log.error({ err: error }, 'Upload failed');
      else if (failure.status === 507) request.log.warn({ status: failure.status }, 'Upload capacity exhausted');
      else request.log.info({ status: failure.status }, 'Upload rejected');
      if (failure.retryAfter) reply.header('Retry-After', failure.retryAfter);
      return reply.code(failure.status).send({ error: failure.error });
    }
  });
}

/** Background YouTube/YouTube Music import: POST returns a job ID that the admin page polls. */
export function registerYoutube(app: FastifyInstance, service: Pick<UploadService, 'startYoutube' | 'job' | 'drain'>, adminToken: string) {
  app.addHook('onRequest', bearerAuth(adminToken, '請輸入管理者金鑰'));
  app.addHook('onClose', () => service.drain());
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof UploadError) return reply.code(error.status).send({ error: error.message });
    throw error;
  });
  app.post<{ Body: { url: string } }>('/youtube', {
    bodyLimit: 8192, schema: { body: objectSchema({ url: boundedString(2048) }) },
  }, async (request, reply) => {
    const { log } = request;
    const started = performance.now();
    const job = service.startYoutube(youtubeId(request.body.url), outcome => {
      const event = { ...outcome, durationMs: Math.round(performance.now() - started) };
      if (outcome.state !== 'failed') log.info(event, 'YouTube import completed');
      else if (outcome.status === 503) log.error(event, 'YouTube import failed');
      else log.warn(event, 'YouTube import failed');
    });
    return reply.code(202).send(job);
  });
  app.get<{ Params: { id: string } }>('/youtube/:id', { schema: { params: idParams } }, async request => service.job(request.params.id));
}
