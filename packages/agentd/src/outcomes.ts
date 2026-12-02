import type { InsightView, ProposedAction, TaskView } from '@nabu/shared';
import { audit, newId, now, type Db } from './db.js';
import { activity, bus, log } from './events.js';
import { createTask, getTask } from './executor.js';
import { getInsight, recordFeedback } from './notice.js';
import { createReminder } from './reminders.js';
import { m } from './i18n.js';
import { createVerifyGoal } from './goals.js';

// After a card: what happens next. A draft is used or dropped, a new version is asked for, a card is
// put away until later or followed, and Nabu watches the conversation to see the user's real answer.
// Nabu never sends anything itself; it only sees what the user sent in the sources it reads.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long a draft waits for the user's reply to show up in the conversation. */
const WATCH_DAYS = 7;
/** When a followed conversation is checked again. */
const FOLLOW_AFTER = DAY;

const bodyOf = (content: string) => content.slice(content.indexOf('\n\n') + 2).trim();

function emitTask(db: Db, id: string): TaskView {
  const view = getTask(db, id);
  bus.emitEvent({ type: 'task.updated', task: view });
  return view;
}

/** Words shared by two texts, as a share of the shorter one (0..1). */
function overlap(a: string, b: string): number {
  const words = (s: string) => new Set(s.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

export function learnStyle(db: Db, channel: string | null, draft: string, sent: string): void {
  const d = draft.trim();
  const s = sent.trim();
  if (!d || !s || d === s) return;
  db.prepare('INSERT INTO style_examples (id, channel, draft, sent, created_at) VALUES (?, ?, ?, ?, ?)').run(newId(), channel, d.slice(0, 2000), s.slice(0, 2000), now());
  // Keep the newest few per channel; old habits fade.
  db.prepare(
    'DELETE FROM style_examples WHERE channel IS ? AND id NOT IN (SELECT id FROM style_examples WHERE channel IS ? ORDER BY created_at DESC LIMIT 20)',
  ).run(channel, channel);
}

// ── Drafts ────────────────────────────────────────────────────────────────

export function setOutcome(db: Db, id: string, outcome: 'sent' | 'dismissed', sentText?: string): TaskView {
  const task = getTask(db, id);
  db.prepare('UPDATE tasks SET outcome = ?, outcome_at = ? WHERE id = ?').run(outcome, now(), id);
  const draft = task.drafts[0];
  // The user edited the draft in Nabu before sending: that edit is the clearest lesson in how they write.
  if (outcome === 'sent' && draft && sentText) learnStyle(db, draft.channel, draft.body, sentText);
  if (outcome === 'sent') createVerifyGoal(db, id);
  audit(db, 'user', `task.${outcome}`, { id, edited: !!sentText && sentText.trim() !== draft?.body.trim() });
  return emitTask(db, id);
}

export function reviseTask(db: Db, id: string, feedback: string): TaskView {
  const old = getTask(db, id);
  const ask = feedback.trim().slice(0, 1000);
  if (!ask) throw new Error('Empty request');
  const prev = old.drafts.map((d) => d.body).join('\n---\n') || old.result || '';
  // The original job stays as it was; the user's change request is trusted, the old draft is a starting point.
  const instruction =
    `${old.instruction.split('\n\nPrevious version:')[0]}\n\nPrevious version:\n${prev.slice(0, 3000)}\n\n` +
    `The user wants this changed: ${ask}\nPrepare the new version with that change. Do not send anything.`;
  let insight: InsightView | null = null;
  try {
    insight = old.insightId ? getInsight(db, old.insightId) : null;
  } catch {
    /* card removed */
  }
  db.prepare("UPDATE tasks SET outcome = 'revised', outcome_at = ? WHERE id = ?").run(now(), id);
  emitTask(db, id);
  audit(db, 'user', 'task.revise', { id });
  return createTask(db, old.title, instruction, insight, old.attachments, old.ruleId);
}

// ── Cards put away ────────────────────────────────────────────────────────

export function remindLater(db: Db, id: string, at: number): { insight: InsightView } {
  const insight = getInsight(db, id);
  if (insight.status !== 'pending') throw new Error(m('ins.answered'));
  createReminder(db, insight.title, Math.max(at, now() + 60_000), null);
  recordFeedback(db, insight, 'accept');
  const updated = getInsight(db, id);
  bus.emitEvent({ type: 'insight.updated', insight: updated });
  return { insight: updated };
}

/** The conversation a card is about (its first evidence), if any. */
function threadOfInsight(db: Db, insight: InsightView): { sourceId: string; threadKey: string } | null {
  const oid = insight.evidence[0]?.observationId;
  if (!oid) return null;
  return (
    (db.prepare('SELECT source_id AS sourceId, COALESCE(thread_key, id) AS threadKey FROM observations WHERE id = ?').get(oid) as
      | { sourceId: string; threadKey: string }
      | undefined) ?? null
  );
}

export function startFollow(db: Db, insight: InsightView): void {
  const th = threadOfInsight(db, insight);
  if (!th) return;
  const t = now();
  db.prepare('INSERT INTO follows (id, insight_id, source_id, thread_key, title, since, check_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    newId(),
    insight.id,
    th.sourceId,
    th.threadKey,
    insight.title,
    t,
    t + FOLLOW_AFTER,
    t,
  );
  audit(db, 'user', 'insight.follow', { id: insight.id });
}

/** Accepting a card whose action is not a task: a reminder or following the conversation. */
export function acceptWithoutTask(db: Db, insight: InsightView, action: ProposedAction): void {
  if (action.kind === 'remind') createReminder(db, insight.title, action.dueAt ?? now() + 2 * HOUR, null);
  else if (action.kind === 'follow') startFollow(db, insight);
}

// ── Watching for the user's real answer ───────────────────────────────────

function firstMineAfter(db: Db, sourceId: string, threadKey: string, after: number): { content: string; occurred_at: number } | undefined {
  return db
    .prepare(
      "SELECT content, occurred_at FROM observations WHERE source_id = ? AND (thread_key = ? OR id = ?) AND author = 'Me' AND occurred_at > ? ORDER BY occurred_at LIMIT 1",
    )
    .get(sourceId, threadKey, threadKey, after) as { content: string; occurred_at: number } | undefined;
}

/**
 * Cheap pass, no model: close drafts the user answered in the conversation (and learn from how the
 * sent text differs from the draft), and bring back followed conversations that stalled.
 */
export function checkOutcomes(db: Db): number {
  let changed = 0;
  const tasks = db
    .prepare("SELECT id, watch, finished_at, outcome, drafts FROM tasks WHERE watch IS NOT NULL AND (outcome IS NULL OR outcome = 'sent') AND finished_at >= ?")
    .all(now() - WATCH_DAYS * DAY) as { id: string; watch: string; finished_at: number; outcome: string | null; drafts: string }[];
  for (const t of tasks) {
    const w = JSON.parse(t.watch) as { sourceId: string; threadKey: string };
    const mine = firstMineAfter(db, w.sourceId, w.threadKey, t.finished_at);
    if (!mine) continue;
    const draft = (JSON.parse(t.drafts) as { body: string; channel: string | null }[])[0];
    const sent = bodyOf(mine.content);
    // Only a reply that is about the draft teaches style; an unrelated message only closes the card.
    if (draft && overlap(draft.body, sent) >= 0.25) learnStyle(db, draft.channel, draft.body, sent);
    createVerifyGoal(db, t.id);
    db.prepare("UPDATE tasks SET outcome = 'replied', outcome_at = ?, watch = NULL WHERE id = ?").run(mine.occurred_at, t.id);
    emitTask(db, t.id);
    changed++;
  }

  const follows = db.prepare("SELECT * FROM follows WHERE status = 'watching'").all() as {
    id: string;
    insight_id: string;
    source_id: string;
    thread_key: string;
    title: string;
    since: number;
    check_at: number;
  }[];
  for (const f of follows) {
    if (firstMineAfter(db, f.source_id, f.thread_key, f.since)) {
      db.prepare("UPDATE follows SET status = 'done' WHERE id = ?").run(f.id);
      changed++;
      continue;
    }
    if (f.check_at > now()) continue;
    // Still no answer from the user: bring it back, this time with a reply draft on offer.
    let orig: InsightView | null = null;
    try {
      orig = getInsight(db, f.insight_id);
    } catch {
      /* card removed */
    }
    const who = (db.prepare('SELECT counterpart FROM insights WHERE id = ?').get(f.insight_id) as { counterpart: string | null } | undefined)?.counterpart;
    const id = newId();
    const t = now();
    const action: ProposedAction = {
      kind: 'draft_reply',
      label: m('ins.draftReply'),
      instruction: `Draft a short reply in the conversation about: ${orig?.summary ?? f.title}. Write it in the same language as the messages. Do not send it, only prepare it.`,
    };
    db.prepare(
      `INSERT INTO insights (id, signal_kind, counterpart, title, summary, evidence, score, delivery, action, status, dedupe_key, created_at, updated_at)
       VALUES (?, 'still_waiting', ?, ?, ?, ?, 0.8, 'push', ?, 'pending', ?, ?, ?)`,
    ).run(
      id,
      who ?? null,
      m('ins.stillWaitingTitle', { who: who ?? f.title }),
      m('ins.stillWaitingSummary', { title: f.title }),
      JSON.stringify(orig?.evidence ?? []),
      JSON.stringify(action),
      `follow:${f.id}`,
      t,
      t,
    );
    db.prepare("UPDATE follows SET status = 'fired' WHERE id = ?").run(f.id);
    bus.emitEvent({ type: 'insight.created', insight: getInsight(db, id) });
    activity('noticed', { title: f.title }, 'ok');
    changed++;
  }
  if (changed) log('info', `${changed} takip güncellendi`);
  return changed;
}
