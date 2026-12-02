import { generateText, Output } from 'ai';
import { z } from 'zod';
import type { InsightView, ReminderView } from '@nabu/shared';
import { audit, newId, now, type Db } from './db.js';
import { activity, bus, log } from './events.js';
import { getInsight } from './notice.js';
import { DATE_HINT, TODAY_HINT, formatDate, m } from './i18n.js';

// Reminders the user asks for in chat ("remind me tomorrow to cancel NetShort").
// At the due time a reminder becomes a pushed card on "What I noticed" plus a desktop notification.

interface ReminderRow {
  id: string;
  text: string;
  due_at: number;
  status: ReminderView['status'];
  conversation_id: string | null;
  created_at: number;
}

const toView = (r: ReminderRow): ReminderView => ({
  id: r.id,
  text: r.text,
  dueAt: r.due_at,
  status: r.status,
  conversationId: r.conversation_id,
  createdAt: r.created_at,
});

function getReminder(db: Db, id: string): ReminderView {
  return toView(db.prepare('SELECT * FROM reminders WHERE id = ?').get(id) as unknown as ReminderRow);
}

export function createReminder(db: Db, text: string, dueAt: number, conversationId: string | null): ReminderView {
  const id = newId();
  db.prepare('INSERT INTO reminders (id, text, due_at, conversation_id, created_at) VALUES (?, ?, ?, ?, ?)').run(id, text, dueAt, conversationId, now());
  audit(db, 'user', 'reminder.create', { id, dueAt });
  activity('reminderSet', { text, at: dueAt }, 'ok');
  const view = getReminder(db, id);
  bus.emitEvent({ type: 'reminder.updated', reminder: view });
  return view;
}

export function listReminders(db: Db): ReminderView[] {
  return (db.prepare("SELECT * FROM reminders WHERE status = 'pending' ORDER BY due_at LIMIT 100").all() as unknown as ReminderRow[]).map(toView);
}

