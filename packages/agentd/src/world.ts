import type { EntityConversation, EntityDetail, EntityView, GoalView } from '@nabu/shared';
import { audit, newId, now, type Db } from './db.js';
import { levelFor, threadLevel } from './autonomy.js';

// World model: who and what Nabu knows from the sources. A contact is someone who writes (a person or a
// firm, matched by name across WhatsApp and e-mail, plus their e-mail address); a group is a group chat.
// Every message links its sender and its group, so Nabu can see that Alex who asks in one group is the
// same Alex who complained in another, and what is still open with them. Built by code, no model.

const DAY = 86_400_000;

interface EntityRow {
  id: string;
  kind: EntityView['kind'];
  key: string;
  name: string;
  emails: string;
  notes: string;
  first_seen: number;
  last_seen: number;
}

/** "Alex Y." / "\"Temu\" <temu@x.com>" → display name and e-mail. Null for "Me" or names without letters. */
function contactOf(author: string | null): { name: string; email: string | null } | null {
  if (!author || author === 'Me') return null;
  const email = /<([^>\s]+@[^>\s]+)>/.exec(author)?.[1] ?? (/^\S+@\S+$/.test(author.trim()) ? author.trim() : null);
  let name = author.replace(/<[^>]*>/g, '').replace(/["']/g, '').trim();
  if (!name && email) name = email.split('@')[0]!;
  if (!/\p{L}/u.test(name)) return null;
  return { name: name.slice(0, 80), email: email?.toLowerCase() ?? null };
}

const norm = (s: string) =>
  s
    .toLocaleLowerCase('tr')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function upsert(db: Db, kind: EntityView['kind'], key: string, name: string, at: number, email: string | null): string {
  const row = db.prepare('SELECT id, emails, first_seen, last_seen FROM entities WHERE key = ?').get(key) as
    | { id: string; emails: string; first_seen: number; last_seen: number }
    | undefined;
  if (!row) {
    const id = newId();
    db.prepare('INSERT INTO entities (id, kind, key, name, emails, first_seen, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      kind,
      key,
      name,
      JSON.stringify(email ? [email] : []),
      at,
      at,
      now(),
    );
    return id;
  }
  const emails = JSON.parse(row.emails) as string[];
  if (email && !emails.includes(email)) emails.push(email);
  db.prepare('UPDATE entities SET emails = ?, first_seen = MIN(first_seen, ?), last_seen = MAX(last_seen, ?), name = CASE WHEN ? > last_seen THEN ? ELSE name END WHERE id = ?').run(
    JSON.stringify(emails.slice(0, 5)),
    at,
    at,
    at,
    name,
    row.id,
  );
  return row.id;
}

/** Link new messages to their senders and groups. Incremental (a cursor over observations); cheap. */
export function updateWorld(db: Db): number {
  const cur = Number((db.prepare("SELECT value FROM settings WHERE key = 'world_cursor'").get() as { value: string } | undefined)?.value ?? 0);
  const rows = db
    .prepare(
      `SELECT o.rowid AS rid, o.id, o.source_id, COALESCE(o.thread_key, o.id) AS thread_key, o.author, o.subject, o.occurred_at, s.kind
         FROM observations o JOIN sources s ON s.id = o.source_id
        WHERE o.rowid > ? ORDER BY o.rowid LIMIT 3000`,
    )
    .all(cur) as { rid: number; id: string; source_id: string; thread_key: string; author: string | null; subject: string | null; occurred_at: number; kind: string }[];
  if (!rows.length) return 0;
  const mention = db.prepare('INSERT OR IGNORE INTO entity_mentions (entity_id, observation_id, source_id, thread_key, at) VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      const c = contactOf(r.author);
      if (c) {
        const key = `c:${norm(c.name) || c.email}`;
        mention.run(upsert(db, 'contact', key, c.name, r.occurred_at, c.email), r.id, r.source_id, r.thread_key, r.occurred_at);
      }
      if (r.kind === 'whatsapp' && r.thread_key.endsWith('@g.us')) {
        const name = (r.subject ?? '').replace(/^WhatsApp · /, '').trim() || r.thread_key;
        mention.run(upsert(db, 'group', `g:${r.source_id}:${r.thread_key}`, name, r.occurred_at, null), r.id, r.source_id, r.thread_key, r.occurred_at);
      }
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('world_cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(rows.at(-1)!.rid));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return rows.length;
}

const IMPORTANT = `EXISTS (SELECT 1 FROM entity_mentions m JOIN facts f ON f.observation_id = m.observation_id
  WHERE m.entity_id = e.id AND f.importance >= 0.5 AND f.kind NOT IN ('newsletter', 'notification'))`;

function toView(db: Db, r: EntityRow & { mentions?: number; conversations?: number; important?: number }): EntityView {
  const counts =
    r.mentions === undefined
      ? (db.prepare('SELECT COUNT(*) AS mentions, COUNT(DISTINCT source_id || thread_key) AS conversations FROM entity_mentions WHERE entity_id = ?').get(r.id) as {
          mentions: number;
          conversations: number;
        })
      : { mentions: r.mentions, conversations: r.conversations ?? 0 };
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    emails: JSON.parse(r.emails) as string[],
    notes: r.notes,
    mentions: counts.mentions,
    conversations: counts.conversations,
    lastSeen: r.last_seen,
    important: r.important === undefined ? true : !!r.important,
  };
}

/** Who Nabu knows, most recent first. By default only those with important messages or notes. */
export function listEntities(db: Db, query = '', all = false): EntityView[] {
  const q = norm(query);
  const rows = db
    .prepare(
      `SELECT e.*, (SELECT COUNT(*) FROM entity_mentions m WHERE m.entity_id = e.id) AS mentions,
              (SELECT COUNT(DISTINCT source_id || thread_key) FROM entity_mentions m WHERE m.entity_id = e.id) AS conversations,
              ${IMPORTANT} AS important
         FROM entities e ORDER BY e.last_seen DESC LIMIT 1000`,
    )
    .all() as unknown as (EntityRow & { mentions: number; conversations: number; important: number })[];
  return rows
    .filter((r) => (all || r.important || r.notes.trim()) && (!q || norm(r.name).includes(q) || r.emails.toLowerCase().includes(q)))
    .slice(0, 200)
    .map((r) => toView(db, r));
}

function row(db: Db, id: string): EntityRow {
  const r = db.prepare('SELECT * FROM entities WHERE id = ?').get(id) as unknown as EntityRow | undefined;
  if (!r) throw new Error('Not found');
  return r;
}

export function setNotes(db: Db, id: string, notes: string): EntityView {
  db.prepare('UPDATE entities SET notes = ? WHERE id = ?').run(notes.slice(0, 2000), id);
  audit(db, 'user', 'entity.note', { id });
  return toView(db, row(db, id));
}

/** Conversations an entity appears in, newest first. */
function conversationsOf(db: Db, id: string): EntityConversation[] {
  const rows = db
    .prepare(
      `SELECT m.source_id, m.thread_key, s.kind, COUNT(*) AS n, MAX(m.at) AS last_at,
              (SELECT subject FROM observations o WHERE o.source_id = m.source_id AND COALESCE(o.thread_key, o.id) = m.thread_key ORDER BY o.occurred_at DESC LIMIT 1) AS subject
         FROM entity_mentions m JOIN sources s ON s.id = m.source_id
        WHERE m.entity_id = ? GROUP BY m.source_id, m.thread_key ORDER BY last_at DESC LIMIT 30`,
    )
    .all(id) as { source_id: string; thread_key: string; kind: string; n: number; last_at: number; subject: string | null }[];
  return rows.map((r) => ({
    sourceId: r.source_id,
    threadKey: r.thread_key,
    name: (r.subject ?? '').replace(/^WhatsApp · /, '') || r.thread_key,
    sourceKind: r.kind,
    messages: r.n,
    lastAt: r.last_at,
    level: threadLevel(db, r.source_id, r.thread_key),
    effective: levelFor(db, r.source_id, r.thread_key),
  }));
}

export function getEntity(db: Db, id: string, goalsFor: (threads: { sourceId: string; threadKey: string }[]) => GoalView[]): EntityDetail {
  const conversationsList = conversationsOf(db, id);
  const facts = (
    db
      .prepare(
        `SELECT f.payload, f.importance, o.occurred_at, o.subject FROM entity_mentions m
           JOIN facts f ON f.observation_id = m.observation_id JOIN observations o ON o.id = m.observation_id
          WHERE m.entity_id = ? AND f.importance >= 0.3 AND f.kind NOT IN ('newsletter', 'notification')
          ORDER BY o.occurred_at DESC LIMIT 15`,
      )
      .all(id) as { payload: string; importance: number; occurred_at: number; subject: string | null }[]
  ).map((f) => ({
    summary: (JSON.parse(f.payload) as { summary?: string }).summary ?? '',
    at: f.occurred_at,
    importance: f.importance,
    where: (f.subject ?? '').replace(/^WhatsApp · /, ''),
  }));
  return { ...toView(db, row(db, id)), conversationsList, facts, goals: goalsFor(conversationsList) };
}

/**
 * What Nabu knows about the people and group in a conversation, for its thinking: the user's notes,
 * the other conversations they are in lately and what was important there, and what is still open.
 */
export function knowledgeFor(db: Db, sourceId: string, threadKey: string, openItems: (threads: { sourceId: string; threadKey: string }[]) => string[]): string {
  const ents = db
    .prepare(
      `SELECT e.id, e.kind, e.name, e.notes, COUNT(*) AS n FROM entity_mentions m JOIN entities e ON e.id = m.entity_id
        WHERE m.source_id = ? AND m.thread_key = ? AND m.at >= ? GROUP BY e.id ORDER BY e.kind = 'group' DESC, n DESC LIMIT 4`,
    )
    .all(sourceId, threadKey, now() - 3 * DAY) as { id: string; kind: string; name: string; notes: string }[];
  const parts: string[] = [];
  for (const e of ents) {
    const others = db
      .prepare(
        `SELECT m.source_id, m.thread_key, MAX(m.at) AS last_at,
                (SELECT subject FROM observations o WHERE o.source_id = m.source_id AND COALESCE(o.thread_key, o.id) = m.thread_key ORDER BY o.occurred_at DESC LIMIT 1) AS subject,
                (SELECT json_extract(f.payload, '$.summary') FROM entity_mentions m2 JOIN facts f ON f.observation_id = m2.observation_id
                  WHERE m2.entity_id = m.entity_id AND m2.source_id = m.source_id AND m2.thread_key = m.thread_key AND f.importance >= 0.5
                  ORDER BY m2.at DESC LIMIT 1) AS important
           FROM entity_mentions m WHERE m.entity_id = ? AND NOT (m.source_id = ? AND m.thread_key = ?) AND m.at >= ?
          GROUP BY m.source_id, m.thread_key ORDER BY last_at DESC LIMIT 3`,
      )
      .all(e.id, sourceId, threadKey, now() - 14 * DAY) as { source_id: string; thread_key: string; subject: string | null; important: string | null }[];
    const lines: string[] = [];
    if (e.notes.trim()) lines.push(`  User's note: ${e.notes.trim().slice(0, 300)}`);
    // Only conversations where something important happened; newsletters and chatter add noise.
    for (const o of others.filter((x) => x.important)) {
      const where = (o.subject ?? '').replace(/^WhatsApp · /, '');
      lines.push(`  Also in "${where}"${o.important ? `: ${o.important}` : ''}`);
    }
    const open = openItems([{ sourceId, threadKey }, ...others.map((o) => ({ sourceId: o.source_id, threadKey: o.thread_key }))]);
    for (const x of open.slice(0, 3)) lines.push(`  Open: ${x}`);
    if (lines.length) parts.push(`${e.kind === 'group' ? 'Group' : 'Contact'} ${e.name}:\n${lines.join('\n')}`);
  }
  return parts.join('\n').slice(0, 1600);
}
