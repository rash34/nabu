import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { RpcRequest, RpcResponse } from '@nabu/shared';
import type { Handlers } from './rpc.js';
import { bus, log } from './events.js';

// Local API: JSON-RPC over WebSocket on loopback only, guarded by a random token
// that the desktop shell receives from agentd at startup (report §6, "Yerel API").
export async function startServer(handlers: Handlers): Promise<{ port: number; token: string; close: () => void }> {
  const token = randomBytes(24).toString('hex');
  const http = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true });

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const given = Buffer.from(url.searchParams.get('token') ?? '');
    const expected = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => serveSocket(ws, handlers));

  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    token,
    close: () => {
      wss.close();
      http.close();
    },
  };
}

/** Serves JSON-RPC and pushes agent events on one socket. `allow` can hide methods from a caller. */
export function serveSocket(ws: WebSocket, handlers: Handlers, allow: (method: string) => boolean = () => true): void {
  const off = bus.onEvent((event) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ event }));
  });
  ws.on('close', off);
  ws.on('message', async (raw) => {
    let req: RpcRequest;
    try {
      req = JSON.parse(raw.toString()) as RpcRequest;
    } catch {
      return;
    }
    const res: RpcResponse = { id: req.id };
    const handler = handlers[req.method] as ((p: unknown) => unknown) | undefined;
    try {
      if (!handler) throw new Error(`Bilinmeyen metot: ${req.method}`);
      if (!allow(req.method)) throw new Error('Bu işlem yalnızca bilgisayardaki Nabu uygulamasından yapılabilir.');
      res.result = await handler(req.params);
    } catch (err) {
      res.error = { message: err instanceof Error ? err.message : String(err) };
      log('warn', `RPC ${req.method} hatası: ${res.error.message}`);
    }
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(res));
  });
}
