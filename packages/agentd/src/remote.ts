import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer } from 'ws';
import type { Handlers } from './rpc.js';
import { serveSocket } from './server.js';
import { log } from './events.js';

// Phone access from anywhere: the same React UI served over HTTP plus the JSON-RPC socket,
// published through a Cloudflare quick tunnel. Off unless remote.json says enabled.
// Guarded by a long random key that travels only in the link's #fragment (never sent to servers).

type RemoteConfig = { enabled: boolean; token: string; url?: string; link?: string };

/** Things that need passwords or change what Nabu can read stay on the computer. */
const BLOCKED = new Set(['secrets.set', 'sources.addEmail', 'sources.addWhatsApp', 'sources.remove', 'tasks.checkPath', 'projects.create', 'projects.delete', 'autonomy.set']);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

function configPath(dataDir: string): string {
  return join(dataDir, 'remote.json');
}

export function readRemoteConfig(dataDir: string): RemoteConfig | null {
  try {
    return JSON.parse(readFileSync(configPath(dataDir), 'utf8')) as RemoteConfig;
  } catch {
    return null;
  }
}

function saveConfig(dataDir: string, c: RemoteConfig): void {
  writeFileSync(configPath(dataDir), JSON.stringify(c, null, 2), { mode: 0o600 });
}

export async function startRemote(handlers: Handlers, dataDir: string): Promise<(() => void) | null> {
  const cfg = readRemoteConfig(dataDir);
  if (!cfg?.enabled) return null;
  // From the phone a task may use conversations, but never folders or repositories on this computer:
  // anyone holding the link could otherwise read or change files here.
  const phoneHandlers: Handlers = {
    ...handlers,
    'tasks.ask': (p) => {
      if (p.attachments?.some((x) => x.kind !== 'chat')) throw new Error('Klasör ve repo yalnızca bilgisayardaki Nabu uygulamasından eklenebilir.');
      return handlers['tasks.ask'](p);
    },
    'rules.create': (p) => {
      if (p.attachments?.some((x) => x.kind !== 'chat')) throw new Error('Klasör ve repo yalnızca bilgisayardaki Nabu uygulamasından eklenebilir.');
      return handlers['rules.create'](p);
    },
  };
  const webDir = process.env.NABU_WEB_DIR;
  if (!webDir || !existsSync(join(webDir, 'index.html'))) {
    log('warn', 'Uzaktan erişim: arayüz dosyaları bulunamadı (NABU_WEB_DIR).');
    return null;
  }
  if (!cfg.token || cfg.token.length < 40) cfg.token = randomBytes(32).toString('base64url');
  const expected = Buffer.from(cfg.token);

  // Failed key attempts per client; the tunnel passes the real address in CF-Connecting-IP.
  const failures = new Map<string, { n: number; until: number }>();
  const clientOf = (req: IncomingMessage) => String(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress ?? '?');

  const http = createServer((req, res) => serveStatic(webDir, req, res));
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const who = clientOf(req);
    const f = failures.get(who);
    if (f && f.until > Date.now()) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      return socket.destroy();
    }
    // Only pages served from this same address may open the socket.
    const origin = req.headers.origin;
    const sameOrigin = !origin || new URL(origin).host === req.headers.host;
    const given = Buffer.from(url.searchParams.get('token') ?? '');
    const ok = url.pathname === '/ws' && sameOrigin && given.length === expected.length && timingSafeEqual(given, expected);
    if (!ok) {
      const next = { n: (f?.n ?? 0) + 1, until: 0 };
      if (next.n >= 10) next.until = Date.now() + 15 * 60_000;
      failures.set(who, next);
      log('warn', `Uzaktan erişim: geçersiz anahtar denemesi (${who}).`);
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    failures.delete(who);
    wss.handleUpgrade(req, socket, head, (ws) => {
      log('info', `Uzaktan erişim: telefon bağlandı (${who}).`);
      serveSocket(ws, phoneHandlers, (m) => !BLOCKED.has(m));
    });
  });

  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  log('info', `Uzaktan erişim sunucusu: 127.0.0.1:${port}`);

  // Tunnel: cloudflared prints the public https address on stderr. Restarted if it dies.
  let tunnel: ChildProcess | null = null;
  let stopped = false;
  const bin = join(dataDir, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  const openTunnel = () => {
    if (stopped) return;
    if (!existsSync(bin)) {
      log('warn', `Uzaktan erişim: tünel programı yok (${bin}).`);
      return;
    }
    tunnel = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
    const onOut = (d: Buffer) => {
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(d.toString());
      if (m && m[0] !== cfg.url) {
        cfg.url = m[0];
        cfg.link = `${m[0]}/#k=${cfg.token}`;
        saveConfig(dataDir, cfg);
        log('info', `Uzaktan erişim adresi: ${m[0]}`);
      }
    };
    tunnel.stderr?.on('data', onOut);
    tunnel.stdout?.on('data', onOut);
    tunnel.on('exit', (code) => {
      tunnel = null;
      if (stopped) return;
      log('warn', `Uzaktan erişim tüneli kapandı (${code}); yeniden açılıyor.`);
      setTimeout(openTunnel, 10_000);
    });
  };
  saveConfig(dataDir, cfg);
  openTunnel();

  return () => {
    stopped = true;
    tunnel?.kill();
    wss.close();
    http.close();
  };
}

function serveStatic(webDir: string, req: IncomingMessage, res: ServerResponse): void {
  const headers = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, headers).end();
  let path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (path === '/' || path === '') path = '/index.html';
  const root = normalize(webDir);
  const file = normalize(join(root, path));
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
    return void res.writeHead(404, headers).end();
  }
  const ext = extname(file).toLowerCase();
  res.writeHead(200, {
    ...headers,
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
  });
  if (req.method === 'HEAD') return void res.end();
  res.end(readFileSync(file));
}
