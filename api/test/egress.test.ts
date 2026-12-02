import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { rotateEgress } from '../src/modules/uploads/egress.js';
import { youtubeEgressControl } from '../src/config.js';

async function controlServer(reply: (socket: Socket) => void) {
  const server = createServer(reply);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { address: `127.0.0.1:${port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

test('rotation succeeds only when the WARP control replies ok', async () => {
  for (const [reply, expected] of [['ok\n', true], ['error\n', false], ['', false]] as const) {
    const server = await controlServer(socket => socket.end(reply));
    try { assert.equal(await rotateEgress(server.address), expected, JSON.stringify(reply)); }
    finally { await server.close(); }
  }
});

test('unreachable or silent controls fail without throwing', async () => {
  const closed = await controlServer(socket => socket.destroy());
  const address = closed.address; await closed.close();
  assert.equal(await rotateEgress(address), false);
  const silent = await controlServer(() => {});
  try { assert.equal(await rotateEgress(silent.address, 100), false); }
  finally { await silent.close(); }
});

test('egress control address must be host:port', () => {
  const previous = process.env.YOUTUBE_EGRESS_CONTROL;
  try {
    process.env.YOUTUBE_EGRESS_CONTROL = ''; assert.equal(youtubeEgressControl(), undefined);
    process.env.YOUTUBE_EGRESS_CONTROL = 'warp:1081'; assert.equal(youtubeEgressControl(), 'warp:1081');
    process.env.YOUTUBE_EGRESS_CONTROL = 'http://warp:1081'; assert.throws(() => youtubeEgressControl());
  } finally {
    if (previous === undefined) delete process.env.YOUTUBE_EGRESS_CONTROL; else process.env.YOUTUBE_EGRESS_CONTROL = previous;
  }
});
