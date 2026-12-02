import type { Settings } from '@nabu/shared';
import type { Db } from './db.js';
import { defaultLocale, isLocale, setLang } from './i18n.js';

// Defaults follow the user's decision: high-volume layers run locally
// (monitoring is the bulk of calls), cloud models do the heavy work.
export const DEFAULT_SETTINGS: Settings = {
  routes: {
    monitor: { provider: 'ollama', model: 'qwen3:4b' },
    notice: { provider: 'ollama', model: 'qwen3:4b' },
    // Thinking about topics needs judgement: the instruct model follows instructions far better than qwen3:4b.
    reflect: { provider: 'ollama', model: 'qwen3:4b-instruct-2507-q4_K_M' },
    execute: { provider: 'anthropic', model: 'claude-opus-5-5' },
    chat: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
  },
  fallbacks: {
    // Non-thinking instruct model: qwen3:4b (thinking) spends minutes reasoning before short chat replies.
    chat: { provider: 'ollama', model: 'qwen3:4b-instruct-2507-q4_K_M' },
    monitor: { provider: 'anthropic', model: 'claude-haiku-5-5' },
    notice: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    reflect: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    execute: { provider: 'openai', model: 'gpt-5' },
  },
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  lmstudioBaseUrl: 'http://127.0.0.1:1234',
  dailyPushBudget: 3,
  emailPollMinutes: 5,
  noticeIntervalMinutes: 30,
  executeMaxSteps: 12,
  browserHeadless: true,
  language: defaultLocale(),
  localThinking: false,
  localExecuteContext: 16384,
  defaultAutonomy: 'advisor',
};

export function getSettings(db: Db): Settings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('settings') as { value: string } | undefined;
  if (!row) {
    setLang(DEFAULT_SETTINGS.language);
    return structuredClone(DEFAULT_SETTINGS);
  }
  const stored = JSON.parse(row.value) as Partial<Settings> & { sendMode?: string };
  // Before autonomy levels there was a send mode; "auto" meant sending on its own.
  if (!stored.defaultAutonomy && stored.sendMode) stored.defaultAutonomy = stored.sendMode === 'auto' ? 'autonomous' : 'advisor';
  delete stored.sendMode;
  if (stored.language && !isLocale(stored.language)) delete stored.language;
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...stored,
    routes: { ...DEFAULT_SETTINGS.routes, ...stored.routes },
    fallbacks: { ...DEFAULT_SETTINGS.fallbacks, ...stored.fallbacks },
  };
  setLang(settings.language);
  return settings;
}

export function updateSettings(db: Db, patch: Partial<Settings>): Settings {
  const current = getSettings(db);
  const next: Settings = {
    ...current,
    ...patch,
    routes: { ...current.routes, ...patch.routes },
    fallbacks: { ...current.fallbacks, ...patch.fallbacks },
  };
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    'settings',
    JSON.stringify(next),
  );
  setLang(next.language);
  return next;
}
