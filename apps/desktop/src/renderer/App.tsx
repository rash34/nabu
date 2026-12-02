import { useCallback, useEffect, useState } from 'react';
import type { StatusView, TaskView } from '@nabu/shared';
import { rpc } from './rpc';
import { isLocale, setLocale, t, useLocale } from './i18n';
import type { MessageKey } from './i18n/locales/en';
import { TitleBar } from './TitleBar';
import { ActivityPanel, describe, useActivity } from './ActivityPanel';
import markUrl from './assets/nabu-mark.png';
import { Icon, type IconName } from './Icon';
import { MindPage, type MindTab } from './pages/Mind';
import { WorksPage } from './pages/Works';
import { WorldPage } from './pages/World';
import { SourcesPage } from './pages/Sources';
import { SettingsPage } from './pages/Settings';
import { ChatPage, type ChatSeed } from './pages/Chat';

export type Tab = 'mind' | 'chat' | 'works' | 'world' | 'sources' | 'settings';

// Nabu's own work (noticed → thinking → decided) is the home page, reached through the brand.
// The menu keeps only the places the user goes on purpose.
const TABS: { id: Tab; label: MessageKey; icon: IconName }[] = [
  { id: 'chat', label: 'nav.chat', icon: 'chat' },
  { id: 'works', label: 'nav.works', icon: 'list' },
  { id: 'world', label: 'nav.world', icon: 'people' },
  { id: 'sources', label: 'nav.sources', icon: 'plug' },
  { id: 'settings', label: 'nav.settings', icon: 'sliders' },
];
const MIND_LABEL: Record<MindTab, MessageKey> = { noticed: 'mind.noticed', thinking: 'mind.thinking', decided: 'mind.decided' };

export function App() {
  useLocale();
  const [tab, setTab] = useState<Tab>('mind');
  const [mindTab, setMindTab] = useState<MindTab>('noticed');
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<StatusView | null>(null);
  const [focusTask, setFocusTask] = useState<string | null>(null);
  const [chatSeed, setChatSeed] = useState<ChatSeed | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);
  const activity = useActivity();
  const latest = activity.at(-1);

  const refreshStatus = useCallback(() => {
    rpc.call('status.get').then(setStatus).catch(() => undefined);
  }, []);

  useEffect(() => {
    const offStatus = rpc.onStatus(setConnected);
    rpc.connect().then(() => {
      setConnected(true);
      refreshStatus();
      // The saved language wins over the OS language once agentd answers.
      setConnError(null);
      void rpc.call('settings.get').then((s) => isLocale(s.language) && setLocale(s.language));
    }).catch((e: Error) => setConnError(e.message));
    const offEvent = rpc.onEvent((e) => {
      if (e.type === 'insight.created' && e.insight.delivery === 'push') {
        window.nabu.notify(e.insight.title, e.insight.summary);
      }
      if (e.type === 'task.updated' && (e.task.status === 'succeeded' || e.task.status === 'failed')) {
        window.nabu.notify(t(e.task.status === 'succeeded' ? 'notify.taskDone' : 'notify.taskFailed'), e.task.title);
      }
      if (e.type !== 'log' && e.type !== 'task.step') refreshStatus();
    });
    const timer = setInterval(refreshStatus, 15_000);
    return () => {
      offStatus();
      offEvent();
      clearInterval(timer);
    };
  }, [refreshStatus]);

  const openTask = (task: TaskView | null) => {
    if (!task) return;
    setFocusTask(task.id);
    setTab('works');
  };

  const pending = status?.counts.pendingInsights ?? 0;
  const running = status?.counts.runningTasks ?? 0;

  const current = TABS.find((x) => x.id === tab);
  const subtitle = tab === 'mind' ? t(MIND_LABEL[mindTab]) : current ? t(current.label) : '';

  return (
    <div className="window">
      <TitleBar connected={connected} subtitle={subtitle} />
    <div className="app">
      <aside className="sidebar">
        <button
          className={tab === 'mind' ? 'brand active' : 'brand'}
          aria-current={tab === 'mind' ? 'page' : undefined}
          aria-label={t('mind.home')}
          onClick={() => setTab('mind')}
        >
          <img className="brand-logo pixel" src={markUrl} alt="" width={36} height={36} />
          <div>
            <div className="brand-name">Nabu</div>
            <div className="brand-sub">{t('brand.tagline')}</div>
          </div>
          {tab !== 'mind' && (pending > 0 || running > 0) && (
            <span className={running > 0 ? 'badge live' : 'badge'} aria-hidden="true">
              {pending + running}
            </span>
          )}
        </button>
        <nav aria-label={t('nav.menu')}>
          {/* On phones the brand is hidden and the menu is a bottom bar: home needs its own button there. */}
          <button
            className={tab === 'mind' ? 'nav active mobile-only' : 'nav mobile-only'}
            aria-current={tab === 'mind' ? 'page' : undefined}
            onClick={() => setTab('mind')}
          >
            <Icon name="pulse" />
            <span className="label">Nabu</span>
          </button>
          {TABS.map((x) => (
            <button
              key={x.id}
              className={tab === x.id ? 'nav active' : 'nav'}
              aria-current={tab === x.id ? 'page' : undefined}
              onClick={() => setTab(x.id)}
            >
              <Icon name={x.icon} />
              <span className="label">{t(x.label)}</span>
              {x.id === 'works' && running > 0 && (
                <span className="badge live" aria-label={t('badge.running', { n: running })}>
                  {running}
                </span>
              )}
            </button>
          ))}
        </nav>
        <button
          className="sidebar-foot"
          onClick={() => setActivityOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={activityOpen}
          title={t('activity.open')}
        >
          <div className={connected ? 'heartbeat on' : 'heartbeat off'} role="status" aria-live="polite">
            <Icon name="pulse" size={16} />
            {connected ? t('status.watching') : t('status.connecting')}
            <Icon name="arrowRight" size={14} className="foot-open" />
          </div>
          {/* Latest action in one line; the stats when nothing happened yet. */}
          <div className="foot-stats">
            {latest && Date.now() - latest.at < 10 * 60_000
              ? describe(latest)
              : status && t('status.stats', { obs: status.counts.observations, queue: status.counts.unprocessed })}
          </div>
        </button>
      </aside>
      <main className="content">
        {connError && !connected && (
          <div className="error conn-error" role="alert">
            <Icon name="alert" /> {connError}
          </div>
        )}
        {tab === 'mind' && (
          <MindPage
            status={status}
            tab={mindTab}
            onTab={setMindTab}
            onTask={openTask}
            onOpenTask={(id) => {
              setFocusTask(id);
              setTab('works');
            }}
            onNavigate={setTab}
            onDiscuss={({ insightId, text }) => {
              setChatSeed({ insightId, text, nonce: Date.now() });
              setTab('chat');
            }}
          />
        )}
        {tab === 'works' && <WorksPage focusTask={focusTask} />}
        {tab === 'chat' && <ChatPage seed={chatSeed} onSeedUsed={() => setChatSeed(null)} />}
        {tab === 'world' && <WorldPage />}
        {tab === 'sources' && <SourcesPage />}
        {tab === 'settings' && <SettingsPage status={status} />}
      </main>
    </div>
      <ActivityPanel items={activity} open={activityOpen} onClose={() => setActivityOpen(false)} />
    </div>
  );
}
