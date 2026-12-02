import type { TaskView } from '@nabu/shared';
import { audit, now, type Db } from './db.js';
import { activity, bus, log } from './events.js';
import { getTask } from './executor.js';
import { sendWhatsApp } from './sources/whatsapp.js';
import { sendEmailReply } from './sources/email.js';
import { learnStyle } from './outcomes.js';
import { levelFor } from './autonomy.js';
import { createVerifyGoal } from './goals.js';

// Sending a reply Nabu prepared, into the conversation it answers.
// The user presses Send in Nabu, or — where the conversation's autonomy level is "autonomous" —
// Nabu sends it on its own after a short grace period the user can cancel, when every guard passes.
// After a send, a verification goal checks that the other side confirms it is solved.
// Only ever to the conversation the draft answers; never a new recipient.

/** Grace period before an automatic send, so the user can still stop it. */
export const AUTO_DELAY_MS = 2 * 60_000;
const MAX_AUTO_PER_HOUR = 10;
const MAX_LEN = 2000;

interface Watch {
  sourceId: string;
  threadKey: string;
}

function watchOf(db: Db, id: string): Watch | null {
  const r = db.prepare('SELECT watch FROM tasks WHERE id = ?').get(id) as { watch: string | null } | undefined;
  return r?.watch ? (JSON.parse(r.watch) as Watch) : null;
}

function emit(db: Db, id: string): TaskView {
  const v = getTask(db, id);
  bus.emitEvent({ type: 'task.updated', task: v });
  return v;
}

/** Why a draft must not go out on its own; null when it may. */
function autoBlocker(db: Db, task: TaskView, body: string): string | null {
  if (!body.trim()) return 'Taslak boş';
  if (/\[[^\]\n]{1,40}\]/.test(body)) return 'Taslakta doldurulması gereken boşluk var ([...])';
  if (body.length > MAX_LEN) return 'Taslak otomatik gönderim için fazla uzun';
  if (task.approvals.some((a) => a.status === 'waiting')) return 'Önce yayına alma (push) onayın bekleniyor';
  const n = (db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'reply.send' AND actor = 'agent' AND at >= ?").get(now() - 3_600_000) as { n: number }).n;
  if (n >= MAX_AUTO_PER_HOUR) return `Bu saat ${MAX_AUTO_PER_HOUR} otomatik gönderim sınırına ulaşıldı`;
  return null;
}

/** Send a task's (first) draft into its conversation. `text` is the user's edited version, if any. */
export async function sendDraft(db: Db, id: string, by: 'user' | 'agent', text?: string): Promise<TaskView> {
  const task = getTask(db, id);
  const draft = task.drafts[0];
  if (!draft) throw new Error('Bu işin gönderilecek taslağı yok');
  if (task.outcome === 'sent' || task.outcome === 'replied') throw new Error('Bu cevap zaten gönderildi');
  const w = watchOf(db, id);
  if (!w) throw new Error('Cevabın gideceği konuşma bilinmiyor; taslağı kopyalayıp kendin gönder');
  const body = (text ?? draft.body).trim();
  if (!body) throw new Error('Taslak boş');
  if (by === 'agent') {
    const block = autoBlocker(db, task, body);
    if (block) throw new Error(block);
  }
  if (draft.channel === 'whatsapp') {
    await sendWhatsApp(w.sourceId, w.threadKey, body);
  } else if (draft.channel === 'email') {
    const last = db
      .prepare(
        "SELECT external_id, subject, author FROM observations WHERE source_id = ? AND (thread_key = ? OR id = ?) AND COALESCE(author, '') != 'Me' ORDER BY occurred_at DESC LIMIT 1",
      )
      .get(w.sourceId, w.threadKey, w.threadKey) as { external_id: string | null; subject: string | null; author: string | null } | undefined;
    const to = draft.address ?? /<([^>]+@[^>]+)>/.exec(last?.author ?? '')?.[1] ?? null;
    if (!to) throw new Error('Alıcının e-posta adresi bulunamadı');
    const subject = draft.subject || last?.subject || '';
    await sendEmailReply(db, w.sourceId, {
      to,
      subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
      body,
      inReplyTo: last?.external_id && !last.external_id.startsWith('uid:') ? last.external_id : null,
    });
  } else {
    throw new Error('Bu taslağın kanalı bilinmiyor; kopyalayıp kendin gönder');
  }
  db.prepare("UPDATE tasks SET outcome = 'sent', outcome_at = ?, auto_send_at = NULL WHERE id = ?").run(now(), id);
  if (text && text.trim() !== draft.body.trim()) learnStyle(db, draft.channel, draft.body, text);
  audit(db, by, 'reply.send', { taskId: id, channel: draft.channel, edited: !!text && text.trim() !== draft.body.trim() });
  activity('replySent', { to: draft.to || '?', channel: draft.channel ?? '' }, 'ok');
  createVerifyGoal(db, id);
  log('info', `Cevap gönderildi (${draft.channel}, ${by === 'agent' ? 'otomatik' : 'onaylı'}): ${task.title.slice(0, 60)}`);
  return emit(db, id);
}

/** After a task finished with a draft: in auto mode, schedule the send after the grace period. */
export function scheduleAutoSend(db: Db, id: string): void {
  const task = getTask(db, id);
  const w = watchOf(db, id);
  if (!task.drafts.length || !w || levelFor(db, w.sourceId, w.threadKey) !== 'autonomous') return;
  db.prepare('UPDATE tasks SET auto_send_at = ? WHERE id = ?').run(now() + AUTO_DELAY_MS, id);
  emit(db, id);
}

export function cancelAutoSend(db: Db, id: string): TaskView {
  db.prepare('UPDATE tasks SET auto_send_at = NULL WHERE id = ?').run(id);
  audit(db, 'user', 'reply.autoCancel', { id });
  return emit(db, id);
}

let sending = false;
/** Tick: send the drafts whose grace period ended; a blocked one waits for the user instead. */
export async function runAutoSends(db: Db): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    const due = db.prepare('SELECT id FROM tasks WHERE auto_send_at IS NOT NULL AND auto_send_at <= ? AND outcome IS NULL').all(now()) as { id: string }[];
    for (const { id } of due) {
      // Settings may have changed during the grace period.
      const w = watchOf(db, id);
      if (!w || levelFor(db, w.sourceId, w.threadKey) !== 'autonomous') {
        db.prepare('UPDATE tasks SET auto_send_at = NULL WHERE id = ?').run(id);
        emit(db, id);
        continue;
      }
      try {
        await sendDraft(db, id, 'agent');
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        db.prepare('UPDATE tasks SET auto_send_at = NULL WHERE id = ?').run(id);
        db.prepare(
          "INSERT INTO task_steps (task_id, idx, kind, name, content, at) VALUES (?, (SELECT COALESCE(MAX(idx), -1) + 1 FROM task_steps WHERE task_id = ?), 'error', 'auto_send', ?, ?)",
        ).run(id, id, `Otomatik göndermedim: ${why}. Onayını bekliyor.`, now());
        log('warn', `Otomatik gönderim durdu: ${why}`);
        emit(db, id);
      }
    }
  } finally {
    sending = false;
  }
}
