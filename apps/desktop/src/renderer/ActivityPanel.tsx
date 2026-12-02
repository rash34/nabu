import { useEffect, useRef, useState } from 'react';
import type { ActivityItem } from '@nabu/shared';
import { rpc } from './rpc';
import { Icon, type IconName } from './Icon';
import { formatWhen, getLocale, t } from './i18n';
import type { MessageKey } from './i18n/locales/en';

// What the assistant is doing in the background, as plain sentences ("Reading 'Invoice' from
// Turkcell", "Searched the web: transfer prices"). Opened from the sidebar footer.

const TOOL_NAMES = new Set(['web_search', 'open_page', 'search_emails', 'read_email', 'noticed_items', 'save_draft', 'start_task']);

const ICON: Record<ActivityItem['kind'], IconName> = {
  syncEmail: 'mail',
  syncDone: 'mail',
  readEmail: 'mail',
  readWhatsApp: 'chat',
  skipBulk: 'mail',
  noticing: 'spark',
  reflecting: 'spark',
  ruleFired: 'refresh',
  replySent: 'arrowRight',
  goalChecked: 'check',
  autoStarted: 'spark',
  noticed: 'spark',
  chatReply: 'chat',
  tool: 'search',
  taskStart: 'list',
  taskDone: 'check',
  taskFailed: 'alert',
  reminderSet: 'clock',
  reminderFired: 'clock',
  waMessages: 'chat',
  waConnected: 'chat',
  error: 'alert',
};

export function describe(a: ActivityItem): string {
  const p = a.params;
  if (a.kind === 'tool') {
    const name = String(p.name);
    const label = TOOL_NAMES.has(name) ? t(`tool.${name}` as MessageKey) : name;
    return p.detail ? `${label}: ${p.detail}` : label;
  }
  if (a.kind === 'syncDone') return Number(p.n) > 0 ? t('act.syncDone', p) : t('act.syncNone', p);
  if (a.kind === 'readEmail') return p.from ? t('act.readEmail', p) : t('act.readEmailNoFrom', p);
  if (a.kind === 'reminderSet') return t('act.reminderSet', { ...p, when: formatWhen(Number(p.at)) });
  return t(`act.${a.kind}` as MessageKey, p);
}

/** Keeps the recent activity list up to date; shared by the footer line and the panel. */
export function useActivity(): ActivityItem[] {
  const [items, setItems] = useState<ActivityItem[]>([]);
  useEffect(() => {
    void rpc.call('activity.list').then(setItems).catch(() => undefined);
    return rpc.onEvent((e) => {
      if (e.type === 'activity') setItems((xs) => [...xs.slice(-299), e.item]);
    });
  }, []);
  return items;
}

const clock = (ts: number) => new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(ts);

export function ActivityPanel({ items, open, onClose }: { items: ActivityItem[]; open: boolean; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const newest = [...items].reverse();
  return (
    <>
      <div className={open ? 'drawer-backdrop open' : 'drawer-backdrop'} onClick={onClose} aria-hidden />
      <aside className={open ? 'drawer open' : 'drawer'} role="dialog" aria-modal="true" aria-label={t('activity.title')} aria-hidden={!open}>
        <header className="drawer-head">
          <div>
            <div className="eyebrow">{t('activity.eyebrow')}</div>
            <h2>{t('activity.title')}</h2>
          </div>
          <button ref={closeRef} className="icon-btn" aria-label={t('activity.close')} onClick={onClose} tabIndex={open ? 0 : -1}>
            <Icon name="x" size={16} />
          </button>
        </header>
        <ol className="activity-list" aria-live="polite">
          {newest.map((a, i) => (
            <li key={a.id} className={`activity t-${a.tone}${i === 0 && a.tone === 'busy' && Date.now() - a.at < 120_000 ? ' now' : ''}`}>
              <span className="activity-icon">
                <Icon name={ICON[a.kind] ?? 'dot'} size={14} />
              </span>
              <span className="activity-text">{describe(a)}</span>
              <time className="activity-time">{clock(a.at)}</time>
            </li>
          ))}
          {newest.length === 0 && <li className="muted small pad">{t('activity.empty')}</li>}
        </ol>
      </aside>
    </>
  );
}
