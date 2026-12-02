import { rmSync } from 'node:fs';
import { join } from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  extractMessageContent,
  fetchLatestBaileysVersion,
  isJidBroadcast,
  isJidGroup,
  isJidStatusBroadcast,
  jidNormalizedUser,
  useMultiFileAuthState,
  type Chat,
  type Contact,
  type WAMessage,
  type WASocket,
} from 'baileys';
import QRCode from 'qrcode';
import type { SourceView, WhatsAppSourceConfig } from '@nabu/shared';
import { audit, newId, now, type Db } from '../db.js';
import { activity, bus, log } from '../events.js';
import { m } from '../i18n.js';
import { getSource } from './email.js';

// WhatsApp through an unofficial client (Baileys), paired like WhatsApp Web as a linked device.
// It reads messages, and sends only one thing: a reply the user approved (or allowed in auto mode)
// into the conversation it answers (sendWhatsApp). It never sends read receipts or presence. The phone
// stays the primary device; we do not mark ourselves online, so the user's phone keeps notifying.

const HISTORY_DAYS = 14;
const HISTORY_MAX = 300;
const MAX_TEXT = 4000;

const sockets = new Map<string, WASocket>();
const stopping = new Set<string>();

// WhatsApp rejects clients that announce an outdated web version ("Connection Failure" at
// registration), so ask for the current one once per run; fall back to the built-in default.
let version: Promise<[number, number, number] | undefined> | null = null;
const currentVersion = () =>
  (version ??= fetchLatestBaileysVersion()
    .then((v) => v.version as [number, number, number])
    .catch(() => undefined));

const authDir = (id: string) => join(process.env.NABU_DATA_DIR!, 'whatsapp', id);

// Baileys logs a lot; keep only its errors in our own log. (Shape of Baileys' ILogger.)
type QuietLogger = {
  level: string;
  child: (obj: Record<string, unknown>) => QuietLogger;
  trace: (obj: unknown, msg?: string) => void;
  debug: (obj: unknown, msg?: string) => void;
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
};
const quiet: QuietLogger = {
  level: 'warn',
  child: () => quiet,
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: (obj, msg) => log('warn', `WhatsApp: ${msg ?? (obj instanceof Error ? obj.message : JSON.stringify(obj)).slice(0, 200)}`),
};

function setStatus(db: Db, id: string, status: SourceView['status'], error: string | null, patch?: Partial<WhatsAppSourceConfig>): void {
  const row = db.prepare('SELECT config FROM sources WHERE id = ?').get(id) as { config: string } | undefined;
  if (!row) return;
  const config = { ...(JSON.parse(row.config) as WhatsAppSourceConfig), ...patch };
  db.prepare('UPDATE sources SET status = ?, last_error = ?, config = ? WHERE id = ?').run(status, error, JSON.stringify(config), id);
  bus.emitEvent({ type: 'source.updated', source: getSource(db, id) });
}

export async function addWhatsAppSource(db: Db, displayName: string, includeGroups: boolean): Promise<SourceView> {
  const id = newId();
  const config: WhatsAppSourceConfig = { phone: null, includeGroups };
  db.prepare("INSERT INTO sources (id, kind, display_name, config, status, created_at) VALUES (?, 'whatsapp', ?, ?, 'pairing', ?)").run(
    id,
    displayName,
    JSON.stringify(config),
    now(),
  );
  audit(db, 'user', 'source.add', { id, kind: 'whatsapp' });
  void connect(db, id);
  const view = getSource(db, id);
  bus.emitEvent({ type: 'source.updated', source: view });
  return view;
}

/** Reconnect linked WhatsApp sources when agentd starts. */
export function startWhatsAppSources(db: Db): void {
  const rows = db.prepare("SELECT id FROM sources WHERE kind = 'whatsapp' AND status IN ('active','pairing')").all() as { id: string }[];
  for (const r of rows) void connect(db, r.id);
}

/** Unlink the device from WhatsApp and delete the local session. */
export async function removeWhatsAppSource(id: string): Promise<void> {
  stopping.add(id);
  const sock = sockets.get(id);
  sockets.delete(id);
  if (sock) await sock.logout().catch(() => sock.end(undefined));
  rmSync(authDir(id), { recursive: true, force: true });
}

export function stopWhatsApp(): void {
  for (const [id, sock] of sockets) {
    stopping.add(id);
    sock.end(undefined);
  }
  sockets.clear();
}

