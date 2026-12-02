import { useEffect, useState } from 'react';
import type { NoticedView, StatusView, TaskView } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon } from '../Icon';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';
import type { Tab } from '../App';
import { DecidedPage, ThinkingPage } from './Thoughts';

/** The three stages of Nabu's work: what it noticed, what it is thinking about, what it decided. */
export type MindTab = 'noticed' | 'thinking' | 'decided';

const MIND_TABS: { id: MindTab; label: MessageKey }[] = [
  { id: 'noticed', label: 'mind.noticed' },
  { id: 'thinking', label: 'mind.thinking' },
  { id: 'decided', label: 'mind.decided' },
];

export function MindPage({
  status,
  tab,
  onTab,
  onTask,
  onOpenTask,
  onNavigate,
  onDiscuss,
}: {
  status: StatusView | null;
  tab: MindTab;
  onTab: (t: MindTab) => void;
  onTask: (t: TaskView | null) => void;
  onOpenTask: (id: string) => void;
  onNavigate: (t: Tab) => void;
  onDiscuss: (seed: { insightId: string | null; text: string }) => void;
}) {
  const [noticed, setNoticed] = useState<NoticedView[] | null>(null);
  const [thinking, setThinking] = useState(0);
  useEffect(() => {
    const load = () => rpc.call('thoughts.list', { scope: 'thinking' }).then((x) => setThinking(x.length)).catch(() => undefined);
    void load();
    return rpc.onEvent((e) => {
      if (e.type === 'thought.updated') void load();
    });
  }, []);

  useEffect(() => {
    const load = () => rpc.call('noticed.list', {}).then(setNoticed).catch(() => undefined);
    void load();
    // New messages and new cards mean new facts; a slow timer catches e-mail.
    const off = rpc.onEvent((e) => {
      if (e.type === 'insight.created' || (e.type === 'activity' && (e.item.kind === 'waMessages' || e.item.kind === 'noticed'))) void load();
    });
    const timer = setInterval(load, 60_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  const counts: Record<MindTab, { n: number; live?: boolean }> = {
    noticed: { n: noticed?.length ?? 0 },
    thinking: { n: thinking },
    decided: { n: (status?.counts.pendingInsights ?? 0) + (status?.counts.runningTasks ?? 0), live: (status?.counts.runningTasks ?? 0) > 0 },
  };

  return (
    <div className="mind">
      <div className="mind-tabs" role="tablist" aria-label={t('mind.label')}>
        {MIND_TABS.map((x) => (
          <button
            key={x.id}
            role="tab"
            id={`mind-tab-${x.id}`}
            aria-selected={tab === x.id}
            aria-controls={`mind-panel-${x.id}`}
            className={tab === x.id ? 'mind-tab active' : 'mind-tab'}
            onClick={() => onTab(x.id)}
          >
            <span>{t(x.label)}</span>
            {counts[x.id].n > 0 && <span className={counts[x.id].live ? 'badge live' : 'badge'}>{counts[x.id].n}</span>}
          </button>
        ))}
      </div>
      <div className="mind-panel" role="tabpanel" id={`mind-panel-${tab}`} aria-labelledby={`mind-tab-${tab}`}>
        {tab === 'noticed' && <NoticedPage items={noticed} onNavigate={onNavigate} />}
        {tab === 'thinking' && <ThinkingPage onDiscuss={onDiscuss} onNavigate={onNavigate} />}
        {tab === 'decided' && <DecidedPage onTask={onTask} onOpenTask={onOpenTask} onNavigate={onNavigate} onDiscuss={onDiscuss} />}
      </div>
    </div>
  );
}

function NoticedPage({ items, onNavigate }: { items: NoticedView[] | null; onNavigate: (t: Tab) => void }) {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{t('mind.noticed')}</h1>
          <p className="muted">{t('mind.noticedLead')}</p>
        </div>
      </header>
      {items === null && <p className="muted">{t('common.loading')}</p>}
      {items?.length === 0 && (
        <div className="empty">
          <div className="empty-mark">
            <Icon name="pulse" size={24} />
          </div>
          <p>{t('noticed.empty')}</p>
          <button className="btn ghost" onClick={() => onNavigate('sources')}>
            <Icon name="plug" /> {t('nav.sources')}
          </button>
        </div>
      )}
      {items && items.length > 0 && (
        <ul className="noticed-list">
          {items.map((n) => (
            <li key={n.id} className={`noticed${n.importance >= 0.8 ? ' high' : ''}`}>
              <span className="noticed-icon" aria-hidden="true">
                <Icon name={n.sourceKind === 'whatsapp' ? 'chat' : 'mail'} size={16} />
              </span>
              <div className="noticed-body">
                <div className="noticed-meta">
                  <span className="noticed-where">{n.where || (n.sourceKind === 'whatsapp' ? 'WhatsApp' : t('noticed.email'))}</span>
                  {n.author && <span>· {n.author}</span>}
                  <span>· {timeAgo(n.occurredAt)}</span>
                  {n.count > 1 && <span className="noticed-more">· {t('noticed.more', { n: n.count - 1 })}</span>}
                </div>
                <div className="noticed-summary">{n.summary}</div>
                {(n.needsReply || n.requestedAction) && (
                  <div className="noticed-tags">
                    {n.needsReply && <span className="chip tone-warn">{t('noticed.waiting')}</span>}
                    {n.requestedAction && <span className="muted small">{t('noticed.asked', { action: n.requestedAction })}</span>}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

