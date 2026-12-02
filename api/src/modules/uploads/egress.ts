import { connect } from 'node:net';

/**
 * Asks the WARP sidecar (warp/rotate.sh, `host:port`) for a new egress IP. Resolves true only on an
 * "ok" reply; connection errors, "error" or a timeout resolve false so the caller keeps the original failure.
 */
export function rotateEgress(address: string, timeoutMs = 40_000) {
  const separator = address.lastIndexOf(':');
  const host = address.slice(0, separator), port = Number(address.slice(separator + 1));
  return new Promise<boolean>(resolve => {
    let reply = '';
    const socket = connect({ host, port });
    socket.setEncoding('utf8').setTimeout(timeoutMs, () => socket.destroy());
    socket.on('data', chunk => { reply += chunk; if (reply.length > 64) socket.destroy(); });
    socket.on('error', () => resolve(false));
    // Send nothing and wait: the control replies once the rotation finishes, then closes.
    socket.on('close', () => resolve(reply.trim() === 'ok'));
  });
}