async function connect(db: Db, id: string): Promise<void> {
  stopping.delete(id);
  const { state, saveCreds } = await useMultiFileAuthState(authDir(id));
  const sock = makeWASocket({
    version: await currentVersion(),
    auth: state,
    logger: quiet,
    browser: Browsers.windows('Nabu'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
  });
  sockets.set(id, sock);
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (u) => {
    if (u.qr) {
      void QRCode.toDataURL(u.qr, { margin: 1, width: 300 }).then((qr) => bus.emitEvent({ type: 'whatsapp.qr', sourceId: id, qr }));
    }
    if (u.connection === 'open') {
      const phone = sock.user?.id?.split(':')[0]?.split('@')[0] ?? null;
      setStatus(db, id, 'active', null, { phone });
      log('info', 'WhatsApp connected');
      activity('waConnected', {}, 'ok');
    }
    if (u.connection === 'close') {
      if (sockets.get(id) === sock) sockets.delete(id);
      if (stopping.has(id)) return;
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        rmSync(authDir(id), { recursive: true, force: true });
        setStatus(db, id, 'error', m('wa.loggedOut'));
        return;
      }
      // After pairing WhatsApp asks for a restart (515); other drops are retried too.
      const exists = db.prepare('SELECT 1 FROM sources WHERE id = ?').get(id);
      if (exists) setTimeout(() => void connect(db, id), code === DisconnectReason.restartRequired ? 500 : 5_000);
    }
  });

  // Names arrive separately from messages: contacts, chat titles, group subjects, LID<->phone links.
  sock.ev.on('contacts.upsert', (cs) => learnContacts(db, id, cs));
  sock.ev.on('contacts.update', (cs) => learnContacts(db, id, cs));
  sock.ev.on('chats.upsert', (chats) => learnChats(db, id, chats));
  sock.ev.on('chats.update', (chats) => learnChats(db, id, chats));
  sock.ev.on('groups.upsert', (gs) => gs.forEach((g) => learn(db, id, g.id, g.subject)));
  sock.ev.on('groups.update', (gs) => gs.forEach((g) => g.id && learn(db, id, g.id, g.subject)));
  sock.ev.on('lid-mapping.update', (mp) => link(db, id, mp.lid, mp.pn));
  sock.ev.on('connection.update', (u) => {
    if (u.connection !== 'open') return;
    // Group subjects are not pushed on connect; ask once.
    void sock
      .groupFetchAllParticipating()
      .then((groups) => Object.values(groups).forEach((g) => learn(db, id, g.id, g.subject)))
      .catch(() => undefined);
    // Saved contact names only come with the app-state snapshot, which WhatsApp sends at pairing.
    // Links made before names were collected re-read that snapshot once (contacts collection only).
    const row = db.prepare('SELECT config FROM sources WHERE id = ?').get(id) as { config: string } | undefined;
    if (row && !(JSON.parse(row.config) as { contactsSnapshot?: boolean }).contactsSnapshot) {
      // Forget the stored version so WhatsApp sends the full snapshot, not just later changes.
      rmSync(join(authDir(id), 'app-state-sync-version-critical_unblock_low.json'), { force: true });
      void sock
        .resyncAppState(['critical_unblock_low'], true)
        .then(() => setStatus(db, id, 'active', null, { contactsSnapshot: true } as Partial<WhatsAppSourceConfig>))
        .catch((err) => log('warn', `WhatsApp contact sync failed: ${err instanceof Error ? err.message : err}`));
    }
  });

  sock.ev.on('messages.upsert', ({ messages }) => store(db, id, messages));
  sock.ev.on('messaging-history.set', ({ messages, chats, contacts, lidPnMappings }) => {
    lidPnMappings?.forEach((mp) => link(db, id, mp.lid, mp.pn));
    learnContacts(db, id, contacts);
    learnChats(db, id, chats);
    const since = now() - HISTORY_DAYS * 86_400_000;
    const recent = messages.filter((x) => Number(x.messageTimestamp ?? 0) * 1000 >= since).slice(0, HISTORY_MAX);
    store(db, id, recent);
  });
}

// ---------------------------------------------------------------------------------------------
// Name directory. WhatsApp hides many phone numbers behind anonymous "@lid" ids and older
// messages carry no sender name, so names are collected from every event that has one. When a
// name is learned, rows stored earlier under a number or placeholder are rewritten.

type ContactRow = { name: string | null; pn: string | null };
const user = (jid: string) => jid.split('@')[0].split(':')[0];
const norm = (jid: string | null | undefined) => (jid ? jidNormalizedUser(jid) : '');

function contact(db: Db, sourceId: string, jid: string): ContactRow | undefined {
  return db.prepare('SELECT name, pn FROM wa_contacts WHERE source_id = ? AND jid = ?').get(sourceId, jid) as ContactRow | undefined;
}

/** Shown while no name is known: phone numbers as +number, anonymous ids as "Contact …1234". */
function placeholder(jid: string): string {
  const u = user(jid);
  if (isJidGroup(jid)) return m('wa.group', { tail: u.slice(-4) });
  if (jid.endsWith('@lid')) return m('wa.contact', { tail: u.slice(-4) });
  return `+${u}`;
}

