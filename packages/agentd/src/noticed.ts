import type { NoticedView } from '@nabu/shared';
import type { Db } from './db.js';
import type { Extraction } from './extract.js';

interface Row {
  id: string;
  observation_id: string;
  payload: string;
  importance: number;
  author: string | null;
  subject: string | null;
  thread_key: string | null;
  occurred_at: number;
  kind: string;
}

/**
 * "Fark ettiklerim": important facts from the sources, one row per conversation or e-mail thread
 * (twenty messages about one transfer are one thing noticed, not twenty). The user's own messages
 * are context, not news, and are left out.
 */
export function listNoticed(db: Db, days = 3): NoticedView[] {
  const since = Date.now() - days * 86_400_000;
  const rows = db
    .prepare(
      `SELECT f.id, f.observation_id, f.payload, f.importance, o.author, o.subject, o.thread_key, o.occurred_at, s.kind
         FROM facts f
         JOIN observations o ON o.id = f.observation_id
         JOIN sources s ON s.id = o.source_id
        WHERE o.occurred_at >= ? AND f.importance >= 0.5 AND COALESCE(o.author, '') != 'Me'
          AND f.kind NOT IN ('newsletter', 'notification')
        ORDER BY o.occurred_at DESC
        LIMIT 600`,
    )
    .all(since) as unknown as Row[];

  const byThread = new Map<string, NoticedView>();
  for (const r of rows) {
    const key = r.thread_key ?? r.observation_id;
    const seen = byThread.get(key);
    if (seen) {
      seen.count += 1;
      // Keep the newest message, but let a more important one in the same thread win.
      if (r.importance > seen.importance + 0.25) Object.assign(seen, view(r), { count: seen.count });
      continue;
    }
    byThread.set(key, view(r));
  }
  return [...byThread.values()].slice(0, 80);
}

function view(r: Row): NoticedView {
  let f: Partial<Extraction> = {};
  try {
    f = JSON.parse(r.payload) as Extraction;
  } catch {
    /* keep defaults */
  }
  const subject = r.subject ?? '';
  return {
    id: r.id,
    observationId: r.observation_id,
    category: f.category ?? 'other',
    summary: f.summary ?? subject,
    importance: r.importance,
    needsReply: !!f.needsReply,
    requestedAction: f.requestedAction ?? null,
    author: r.author,
    where: r.kind === 'whatsapp' ? subject.replace(/^WhatsApp · /, '') : subject,
    sourceKind: r.kind,
    occurredAt: r.occurred_at,
    count: 1,
  };
}
