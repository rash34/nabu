import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import type { EmailSourceConfig, SourceView } from '@nabu/shared';
import { audit, newId, now, type Db } from '../db.js';
import { getSecret, setSecret } from '../secrets.js';
import { activity, bus, log } from '../events.js';
import { m } from '../i18n.js';
import nodemailer from 'nodemailer';

const MAX_CONTENT_CHARS = 8000;
const MAX_PER_SYNC = 200;

interface SourceRow {
  id: string;
  kind: string;
  display_name: string;
  config: string;
  status: SourceView['status'];
  last_error: string | null;
  cursor: string | null;
  last_sync_at: number | null;
}

export function toSourceView(row: SourceRow): SourceView {
  return {
    id: row.id,
    kind: row.kind,
    displayName: row.display_name,
    status: row.status,
    lastError: row.last_error,
    lastSyncAt: row.last_sync_at,
    config: JSON.parse(row.config),
  } as SourceView;
}

export function listSources(db: Db): SourceView[] {
  return (db.prepare('SELECT * FROM sources ORDER BY created_at').all() as unknown as SourceRow[]).map(toSourceView);
}

export function getSource(db: Db, id: string): SourceView {
  const row = db.prepare('SELECT * FROM sources WHERE id = ?').get(id) as unknown as SourceRow | undefined;
  if (!row) throw new Error(`Kaynak bulunamadı: ${id}`);
  return toSourceView(row);
}

function client(config: EmailSourceConfig, password: string): ImapFlow {
  return new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: password },
    logger: false,
  });
}

/** Turn imapflow's terse errors ("Command failed") into guidance a non-technical user can act on. */
export function explainImapError(err: unknown, host: string): string {
  const e = err as { authenticationFailed?: boolean; responseText?: string; serverResponseCode?: string; code?: string; message?: string };
  const server = [e.serverResponseCode, e.responseText].filter(Boolean).join(' ');
  const raw = `${e.message ?? ''} ${server}`;
  const isGmail = /gmail|google/i.test(host);
  const isMicrosoft = /outlook|office365|hotmail|live/i.test(host);
  if (e.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|Application-specific password|LOGIN failed|authentication failed/i.test(raw)) {
    if (isGmail) return m('email.gmailAuth');
    if (isMicrosoft) return m('email.outlookAuth');
    return `${m('email.authFailed')}${server ? ` (${server})` : ''}`;
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(raw) || e.code === 'ENOTFOUND') return m('email.hostNotFound', { host });
  if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET|timeout/i.test(raw)) return m('email.connectFailed', { host });
  if (/NONEXISTENT|Mailbox doesn't exist|Unknown Mailbox/i.test(raw)) return m('email.noInbox');
  return m('email.generic', { detail: server || e.message || String(err) });
}

