import type { FastifyInstance } from 'fastify';
import { bearerAuth } from '../../shared/http/auth.js';
import { boundedString, idParams, objectSchema, uuidPattern } from '../../shared/http/schemas.js';
import { CatalogError, CatalogService, type CatalogQuery, type SongEdit } from './service.js';

const optionalText = { type: ['string', 'null'], maxLength: 500 };
const optionalNumber = { type: ['integer', 'null'], minimum: 1, maximum: 9999 };
const editSchema = {
  ...objectSchema({ title: boundedString(500), artist: optionalText, album: optionalText, genre: optionalText,
    year: optionalNumber, trackNumber: optionalNumber }, []),
  minProperties: 1,
};

/** Admin song editing and deletion; shares ADMIN_TOKEN with uploads. */
export function registerCatalog(app: FastifyInstance, service: Pick<CatalogService, keyof CatalogService>, adminToken: string) {
  app.addHook('onRequest', bearerAuth(adminToken, '請輸入管理者金鑰'));
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof CatalogError) return reply.code(error.status).send({ error: error.message });
    throw error;
  });
  app.get<{ Querystring: CatalogQuery }>('/songs', {
    schema: { querystring: objectSchema({ query: { type: 'string', maxLength: 200 }, cursor: { type: 'string', pattern: uuidPattern } }, []) },
  }, request => service.list(request.query));
  app.patch<{ Params: { id: string }; Body: SongEdit }>('/songs/:id', {
    bodyLimit: 16384, schema: { params: idParams, body: editSchema },
  }, async (request, reply) => {
    await service.edit(request.params.id, request.body);
    return reply.code(204).send();
  });
  app.delete<{ Params: { id: string } }>('/songs/:id', { schema: { params: idParams } }, async (request, reply) => {
    await service.remove(request.params.id);
    return reply.code(204).send();
  });
}
