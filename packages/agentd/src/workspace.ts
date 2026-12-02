import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ConversationRef, TaskAttachment } from '@nabu/shared';
import type { Db } from './db.js';

// What a task may touch on this computer: only the folders, repos and conversations the user attached.
// Every path is resolved and checked to stay inside its attached root (no "..", no links out).
// Git runs locally (status, diff, commit); a push is never run here — it waits for the user's approval.

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.venv', 'venv', '__pycache__', '.cache', 'target', 'out']);
const MAX_READ = 80_000;
const MAX_WRITE = 500_000;

function realRoot(root: string): string {
  return realpathSync(resolve(root));
}

/** Resolve a path inside an attached root, refusing anything that would leave it. */
export function inside(root: string, rel: string): string {
  const base = realRoot(root);
  const target = resolve(base, isAbsolute(rel) ? relative(base, rel) : rel);
  const checkFrom = existsSync(target) ? realpathSync(target) : target;
  if (checkFrom !== base && !checkFrom.startsWith(base + sep)) throw new Error('Path is outside the attached folder');
  const rest = relative(base, checkFrom).split(sep);
  if (rest[0] === '.git') throw new Error('The .git folder is managed by git, not edited directly');
  return target;
}

export function listFiles(root: string, sub = '.', maxEntries = 400): string[] {
  const base = realRoot(root);
  const start = inside(root, sub);
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= maxEntries || depth > 6) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= maxEntries) return;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        out.push(relative(base, join(dir, e.name)).replaceAll('\\', '/') + '/');
        walk(join(dir, e.name), depth + 1);
      } else if (e.isFile()) out.push(relative(base, join(dir, e.name)).replaceAll('\\', '/'));
    }
  };
  walk(start, 0);
  return out;
}

export function readText(root: string, rel: string): string {
  const p = inside(root, rel);
  const buf = readFileSync(p);
  if (buf.subarray(0, 8000).includes(0)) throw new Error('Binary file; not shown');
  const text = buf.toString('utf8');
  return text.length > MAX_READ ? text.slice(0, MAX_READ) + `\n…[truncated, ${text.length} chars]` : text;
}

export function writeText(root: string, rel: string, content: string): { path: string; bytes: number; created: boolean } {
  if (content.length > MAX_WRITE) throw new Error('File too large');
  const p = inside(root, rel);
  const created = !existsSync(p);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, 'utf8');
  return { path: relative(realRoot(root), p).replaceAll('\\', '/'), bytes: Buffer.byteLength(content), created };
}