export function cancelReminder(db: Db, id: string): void {
  db.prepare("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(id);
  audit(db, 'user', 'reminder.cancel', { id });
  bus.emitEvent({ type: 'reminder.updated', reminder: getReminder(db, id) });
}

/** Turn due reminders into pushed cards. Reminders always notify: the user asked for them. */
export function fireDueReminders(db: Db): number {
  const due = db.prepare("SELECT * FROM reminders WHERE status = 'pending' AND due_at <= ?").all(now()) as unknown as ReminderRow[];
  for (const r of due) {
    const insightId = newId();
    const t = now();
    db.prepare(
      `INSERT INTO insights (id, signal_kind, counterpart, title, summary, evidence, score, delivery, action, status, dedupe_key, created_at, updated_at)
       VALUES (?, 'reminder', NULL, ?, ?, '[]', 1, 'push', NULL, 'pending', ?, ?, ?)`,
    ).run(insightId, r.text, m('reminder.summary', { when: formatWhen(r.created_at) }), `reminder:${r.id}`, t, t);
    db.prepare("UPDATE reminders SET status = 'fired', fired_at = ?, insight_id = ? WHERE id = ?").run(t, insightId, r.id);
    bus.emitEvent({ type: 'insight.created', insight: getInsight(db, insightId) as InsightView });
    bus.emitEvent({ type: 'reminder.updated', reminder: getReminder(db, r.id) });
    activity('reminderFired', { text: r.text }, 'ok');
  }
  if (due.length) log('info', `${due.length} reminder(s) fired`);
  return due.length;
}

export function formatWhen(ts: number): string {
  return formatDate(ts, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

// ---------------------------------------------------------------------------------------------
// Detecting a reminder request in chat. A cheap multilingual word check gates the model call, so
// ordinary messages cost nothing extra.

const REMIND_HINT =
  /(hatırlat|anımsat|remind|reminder|recuérd|recorda|lembr|rappel|erinner|ricord|promemoria|herinner|przypomn|напомн|нагада|ذكّر|ذكرني|تذكير|याद दिला|रिमाइंडर|ingatkan|pengingat|リマインド|思い出させ|知らせて|알려\s?줘|리마인드|알림|提醒)/i;

const DAY_AFTER =
  /(öbür gün|yarından sonra|day after tomorrow|pasado mañana|depois de amanhã|après-demain|übermorgen|dopodomani|overmorgen|pojutrze|послезавтра|післязавтра|بعد غد|परसों|lusa|明後日|모레|后天)/i;
const TOMORROW = /(yarın|tomorrow|mañana|amanhã|demain|morgen|domani|jutro|завтра|غدا|غدًا|besok|明日|내일|明天)/i;

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

// The model only says WHICH day was meant; the date is computed in code (small models get
// weekday arithmetic wrong: "Friday" came back as Thursday or Saturday).
const reminderSchema = z.object({
  isReminder: z.boolean().describe('true only if the user asks to be reminded of something at a later time'),
  text: z.string().nullable().describe('Only the thing to do, as a short imperative note, without time words or "remind me", e.g. "Cancel the NetShort subscription"'),
  day: z
    .enum(['none', 'today', 'tomorrow', 'day_after_tomorrow', ...DAYS, 'in_days', 'date'])
    .describe('Which day the user named: a weekday name, today/tomorrow, "in_days" for "in N days", "date" for a calendar date, or "none"'),
  inDays: z.number().nullable().describe('N when day is "in_days"'),
  date: z.string().nullable().describe('YYYY-MM-DD only when day is "date"'),
  time: z.string().nullable().describe('HH:mm in 24h local time; null if no time is given'),
});

export type ReminderRequest = { kind: 'created'; reminder: ReminderView } | { kind: 'needs_time'; text: string };

function resolveDay(r: z.infer<typeof reminderSchema>, today: Date): Date | null {
  const at = (offset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
  switch (r.day) {
    case 'today':
      return at(0);
    case 'tomorrow':
      return at(1);
    case 'day_after_tomorrow':
      return at(2);
    case 'in_days':
      return r.inDays && r.inDays > 0 && r.inDays < 400 ? at(Math.round(r.inDays)) : null;
    case 'date': {
      const dm = /(\d{4})-(\d{2})-(\d{2})/.exec(r.date ?? '');
      return dm ? new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3])) : null;
    }
    case 'none':
      return null;
    default: {
      // Named weekday: the next one, never today (on Friday, "Friday" means next week's).
      const target = DAYS.indexOf(r.day);
      const diff = (target - today.getDay() + 7) % 7 || 7;
      return at(diff);
    }
  }
}

export async function detectReminder(
  db: Db,
  conversationId: string,
  userText: string,
  model: Parameters<typeof generateText>[0]['model'],
  providerOptions: Record<string, Record<string, unknown>>,
  force = false,
): Promise<ReminderRequest | null> {
  if (!force && !REMIND_HINT.test(userText)) return null;
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const nowText = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (${d.toLocaleDateString('en-GB', { weekday: 'long' })})`;
  try {
    const ollama = providerOptions.ollama as Record<string, unknown> | undefined;
    const { output } = await generateText({
      model,
      system: `Decide whether the user's message asks to be reminded of something later, and extract it. The message can be in any language.
Local date and time now: ${nowText}.
For "day", name the day the user said; do not compute dates. "yarın"/"mañana" = tomorrow, "cuma"/"viernes"/"Freitag" = friday, "pazartesi" = monday, "3 gün sonra" = in_days 3. Use "date" only for an explicit calendar date. If the message names no day or time at all, day is "none" and time is null.
Write "text" in the same language as the user's message, as a short note of only what to do: drop time words and "remind me" ("Yarın bana NetShort'u iptal etmemi hatırlat" -> "NetShort aboneliğini iptal et"). Asking for an e-mail or a draft is NOT a reminder.`,
      prompt: userText.slice(0, 600),
      output: Output.object({ schema: reminderSchema }),
      providerOptions: ollama ? { ...providerOptions, ollama: { ...ollama, think: false } } : providerOptions,
      maxRetries: 1,
    } as Parameters<typeof generateText>[0]);
    const r = output as z.infer<typeof reminderSchema>;
    log('info', `Reminder detection: ${r.isReminder} ${r.day} ${r.inDays ?? ''}${r.date ?? ''} ${r.time ?? '-'}`);
    if (!r.isReminder) return null;
    const text = (r.text ?? '').trim().replace(/[.。]+$/, '') || userText.slice(0, 120);
    // Only a time ("at 14:00") means today; small models also invent "tomorrow" when nothing is said.
    const tm0 = /(\d{1,2}):(\d{2})/.exec(r.time ?? '');
    const saysWhen = DATE_HINT.test(userText) || TODAY_HINT.test(userText) || /\d{1,2}[:.]\d{2}/.test(userText);
    // "Tomorrow" / "the day after" are unambiguous words; trust them over the model's pick.
    const said = DAY_AFTER.test(userText) ? 'day_after_tomorrow' : TOMORROW.test(userText) ? 'tomorrow' : null;
    const picked = said ? { ...r, day: said as typeof r.day } : r;
    const day = saysWhen ? (resolveDay(picked, d) ?? (tm0 ? resolveDay({ ...r, day: 'today' }, d) : null)) : null;
    if (!day) return { kind: 'needs_time', text };
    // A day without an hour means the start of the working day.
    day.setHours(tm0 ? Number(tm0[1]) : 9, tm0 ? Number(tm0[2]) : 0, 0, 0);
    let due = day.getTime();
    if (Number.isNaN(due)) return { kind: 'needs_time', text };
    if (due <= Date.now()) due = Date.now() + 60 * 60_000; // already past today: in an hour
    return { kind: 'created', reminder: createReminder(db, text, due, conversationId) };
  } catch (err) {
    log('warn', `Reminder detection failed: ${err instanceof Error ? err.message.slice(0, 160) : err}`);
    return null;
  }
}
