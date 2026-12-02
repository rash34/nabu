import type { AutonomyLevel } from '@nabu/shared';
import { audit, type Db } from './db.js';
import { getSettings } from './settings.js';

// How much Nabu may do on its own. A conversation's level wins over its source's, which wins over the
// default in Settings. observer < advisor < assistant < autonomous. Pushing code always needs the user.

const LEVELS: AutonomyLevel[] = ['observer', 'advisor', 'assistant', 'autonomous'];
export const isLevel = (x: unknown): x is AutonomyLevel => LEVELS.includes(x as AutonomyLevel);
export const atLeast = (level: AutonomyLevel, min: AutonomyLevel) => LEVELS.indexOf(level) >= LEVELS.indexOf(min);

export const threadScope = (sourceId: string, threadKey: string) => `thread:${sourceId}|${threadKey}`;
export const sourceScope = (sourceId: string) => `source:${sourceId}`;

export function listLevels(db: Db): Record<string, AutonomyLevel> {
  const out: Record<string, AutonomyLevel> = {};
  for (const r of db.prepare('SELECT scope, level FROM autonomy').all() as { scope: string; level: string }[]) if (isLevel(r.level)) out[r.scope] = r.level;
  return out;
}

export function setLevel(db: Db, scope: string, level: AutonomyLevel | null): void {
  if (!/^(source|thread):/.test(scope)) throw new Error('Bad scope');
  if (level === null) db.prepare('DELETE FROM autonomy WHERE scope = ?').run(scope);
  else {
    if (!isLevel(level)) throw new Error('Bad level');
    db.prepare('INSERT INTO autonomy (scope, level) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET level = excluded.level').run(scope, level);
  }
  audit(db, 'user', 'autonomy.set', { scope, level });
}

function stored(db: Db, scope: string): AutonomyLevel | null {
  const r = db.prepare('SELECT level FROM autonomy WHERE scope = ?').get(scope) as { level: string } | undefined;
  return r && isLevel(r.level) ? r.level : null;
}

export function threadLevel(db: Db, sourceId: string, threadKey: string): AutonomyLevel | null {
  return stored(db, threadScope(sourceId, threadKey));
}

/** The level that applies to a conversation. */
export function levelFor(db: Db, sourceId: string | null | undefined, threadKey: string | null | undefined): AutonomyLevel {
  if (sourceId && threadKey) {
    const t = stored(db, threadScope(sourceId, threadKey));
    if (t) return t;
  }
  if (sourceId) {
    const s = stored(db, sourceScope(sourceId));
    if (s) return s;
  }
  return getSettings(db).defaultAutonomy;
}

/** The level for the conversation an observation belongs to. */
export function levelForObservation(db: Db, observationId: string | undefined): AutonomyLevel {
  if (!observationId) return getSettings(db).defaultAutonomy;
  const o = db.prepare('SELECT source_id, COALESCE(thread_key, id) AS thread_key FROM observations WHERE id = ?').get(observationId) as
    | { source_id: string; thread_key: string }
    | undefined;
  return levelFor(db, o?.source_id, o?.thread_key);
}