export function searchText(root: string, query: string, maxHits = 40): string[] {
  const q = query.toLocaleLowerCase();
  const hits: string[] = [];
  for (const f of listFiles(root, '.', 3000)) {
    if (hits.length >= maxHits) break;
    if (f.endsWith('/')) continue;
    const p = inside(root, f);
    try {
      if (statSync(p).size > 400_000) continue;
      const buf = readFileSync(p);
      if (buf.subarray(0, 4000).includes(0)) continue;
      buf
        .toString('utf8')
        .split('\n')
        .forEach((line, i) => {
          if (hits.length < maxHits && line.toLocaleLowerCase().includes(q)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 200)}`);
        });
    } catch {
      /* unreadable file */
    }
  }
  return hits;
}

// ── git ──────────────────────────────────────────────────────────────────

export function git(repo: string, args: string[], timeout = 60_000): Promise<string> {
  return new Promise((res, rej) => {
    execFile(
      'git',
      args,
      { cwd: realRoot(repo), timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        if (err) rej(new Error((stderr || err.message).trim().slice(0, 2000)));
        else res((stdout + (stderr ? `\n${stderr}` : '')).trim());
      },
    );
  });
}

export async function branchOf(repo: string): Promise<string> {
  return git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

/** Commits on this branch that the remote does not have yet (or the latest ones when there is no upstream). */
export async function unpushed(repo: string): Promise<{ upstream: boolean; log: string }> {
  try {
    await git(repo, ['rev-parse', '--abbrev-ref', '@{u}']);
    return { upstream: true, log: await git(repo, ['log', '--oneline', '@{u}..HEAD']) };
  } catch {
    return { upstream: false, log: await git(repo, ['log', '--oneline', '-5']).catch(() => '') };
  }
}

/** The one outward git step; called only after the user approved it. Never forces. */
export async function push(repo: string, branch: string): Promise<string> {
  const { upstream } = await unpushed(repo);
  return git(repo, upstream ? ['push'] : ['push', '-u', 'origin', branch], 180_000);
}

export async function checkPath(path: string): Promise<{ ok: boolean; isRepo: boolean; branch: string | null; error?: string }> {
  try {
    if (!path.trim() || !isAbsolute(path)) return { ok: false, isRepo: false, branch: null, error: 'not_absolute' };
    if (!existsSync(path) || !statSync(path).isDirectory()) return { ok: false, isRepo: false, branch: null, error: 'not_folder' };
    try {
      const top = await git(path, ['rev-parse', '--show-toplevel']);
      return { ok: true, isRepo: !!top, branch: await branchOf(path).catch(() => null) };
    } catch {
      return { ok: true, isRepo: false, branch: null };
    }
  } catch (e) {
    return { ok: false, isRepo: false, branch: null, error: (e as Error).message };
  }
}

// ── conversations ────────────────────────────────────────────────────────

/** Recent conversations and e-mail threads the user can attach to a task. */
export function conversations(db: Db, query = ''): ConversationRef[] {
  const rows = db
    .prepare(
      `SELECT o.source_id, COALESCE(o.thread_key, o.id) AS thread_key, s.kind, MAX(o.occurred_at) AS last_at, COUNT(*) AS n,
              (SELECT subject FROM observations x WHERE x.source_id = o.source_id AND COALESCE(x.thread_key, x.id) = COALESCE(o.thread_key, o.id) ORDER BY x.occurred_at DESC LIMIT 1) AS subject
         FROM observations o JOIN sources s ON s.id = o.source_id
        WHERE o.occurred_at >= ?
        GROUP BY o.source_id, COALESCE(o.thread_key, o.id)
        ORDER BY last_at DESC LIMIT 400`,
    )
    .all(Date.now() - 45 * 86_400_000) as { source_id: string; thread_key: string; kind: string; last_at: number; n: number; subject: string | null }[];
  const q = query.trim().toLocaleLowerCase();
  return rows
    .map((r) => ({
      sourceId: r.source_id,
      threadKey: r.thread_key,
      sourceKind: r.kind,
      name: r.kind === 'whatsapp' ? (r.subject ?? '').replace(/^WhatsApp · /, '') : (r.subject ?? ''),
      lastAt: r.last_at,
      messages: r.n,
    }))
    .filter((c) => c.name && (!q || c.name.toLocaleLowerCase().includes(q)))
    .slice(0, 60);
}

/** The latest messages of an attached conversation, oldest first; the user is "Me". */
export function readConversation(db: Db, a: Extract<TaskAttachment, { kind: 'chat' }>, limit = 60): string {
  const rows = db
    .prepare(
      `SELECT occurred_at, author, content FROM observations
        WHERE source_id = ? AND (thread_key = ? OR id = ?) ORDER BY occurred_at DESC LIMIT ?`,
    )
    .all(a.sourceId, a.threadKey, a.threadKey, limit) as { occurred_at: number; author: string | null; content: string }[];
  return rows
    .reverse()
    .map((r) => {
      const body = r.content.slice(r.content.indexOf('\n\n') + 2).trim();
      return `[${new Date(r.occurred_at).toISOString().slice(0, 16).replace('T', ' ')}] ${r.author ?? '?'}: ${body.slice(0, a.sourceKind === 'whatsapp' ? 1500 : 4000)}`;
    })
    .join('\n');
}