export function nameFor(db: Db, sourceId: string, raw: string): string {
  const jid = norm(raw);
  const row = contact(db, sourceId, jid);
  if (row?.name) return row.name;
  if (row?.pn) return contact(db, sourceId, row.pn)?.name ?? placeholder(row.pn);
  return placeholder(jid);
}

/** Replace a number/placeholder with the real name in everything stored so far. */
function backfill(db: Db, sourceId: string, jid: string, name: string): void {
  const u = user(jid);
  const olds = [...new Set([`group ${u}`, placeholder(jid), `+${u}`, u])].filter((o) => o && o !== name);
  for (const old of olds) {
    db.prepare(
      `UPDATE observations SET subject = REPLACE(subject, ?1, ?2), author = REPLACE(author, ?1, ?2), content = REPLACE(content, ?1, ?2)
       WHERE source_id = ?3 AND instr(content, ?1) > 0`,
    ).run(old, name, sourceId);
    db.prepare(
      `UPDATE facts SET payload = REPLACE(payload, ?1, ?2)
       WHERE instr(payload, ?1) > 0 AND observation_id IN (SELECT id FROM observations WHERE source_id = ?3)`,
    ).run(old, name, sourceId);
    if (u.length >= 8 || old !== u) {
      db.prepare(
        `UPDATE insights SET title = REPLACE(title, ?1, ?2), summary = REPLACE(summary, ?1, ?2), counterpart = REPLACE(counterpart, ?1, ?2)
         WHERE instr(title || summary || ifnull(counterpart, ''), ?1) > 0`,
      ).run(old, name);
    }
  }
}

function learn(db: Db, sourceId: string, raw: string | null | undefined, name: string | null | undefined): void {
  const jid = norm(raw);
  const clean = name?.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!jid || !clean || isJidStatusBroadcast(jid)) return;
  const row = contact(db, sourceId, jid);
  if (row?.name === clean) return;
  db.prepare(
    `INSERT INTO wa_contacts (source_id, jid, name) VALUES (?, ?, ?)
     ON CONFLICT(source_id, jid) DO UPDATE SET name = excluded.name`,
  ).run(sourceId, jid, clean);
  backfill(db, sourceId, jid, clean);
  // Anonymous ids that point at this phone number get the name too.
  if (!jid.endsWith('@lid')) {
    const lids = db.prepare('SELECT jid FROM wa_contacts WHERE source_id = ? AND pn = ? AND name IS NULL').all(sourceId, jid) as { jid: string }[];
    lids.forEach((l) => backfill(db, sourceId, l.jid, clean));
  }
}

function link(db: Db, sourceId: string, lidRaw: string | null | undefined, pnRaw: string | null | undefined): void {
  const lid = norm(lidRaw);
  const pn = norm(pnRaw);
  if (!lid || !pn || lid === pn) return;
  db.prepare(
    `INSERT INTO wa_contacts (source_id, jid, pn) VALUES (?, ?, ?)
     ON CONFLICT(source_id, jid) DO UPDATE SET pn = excluded.pn`,
  ).run(sourceId, lid, pn);
  if (!contact(db, sourceId, lid)?.name) backfill(db, sourceId, lid, nameFor(db, sourceId, pn));
}

function learnContacts(db: Db, sourceId: string, cs: Partial<Contact>[] | undefined): void {
  for (const c of cs ?? []) {
    if (c.lid && c.phoneNumber) link(db, sourceId, c.lid, c.phoneNumber);
    const name = c.name || c.notify || c.verifiedName;
    if (!name) continue;
    for (const j of [c.id, c.phoneNumber, c.lid]) if (j) learn(db, sourceId, j, name);
  }
}

function learnChats(db: Db, sourceId: string, chats: Partial<Chat>[] | undefined): void {
  for (const c of chats ?? []) {
    const ext = c as { pnJid?: string | null; lidJid?: string | null };
    if (c.id?.endsWith('@lid') && ext.pnJid) link(db, sourceId, c.id, ext.pnJid);
    const name = c.name || c.displayName;
    if (c.id && name) learn(db, sourceId, c.id, name);
  }
}

function textOf(msg: WAMessage): string | null {
  const c = extractMessageContent(msg.message);
  if (!c) return null;
  const t =
    c.conversation ??
    c.extendedTextMessage?.text ??
    c.imageMessage?.caption ??
    c.videoMessage?.caption ??
    c.documentMessage?.caption ??
    (c.documentMessage?.fileName ? `[${c.documentMessage.fileName}]` : null);
  return t?.trim() ? t.trim().slice(0, MAX_TEXT) : null;
}

type ContextInfo = { participant?: string | null; quotedMessage?: WAMessage['message']; mentionedJid?: string[] | null };

