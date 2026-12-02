import type { InsightView, TaskView } from '@nabu/shared';
import { audit, now, type Db } from './db.js';
import { activity, log } from './events.js';
import { atLeast, levelForObservation } from './autonomy.js';
import { getInsight, recordFeedback } from './notice.js';
import { createTask } from './executor.js';
import { bus } from './events.js';
import { m } from './i18n.js';
import { acceptWithoutTask } from './outcomes.js';
import { chatAttachmentFor, getProject, projectAction } from './projects.js';

/** A card's request as work in a project. */
export function projectActionFor(db: Db, insight: InsightView, projectId: string) {
  return projectAction(getProject(db, projectId), {
    request: insight.action?.label ?? insight.title,
    why: `${insight.title}. ${insight.summary}`,
    chat: chatAttachmentFor(db, insight.evidence[0]?.observationId),
  });
}

export type Reaction = 'accept' | 'reject' | 'mute';

/**
 * One place for "the user decided about an insight", whether the decision came from a card button
 * or from a conversation. Accepting an insight with an action starts the matching task.
 */
export function respondToInsight(db: Db, id: string, reaction: Reaction, projectId?: string): { insight: InsightView; task: TaskView | null } {
  let insight = getInsight(db, id);
  // "Do it in this project": the card's request becomes project work (change, commit, push for approval, reply).
  if (reaction === 'accept' && projectId) {
    const action = projectActionFor(db, insight, projectId);
    db.prepare('UPDATE insights SET action = ? WHERE id = ?').run(JSON.stringify(action), id);
    insight = getInsight(db, id);
  }
  if (insight.status !== 'pending') throw new Error(m('ins.answered'));
  recordFeedback(db, insight, reaction);
  let task: TaskView | null = null;
  if (reaction === 'accept' && (insight.action?.kind === 'remind' || insight.action?.kind === 'follow')) {
    acceptWithoutTask(db, insight, insight.action);
  } else if (reaction === 'accept' && insight.action) {
    task = createTask(db, insight.action.label, insight.action.instruction, insight, insight.action.attachments ?? [], insight.action.ruleId ?? null);
  }
  const updated = getInsight(db, id);
  bus.emitEvent({ type: 'insight.updated', insight: updated });
  return { insight: updated, task };
}

const MAX_AUTOSTART_PER_HOUR = 6;

/**
 * At "assistant" level and above, a card that offers a reply or project work starts by itself: the
 * work gets prepared and waits for the user (or, when autonomous, is sent after a short wait).
 * Not counted as the user's yes for learning. A few per hour at most, so a busy group cannot flood.
 */
export function maybeAutoStart(db: Db, insightId: string): TaskView | null {
  const insight = getInsight(db, insightId);
  const kind = insight.action?.kind;
  if (insight.status !== 'pending' || (kind !== 'draft_reply' && kind !== 'project')) return null;
  if (!atLeast(levelForObservation(db, insight.evidence[0]?.observationId), 'assistant')) return null;
  const recent = (db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'insight.autostart' AND at >= ?").get(now() - 3_600_000) as { n: number }).n;
  if (recent >= MAX_AUTOSTART_PER_HOUR) {
    log('warn', `Bu saat ${MAX_AUTOSTART_PER_HOUR} iş kendiliğinden başladı; "${insight.title.slice(0, 50)}" onayını bekliyor`);
    return null;
  }
  db.prepare("UPDATE insights SET status = 'accepted', updated_at = ? WHERE id = ?").run(now(), insightId);
  audit(db, 'agent', 'insight.autostart', { id: insightId, kind });
  activity('autoStarted', { title: insight.title.slice(0, 80) }, 'ok');
  const task = createTask(db, insight.action!.label, insight.action!.instruction, getInsight(db, insightId), insight.action!.attachments ?? [], insight.action!.ruleId ?? null);
  bus.emitEvent({ type: 'insight.updated', insight: getInsight(db, insightId) });
  return task;
}