export async function addEmailSource(
  db: Db,
  displayName: string,
  config: EmailSourceConfig,
  password: string,
): Promise<SourceView> {
  // App passwords are shown with spaces ("abcd efgh ijkl mnop"); IMAP needs them without.
  if (/gmail|google/i.test(config.host)) password = password.replace(/\s+/g, '');
  // Verify credentials before saving anything.
  const c = client(config, password);
  try {
    await c.connect();
    await c.mailboxOpen(config.mailbox, { readOnly: true });
    await c.logout();
  } catch (err) {
    await c.logout().catch(() => undefined);
    const e = err as { responseText?: string; serverResponseCode?: string; message?: string };
    log('warn', `IMAP bağlantı hatası (${config.host}): ${e.message ?? err} ${e.serverResponseCode ?? ''} ${e.responseText ?? ''}`.trim());
    throw new Error(explainImapError(err, config.host));
  }

  const id = newId();
  setSecret(`source:${id}`, password);
  db.prepare(
    'INSERT INTO sources (id, kind, display_name, config, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, 'email_imap', displayName, JSON.stringify(config), 'active', now());
  audit(db, 'user', 'source.add', { id, kind: 'email_imap', host: config.host, user: config.user });
  const view = getSource(db, id);
  bus.emitEvent({ type: 'source.updated', source: view });
  return view;
}

export function removeSource(db: Db, id: string): void {
  db.prepare('DELETE FROM sources WHERE id = ?').run(id);
  setSecret(`source:${id}`, null);
  audit(db, 'user', 'source.remove', { id });
}

/** Read new messages (read-only) and store them as observations. Returns count of new observations. */
export async function syncEmailSource(db: Db, id: string): Promise<number> {
  const source = getSource(db, id);
  const password = getSecret(`source:${id}`);
  if (!password) throw new Error(m('email.noPassword'));
  if (source.kind !== 'email_imap') return 0;
  const cfg = source.config;
  const row = db.prepare('SELECT cursor FROM sources WHERE id = ?').get(id) as { cursor: string | null };
  const cursor = row.cursor ? (JSON.parse(row.cursor) as { uidValidity: string; lastUid: number }) : null;

  activity('syncEmail', { source: source.displayName }, 'busy');
  const c = client(cfg, password);
  let added = 0;
  try {
    await c.connect();
    const box = await c.mailboxOpen(cfg.mailbox, { readOnly: true });
    const uidValidity = String(box.uidValidity);
    let range: string | { since: Date };
    if (cursor && cursor.uidValidity === uidValidity) {
      range = `${cursor.lastUid + 1}:*`;
    } else {
      range = { since: new Date(Date.now() - cfg.initialDays * 86_400_000) };
    }

    const uids = (await c.search(typeof range === 'string' ? { uid: range } : range, { uid: true })) || [];
    const fresh = uids.filter((u) => !cursor || cursor.uidValidity !== uidValidity || u > cursor.lastUid).slice(-MAX_PER_SYNC);
    let lastUid = cursor && cursor.uidValidity === uidValidity ? cursor.lastUid : 0;

    const insert = db.prepare(
      `INSERT OR IGNORE INTO observations (id, source_id, external_id, occurred_at, author, subject, thread_key, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const uid of fresh) {
      const msg = await c.fetchOne(String(uid), { source: true, uid: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const parsed = await simpleParser(msg.source);
      const from = parsed.from?.text ?? null;
      const subject = parsed.subject ?? m('email.noSubject');
      // Bulk-mail headers are language-independent signals; keep them for the pre-filter.
      const bulk = parsed.headers.has('list-unsubscribe') || /bulk|list/i.test(String(parsed.headers.get('precedence') ?? ''));
      const text = (parsed.text ?? '').replace(/\n{3,}/g, '\n\n').slice(0, MAX_CONTENT_CHARS);
      const externalId = parsed.messageId ?? `uid:${uidValidity}:${uid}`;
      const threadKey = (parsed.references && [parsed.references].flat()[0]) || parsed.inReplyTo || parsed.messageId || null;
      const result = insert.run(
        newId(),
        id,
        externalId,
        (parsed.date ?? new Date()).getTime(),
        from,
        subject,
        threadKey,
        `From: ${from ?? '?'}\nTo: ${parsed.to ? [parsed.to].flat().map((a) => a.text).join(', ') : '?'}\nSubject: ${subject}${bulk ? '\nList-Unsubscribe: yes' : ''}\n\n${text}`,
        now(),
      );
      if (result.changes > 0) added++;
      lastUid = Math.max(lastUid, uid);
    }
    db.prepare('UPDATE sources SET cursor = ?, last_sync_at = ?, status = ?, last_error = NULL WHERE id = ?').run(
      JSON.stringify({ uidValidity, lastUid }),
      now(),
      'active',
      id,
    );
  } catch (err) {
    const message = explainImapError(err, cfg.host);
    db.prepare('UPDATE sources SET status = ?, last_error = ? WHERE id = ?').run('error', message, id);
    log('error', `E-posta senkronu başarısız (${source.displayName}): ${message}`);
    activity('error', { message }, 'error');
    throw err;
  } finally {
    await c.logout().catch(() => undefined);
    bus.emitEvent({ type: 'source.updated', source: getSource(db, id) });
  }
  if (added) log('info', `${source.displayName}: ${added} yeni e-posta`);
  activity('syncDone', { source: source.displayName, n: added }, 'ok');
  return added;
}

export async function syncAllSources(db: Db): Promise<number> {
  let total = 0;
  for (const s of listSources(db)) {
    if (s.status === 'paused' || s.kind !== 'email_imap') continue;
    try {
      total += await syncEmailSource(db, s.id);
    } catch {
      /* logged */
    }
  }
  return total;
}

/**
 * The SMTP server that belongs to an IMAP account (same login and app password).
 * Gmail, Outlook/Office 365, Yandex and iCloud are known; others use smtp.<domain>:465.
 */
function smtpFor(cfg: EmailSourceConfig): { host: string; port: number; secure: boolean } {
  const h = cfg.host.toLowerCase();
  if (/gmail|google/.test(h)) return { host: 'smtp.gmail.com', port: 465, secure: true };
  if (/outlook|office365|hotmail|live/.test(h)) return { host: 'smtp.office365.com', port: 587, secure: false };
  if (/yandex/.test(h)) return { host: 'smtp.yandex.com', port: 465, secure: true };
  if (/icloud|me\.com/.test(h)) return { host: 'smtp.mail.me.com', port: 587, secure: false };
  return { host: h.replace(/^imap\./, 'smtp.'), port: 465, secure: true };
}

/** Send a reply from the user's own account. Only called for approved replies. */
export async function sendEmailReply(
  db: Db,
  sourceId: string,
  mail: { to: string; subject: string; body: string; inReplyTo: string | null },
): Promise<void> {
  const source = getSource(db, sourceId);
  if (source.kind !== 'email_imap') throw new Error('Not an e-mail source');
  let password = getSecret(`source:${sourceId}`);
  if (!password) throw new Error(m('email.noPassword'));
  if (/gmail|google/i.test(source.config.host)) password = password.replace(/\s+/g, '');
  const smtp = smtpFor(source.config);
  const transport = nodemailer.createTransport({ ...smtp, auth: { user: source.config.user, pass: password } });
  await transport.sendMail({
    from: source.config.user,
    to: mail.to,
    subject: mail.subject,
    text: mail.body,
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo, references: mail.inReplyTo } : {}),
  });
}