/** Reply/mention details: who a message answers and whom it tags. */
function contextOf(msg: WAMessage): ContextInfo | null {
  const c = extractMessageContent(msg.message) as Record<string, { contextInfo?: ContextInfo } | undefined> | undefined;
  if (!c) return null;
  for (const v of Object.values(c)) if (v && typeof v === 'object' && v.contextInfo) return v.contextInfo;
  return null;
}

function store(db: Db, sourceId: string, messages: WAMessage[]): void {
  const row = db.prepare('SELECT config FROM sources WHERE id = ?').get(sourceId) as { config: string } | undefined;
  if (!row) return;
  const { includeGroups, phone } = JSON.parse(row.config) as WhatsAppSourceConfig;
  // The user's own ids (phone and anonymous LID), to see replies to and mentions of the user.
  const self = sockets.get(sourceId)?.user as { id?: string; lid?: string } | undefined;
  const me = new Set([norm(self?.id), norm(self?.lid), phone ? `${phone}@s.whatsapp.net` : ''].filter(Boolean));
  const isMe = (jid: string | null | undefined) => !!jid && (me.has(norm(jid)) || me.has(contact(db, sourceId, norm(jid))?.pn ?? ''));
  const insert = db.prepare(
    `INSERT OR IGNORE INTO observations (id, source_id, external_id, occurred_at, author, subject, thread_key, content, created_at, processed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (const msg of messages) {
    const jid = msg.key.remoteJid;
    // Channels (@newsletter) are broadcasts the user follows, not conversations: skip them.
    if (!jid || isJidStatusBroadcast(jid) || isJidBroadcast(jid) || jid.endsWith('@newsletter')) continue;
    const group = !!isJidGroup(jid);
    if (group && !includeGroups) continue;
    let text = textOf(msg);
    if (!text) continue;
    const fromMe = !!msg.key.fromMe;
    // Tags arrive as "@<number>"; show names instead, and the user as "@Me".
    const ctx = contextOf(msg);
    let toMe = false;
    for (const j of ctx?.mentionedJid ?? []) {
      const tag = `@${user(j)}`;
      if (!text.includes(tag)) continue;
      if (isMe(j)) toMe = true;
      text = text.split(tag).join(isMe(j) ? '@Me' : `@${nameFor(db, sourceId, j)}`);
    }
    // A reply carries the message it answers; keep a short quote of it.
    let quote = '';
    if (ctx?.quotedMessage) {
      const q = textOf({ key: {}, message: ctx.quotedMessage } as WAMessage);
      const qMe = isMe(ctx.participant);
      if (qMe) toMe = true;
      const who = qMe ? 'Me' : ctx.participant ? nameFor(db, sourceId, ctx.participant) : '?';
      if (q) quote = `> ${who}: ${q.replace(/\s+/g, ' ').slice(0, 200)}\n`;
    }
    if (fromMe) toMe = false;
    // In groups the sender is the participant, not the group.
    const key = msg.key as typeof msg.key & { remoteJidAlt?: string; participantAlt?: string };
    if (!group) link(db, sourceId, jid, key.remoteJidAlt);
    const senderJid = group ? (key.participant ?? '') : jid;
    if (group) link(db, sourceId, key.participant, key.participantAlt);
    if (!fromMe && msg.pushName && senderJid) learn(db, sourceId, senderJid, msg.pushName);
    const chat = nameFor(db, sourceId, jid);
    const sender = fromMe ? 'Me' : senderJid ? nameFor(db, sourceId, senderJid) : chat;
    const at = Number(msg.messageTimestamp ?? 0) * 1000 || now();
    // "To: Me" marks a group message that replies to or tags the user (it is addressed to them).
    const content = `From: ${sender}\nChat: WhatsApp ${chat}${group ? ' (group)' : ''}\n${toMe ? 'To: Me\n' : ''}Subject: WhatsApp · ${chat}\n\n${quote}${text}`;
    // The user's own messages are kept as context (chat search) but not analysed as incoming work.
    const result = insert.run(newId(), sourceId, `wa:${msg.key.id}`, at, sender, `WhatsApp · ${chat}`, jid, content, now(), fromMe ? now() : null);
    if (result.changes > 0) added++;
  }
  if (added) {
    db.prepare('UPDATE sources SET last_sync_at = ? WHERE id = ?').run(now(), sourceId);
    bus.emitEvent({ type: 'source.updated', source: getSource(db, sourceId) });
    log('info', `WhatsApp: ${added} new message(s)`);
    activity('waMessages', { n: added }, 'ok');
  }
}

/** Send a text into a conversation (a person or a group jid). Only called for approved replies. */
export async function sendWhatsApp(sourceId: string, jid: string, text: string): Promise<void> {
  const sock = sockets.get(sourceId);
  if (!sock?.user) throw new Error('WhatsApp bağlı değil; bağlantı gelince tekrar dene');
  await sock.sendMessage(jid, { text });
}
