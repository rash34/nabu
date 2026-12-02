import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Thin adapter over node:sqlite so the engine can be swapped later
// (node:sqlite is still release-candidate; see report §8).
export type Db = DatabaseSync;

export const newId = (): string => randomUUID();
export const now = (): number => Date.now();

const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'init',
    sql: `
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE sources (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  config        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',
  last_error    TEXT,
  cursor        TEXT,
  last_sync_at  INTEGER,
  created_at    INTEGER NOT NULL
);

CREATE TABLE observations (
  id            TEXT PRIMARY KEY,
  source_id     TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  external_id   TEXT NOT NULL,
  occurred_at   INTEGER NOT NULL,
  author        TEXT,
  subject       TEXT,
  thread_key    TEXT,
  content       TEXT NOT NULL,
  processed_at  INTEGER,
  process_error TEXT,
  created_at    INTEGER NOT NULL,
  UNIQUE (source_id, external_id)
);
CREATE INDEX idx_obs_unprocessed ON observations(processed_at) WHERE processed_at IS NULL;
CREATE INDEX idx_obs_time ON observations(occurred_at);

CREATE TABLE facts (
  id             TEXT PRIMARY KEY,
  observation_id TEXT NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL,
  payload        TEXT NOT NULL,
  importance     REAL NOT NULL,
  created_at     INTEGER NOT NULL
);
CREATE INDEX idx_facts_kind ON facts(kind, created_at);

CREATE TABLE insights (
  id            TEXT PRIMARY KEY,
  signal_kind   TEXT NOT NULL,
  counterpart   TEXT,
  title         TEXT NOT NULL,
  summary       TEXT NOT NULL,
  evidence      TEXT NOT NULL,
  score         REAL NOT NULL,
  delivery      TEXT NOT NULL,
  action        TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',
  dedupe_key    TEXT NOT NULL UNIQUE,
  task_id       TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_insights_status ON insights(status, created_at);

CREATE TABLE insight_feedback (
  id          TEXT PRIMARY KEY,
  insight_id  TEXT NOT NULL REFERENCES insights(id) ON DELETE CASCADE,
  signal_kind TEXT NOT NULL,
  reaction    TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_feedback_kind ON insight_feedback(signal_kind, reaction);

CREATE TABLE tasks (
  id           TEXT PRIMARY KEY,
  insight_id   TEXT,
  title        TEXT NOT NULL,
  instruction  TEXT NOT NULL,
  status       TEXT NOT NULL,
  result       TEXT,
  error        TEXT,
  created_at   INTEGER NOT NULL,
  started_at   INTEGER,
  finished_at  INTEGER
);

CREATE TABLE task_steps (
  task_id   TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  idx       INTEGER NOT NULL,
  kind      TEXT NOT NULL,
  name      TEXT,
  content   TEXT NOT NULL,
  at        INTEGER NOT NULL,
  PRIMARY KEY (task_id, idx)
);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         INTEGER NOT NULL,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  detail     TEXT
);
`,
  },
  {
    version: 2,
    name: 'chat',
    sql: `
CREATE TABLE conversations (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  insight_id  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_conv_updated ON conversations(updated_at);

CREATE TABLE chat_messages (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role             TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content          TEXT NOT NULL,
  tools            TEXT NOT NULL DEFAULT '[]',
  status           TEXT NOT NULL DEFAULT 'done',
  model            TEXT,
  created_at       INTEGER NOT NULL
);
CREATE INDEX idx_chat_conv ON chat_messages(conversation_id, created_at);
`,
  },
  {
    version: 3,
    name: 'chat_reasoning',
    sql: `ALTER TABLE chat_messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT '';`,
  },
  {
    version: 4,
    name: 'reminders',
    sql: `
CREATE TABLE reminders (
  id               TEXT PRIMARY KEY,
  text             TEXT NOT NULL,
  due_at           INTEGER NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','fired','cancelled')),
  conversation_id  TEXT,
  insight_id       TEXT,
  created_at       INTEGER NOT NULL,
  fired_at         INTEGER
);
CREATE INDEX idx_reminders_due ON reminders(status, due_at);
`,
  },
  {
    version: 5,
    name: 'whatsapp_names',
    sql: `
CREATE TABLE wa_contacts (
  source_id  TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  jid        TEXT NOT NULL,
  name       TEXT,
  pn         TEXT,
  PRIMARY KEY (source_id, jid)
);
`,
  },
  {
    version: 6,
    name: 'reread_whatsapp_as_chat',
    // The first WhatsApp messages were classified with e-mail rules (everything became a request).
    sql: `
DELETE FROM facts WHERE observation_id IN (
  SELECT o.id FROM observations o JOIN sources s ON s.id = o.source_id WHERE s.kind = 'whatsapp' AND o.author != 'Me');
UPDATE observations SET processed_at = NULL, process_error = NULL
  WHERE author != 'Me' AND source_id IN (SELECT id FROM sources WHERE kind = 'whatsapp');
`,
  },
  {
    version: 7,
    name: 'task_drafts',
    sql: `ALTER TABLE tasks ADD COLUMN drafts TEXT NOT NULL DEFAULT '[]';`,
  },
  {
    // WhatsApp Channels are broadcasts (adverts, news), not conversations: they were stored as if
    // they were private chats. Drop them; new channel posts are no longer read.
    version: 8,
    name: 'drop_whatsapp_channels',
    sql: `DELETE FROM observations WHERE thread_key LIKE '%@newsletter'
  AND source_id IN (SELECT id FROM sources WHERE kind = 'whatsapp');`,
  },
  {
    // Nabu's own deliberation: a thought per topic (for now one conversation or e-mail thread),
    // with the steps it took — noticed, thought, checked other sources, proposed, followed up.
    version: 9,
    name: 'thoughts',
    sql: `
CREATE TABLE thoughts (
  id             TEXT PRIMARY KEY,
  topic_key      TEXT NOT NULL,
  source_id      TEXT,
  kind           TEXT NOT NULL DEFAULT 'problem',
  title          TEXT NOT NULL,
  summary        TEXT NOT NULL,
  phase          TEXT NOT NULL,
  confidence     REAL NOT NULL DEFAULT 0.5,
  evidence       TEXT NOT NULL DEFAULT '[]',
  insight_id     TEXT,
  last_input_at  INTEGER NOT NULL,
  next_review_at INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX idx_thoughts_phase ON thoughts(phase, updated_at);
CREATE INDEX idx_thoughts_topic ON thoughts(topic_key);
CREATE TABLE thought_steps (
  thought_id  TEXT NOT NULL REFERENCES thoughts(id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL,
  stage       TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  at          INTEGER NOT NULL,
  PRIMARY KEY (thought_id, idx)
);
`,
  },
  {
    // Tasks can work with folders, git repos and conversations; outward steps wait for approval.
    version: 10,
    name: 'task_attachments',
    sql: `ALTER TABLE tasks ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN approvals TEXT NOT NULL DEFAULT '[]';`,
  },
  {
    // Standing rules: watch a conversation, turn new requests into jobs.
    version: 11,
    name: 'rules',
    sql: `
CREATE TABLE rules (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1,
  instruction  TEXT NOT NULL,
  trigger      TEXT NOT NULL,
  match        TEXT NOT NULL DEFAULT 'requests',
  keyword      TEXT,
  approval     TEXT NOT NULL DEFAULT 'ask',
  attachments  TEXT NOT NULL DEFAULT '[]',
  cursor_at    INTEGER NOT NULL,
  runs         INTEGER NOT NULL DEFAULT 0,
  last_run_at  INTEGER,
  created_at   INTEGER NOT NULL
);
ALTER TABLE tasks ADD COLUMN rule_id TEXT;
`,
  },
  {
    // Closing the loop: what became of a draft, the user's answers to questions, follow-ups,
    // and the user's own edits of drafts (how they really write) for later drafts.
    version: 12,
    name: 'outcomes',
    sql: `
ALTER TABLE tasks ADD COLUMN outcome TEXT;
ALTER TABLE tasks ADD COLUMN outcome_at INTEGER;
ALTER TABLE tasks ADD COLUMN watch TEXT;
CREATE TABLE user_answers (
  id          TEXT PRIMARY KEY,
  insight_id  TEXT,
  thought_id  TEXT,
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_user_answers_thought ON user_answers(thought_id);
CREATE TABLE follows (
  id          TEXT PRIMARY KEY,
  insight_id  TEXT NOT NULL,
  source_id   TEXT NOT NULL,
  thread_key  TEXT NOT NULL,
  title       TEXT NOT NULL,
  since       INTEGER NOT NULL,
  check_at    INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'watching',
  created_at  INTEGER NOT NULL
);
CREATE TABLE style_examples (
  id          TEXT PRIMARY KEY,
  channel     TEXT,
  draft       TEXT NOT NULL,
  sent        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
`,
  },
  {
    // Projects the user works on (a folder or repo + what it is), so requests can become project work.
    version: 13,
    name: 'projects',
    sql: `
CREATE TABLE projects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  path        TEXT NOT NULL,
  is_repo     INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
ALTER TABLE tasks ADD COLUMN auto_send_at INTEGER;
`,
  },
  {
    // World model (people, firms, groups and where they appear), goals with their review trail,
    // and autonomy levels per source / conversation.
    version: 14,
    name: 'world_goals_autonomy',
    sql: `
CREATE TABLE entities (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  key         TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  emails      TEXT NOT NULL DEFAULT '[]',
  notes       TEXT NOT NULL DEFAULT '',
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE entity_mentions (
  entity_id      TEXT NOT NULL,
  observation_id TEXT NOT NULL,
  source_id      TEXT NOT NULL,
  thread_key     TEXT NOT NULL,
  at             INTEGER NOT NULL,
  PRIMARY KEY (entity_id, observation_id)
);
CREATE INDEX idx_mentions_thread ON entity_mentions(source_id, thread_key);
CREATE INDEX idx_mentions_entity ON entity_mentions(entity_id, at);
CREATE TABLE goals (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL,
  title          TEXT NOT NULL,
  detail         TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'active',
  conversations  TEXT NOT NULL DEFAULT '[]',
  task_id        TEXT,
  insight_id     TEXT,
  due_at         INTEGER,
  since          INTEGER NOT NULL,
  last_input_at  INTEGER NOT NULL DEFAULT 0,
  last_checked_at INTEGER,
  next_check_at  INTEGER,
  assessment     TEXT NOT NULL DEFAULT '',
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE TABLE goal_steps (
  goal_id  TEXT NOT NULL,
  idx      INTEGER NOT NULL,
  stage    TEXT NOT NULL,
  detail   TEXT NOT NULL DEFAULT '',
  at       INTEGER NOT NULL,
  PRIMARY KEY (goal_id, idx)
);
CREATE TABLE autonomy (
  scope  TEXT PRIMARY KEY,
  level  TEXT NOT NULL
);
`,
  },
];

export function openDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'nabu.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)`);
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}

export function audit(db: Db, actor: string, action: string, detail?: unknown): void {
  db.prepare('INSERT INTO audit_log (at, actor, action, detail) VALUES (?, ?, ?, ?)').run(
    now(),
    actor,
    action,
    detail === undefined ? null : JSON.stringify(detail),
  );
}
