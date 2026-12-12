import Fastify, { LogController, type FastifyError } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { registerPlaylists } from './modules/playlists/routes.js';
import { PlaylistService } from './modules/playlists/service.js';
import { registerSongs } from './modules/songs/routes.js';
import { SongService } from './modules/songs/service.js';
import { registerCatalog } from './modules/catalog/routes.js';
import { CatalogService } from './modules/catalog/service.js';
import { registerAdmin } from './modules/admin/routes.js';
import { registerUpload, registerYoutube } from './modules/uploads/routes.js';
import { UploadService, type UploadOptions } from './modules/uploads/service.js';

export interface AppOptions {
  db: PrismaClient; token: string; audioRoot: string; logging?: boolean;
  upload?: UploadOptions;
}
export function buildApp(options: AppOptions) {
  const { db, token, audioRoot, upload } = options;
  const app = Fastify({
    logger: options.logging ? { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization'] } : false,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1024, requestTimeout: 900000, connectionTimeout: 60000,
    ajv: { customOptions: { removeAdditional: false } },
  });
  if (options.logging) {
    // Only log the route template. URLs can contain search text, song IDs or job IDs.
    app.addHook('onResponse', async (request, reply) => {
      const route = request.routeOptions.url ?? 'unmatched';
      if (route === '/health' && reply.statusCode === 200) return;
      const event = { method: request.method, route, status: reply.statusCode, responseTime: reply.elapsedTime };
      if (reply.statusCode >= 500) request.log.error(event, 'Request failed');
      else request.log.info(event, 'Request completed');
    });
    app.addHook('onRequestAbort', async request => {
      request.log.warn({ method: request.method, route: request.routeOptions.url }, 'Request aborted');
    });
  }
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error.validation) return reply.code(400).send({ error: 'Invalid request', details: error.validation });
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      request.log.info({ status: error.statusCode, code: error.code }, 'Request rejected');
      return reply.code(error.statusCode).send({ error: error.statusCode === 413 ? 'Request too large' : 'Invalid request' });
    }
    request.log.error({ err: error }, 'Request failed');
    return reply.code(503).send({ error: 'Service temporarily unavailable' });
  });
  registerAdmin(app, upload?.maxBytes ?? 256 * 1024 * 1024, Boolean(upload));
  app.register(async scope => registerSongs(scope, new SongService(db, audioRoot), token), { prefix: '/v1' });
  app.register(async scope => registerPlaylists(scope, new PlaylistService(db), token), { prefix: '/v1' });
  if (upload) {
    // One UploadService owns the single ingest slot shared by file uploads and YouTube imports.
    const uploads = new UploadService(db, audioRoot, upload);
    app.register(async scope => registerUpload(scope, uploads, upload));
    app.register(async scope => registerYoutube(scope, uploads, upload.adminToken), { prefix: '/admin/api' });
    app.register(async scope => registerCatalog(scope, new CatalogService(db, audioRoot), upload.adminToken), { prefix: '/admin/api' });
  }
  app.get('/health', async (_request, reply) => {
    try {
      await db.song.findFirst({ select: { id: true } });
      await db.playlist.findFirst({ select: { id: true } });
      return { status: 'ok' };
    } catch { return reply.code(503).send({ status: 'unavailable' }); }
  });
  return app;
}
