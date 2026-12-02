import { useEffect, useState } from 'react';
import type { ReminderView, TaskView, ThoughtStepView, ThoughtView } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon, type IconName } from '../Icon';
import { formatWhen, t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';
import type { Tab } from '../App';
import { InsightsPage } from './Insights';
import { DraftCard } from './Tasks';
import { GoalsSection } from './Goals';

const PHASE_TONE: Record<ThoughtView['phase'], string> = {
  investigating: 'tone-warn',
  watching: 'tone-info',
  proposed: 'tone-warn',
  acting: 'tone-ok',
  closed: 'tone-ok',
  dismissed: 'tone-muted',
};

const STAGE_ICON: Record<ThoughtStepView['stage'], IconName> = {
  noticed: 'pulse',
  thought: 'spark',
  checked: 'search',
  checkedNone: 'search',
  proposed: 'check',
  asked: 'reply',
  accepted: 'check',
  rejected: 'x',
  taskDone: 'check',
  taskFailed: 'alert',
  handled: 'check',
  watching: 'clock',
  reopened: 'refresh',
  dismissed: 'x',
  answered: 'reply',
};

function useThoughts(scope: 'thinking' | 'decided') {
  const [items, setItems] = useState<ThoughtView[] | null>(null);
  useEffect(() => {
    const load = () => rpc.call('thoughts.list', { scope }).then(setItems).catch(() => undefined);
    void load();
    return rpc.onEvent((e) => {
      if (e.type === 'thought.updated' || e.type === 'insight.updated') void load();
    });
  }, [scope]);
  return items;
}

/** Düşündüklerim: what Nabu is looking into or keeping an eye on. */
export function ThinkingPage({ onDiscuss, onNavigate }: { onDiscuss: (seed: { insightId: string | null; text: string }) => void; onNavigate: (t: Tab) => void }) {
  const items = useThoughts('thinking');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkNow = async () => {
    setChecking(true);
    setError(null);
    try {
      await rpc.call('sources.syncNow');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{t('mind.thinking')}</h1>
          <p className="muted">{t('mind.thinkingLead')}</p>
        </div>
        <button className="btn ghost" onClick={checkNow} disabled={checking} aria-busy={checking}>
          <Icon name="refresh" />
          {checking ? t('insights.checking') : t('insights.checkNow')}
        </button>
      </header>
      {error && (
        <div className="error" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
      {items === null && <p className="muted">{t('common.loading')}</p>}
      {items?.length === 0 && (
        <div className="empty">
          <div className="empty-mark">
            <Icon name="spark" size={24} />
          </div>
          <p>{t('thought.empty')}</p>
          <button className="btn ghost" onClick={() => onNavigate('sources')}>
            <Icon name="plug" /> {t('nav.sources')}
          </button>
        </div>
      )}
      {items && items.length > 0 && (
        <div className="thoughts">
          {items.map((x) => (
            <ThoughtCard key={x.id} thought={x} onDiscuss={onDiscuss} canDismiss />
          ))}
        </div>
      )}
    </div>
  );
}

/** Karar aldıklarım: approvals waiting for the user, decisions being followed up, reminders, recent work. */
export function DecidedPage({
  onTask,
  onOpenTask,
  onNavigate,
  onDiscuss,
}: {
  onTask: (t: TaskView | null) => void;
  onOpenTask: (id: string) => void;
  onNavigate: (t: Tab) => void;
  onDiscuss: (seed: { insightId: string | null; text: string }) => void;
}) {
  const items = useThoughts('decided');
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [reminders, setReminders] = useState<ReminderView[]>([]);
  useEffect(() => {
    const loadTasks = () => rpc.call('tasks.list').then(setTasks).catch(() => undefined);
    const loadReminders = () => rpc.call('reminders.list').then(setReminders).catch(() => undefined);
    void loadTasks();
    void loadReminders();
    return rpc.onEvent((e) => {
      if (e.type === 'task.updated') void loadTasks();
      if (e.type === 'reminder.updated') void loadReminders();
    });
  }, []);
  // Proposals already show as approval cards above; list each decision once.
  const followed = (items ?? []).filter((x) => x.phase !== 'proposed');
  const waitingPush = tasks.filter((x) => x.approvals.some((a) => a.status === 'waiting'));
  // Finished drafts the user has not used or dropped yet: the last step of a decision is theirs.
  const ready = tasks.filter((x) => x.status === 'succeeded' && x.drafts.length > 0 && x.outcome === null && !waitingPush.includes(x));
  const recent = tasks.filter((x) => !waitingPush.includes(x) && !ready.includes(x)).slice(0, 6);
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{t('mind.decided')}</h1>
          <p className="muted">{t('mind.decidedLead')}</p>
        </div>
        <button className="btn ghost" onClick={() => onNavigate('works')}>
          <Icon name="plus" /> {t('works.new')}
        </button>
      </header>
      {waitingPush.length > 0 && (
        <section aria-label={t('works.approvals')}>
          <h2 className="section-title">
            {t('works.approvals')} <span className="count">· {waitingPush.length}</span>
          </h2>
          <ul className="task-mini">
            {waitingPush.map((x) => (
              <li key={x.id}>
                <button onClick={() => onOpenTask(x.id)}>
                  <Icon name="arrowRight" size={15} />
                  <span className="task-title">{x.title}</span>
                  <span className="status s-queued">{t('works.ap.waiting')}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {ready.length > 0 && (
        <section aria-label={t('decided.ready')}>
          <h2 className="section-title">
            {t('decided.ready')} <span className="count">· {ready.length}</span>
          </h2>
          <div className="ready-drafts">
            {ready.map((x) => (
              <div key={x.id} className="ready">
                <button className="ready-title" onClick={() => onOpenTask(x.id)}>
                  <Icon name="file" size={15} /> {x.title}
                  <span className="muted small">{timeAgo(x.finishedAt ?? x.createdAt)}</span>
                </button>
                <DraftCard d={x.drafts[0]!} task={x} />
              </div>
            ))}
          </div>
          <p className="muted small">{t('drafts.learnNote')}</p>
        </section>
      )}
      <InsightsPage embedded onTask={onTask} onNavigate={onNavigate} onDiscuss={(insightId, text) => onDiscuss({ insightId, text })} />
      <GoalsSection />
      {followed.length > 0 && (
        <section aria-label={t('decided.followups')}>
          <h2 className="section-title">
            {t('decided.followups')} <span className="count">· {followed.length}</span>
          </h2>
          <div className="thoughts">
            {followed.map((x) => (
              <ThoughtCard key={x.id} thought={x} onDiscuss={onDiscuss} />
            ))}
          </div>
        </section>
      )}
      {reminders.length > 0 && (
        <section aria-label={t('reminders.title')}>
          <h2 className="section-title">
            {t('reminders.title')} <span className="count">· {reminders.length}</span>
          </h2>
          <ul className="reminders">
            {reminders.map((r) => (
              <li key={r.id} className="reminder">
                <Icon name="clock" size={16} />
                <span className="reminder-text">{r.text}</span>
                <span className="reminder-when">{formatWhen(r.dueAt)}</span>
                <button className="icon-btn" aria-label={t('reminders.cancel')} title={t('reminders.cancel')} onClick={() => void rpc.call('reminders.cancel', { id: r.id })}>
                  <Icon name="x" size={15} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {recent.length > 0 && (
        <section aria-label={t('works.recent')}>
          <h2 className="section-title">{t('works.recent')}</h2>
          <ul className="task-mini">
            {recent.map((x) => (
              <li key={x.id}>
                <button onClick={() => onOpenTask(x.id)}>
                  <Icon name="list" size={15} />
                  <span className="task-title">{x.title}</span>
                  {x.outcome ? (
                    <span className={`status o-${x.outcome}`}>{t(`outcome.${x.outcome}` as MessageKey)}</span>
                  ) : (
                    <span className={`status s-${x.status}`}>{t(`task.${x.status}` as MessageKey)}</span>
                  )}
                  <span className="muted small">{timeAgo(x.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ThoughtCard({
  thought: x,
  onDiscuss,
  canDismiss,
}: {
  thought: ThoughtView;
  onDiscuss: (seed: { insightId: string | null; text: string }) => void;
  canDismiss?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const last = x.steps.at(-1);
  return (
    <article className={`card insight thought ${PHASE_TONE[x.phase]}`}>
      <div className="card-top">
        <span className="chip">
          <span className="dot-mark" aria-hidden="true" />
          {t(`thought.phase.${x.phase}` as MessageKey)}
        </span>
        <span className="muted small">
          {x.sourceKind === 'whatsapp' ? 'WhatsApp' : t('noticed.email')}
          {x.where ? ` · ${x.where}` : ''} · {timeAgo(x.updatedAt)}
        </span>
      </div>
      <h3>{x.title}</h3>
      <p className="thought-summary">{x.summary}</p>
      {last && last.stage !== 'thought' && last.stage !== 'noticed' && (
        <p className="thought-last">
          <Icon name={STAGE_ICON[last.stage]} size={14} /> {stepText(last)}
        </p>
      )}
      {open && (
        <ol className="timeline" aria-label={t('thought.how')}>
          {x.steps.map((s, i) => (
            <li key={i} className={`tl-step tl-${s.stage}`}>
              <span className="tl-icon" aria-hidden="true">
                <Icon name={STAGE_ICON[s.stage]} size={14} />
              </span>
              <div>
                <div className="tl-head">
                  <b>{t(`thought.stage.${s.stage}` as MessageKey)}</b>
                  <span className="muted small"> · {timeAgo(s.at)}</span>
                </div>
                {s.title && s.stage !== 'noticed' && s.stage !== 'thought' && <div className="tl-title">{s.title}</div>}
                {s.stage === 'thought' && s.title && <div className="tl-title">{s.title}</div>}
                {s.detail && <div className="tl-detail">{s.detail}</div>}
              </div>
            </li>
          ))}
        </ol>
      )}
      <div className="actions">
        <button className="btn ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name="list" size={16} /> {open ? t('thought.hide') : t('thought.how')}
        </button>
        <button className="btn ghost" onClick={() => onDiscuss({ insightId: x.insightId, text: t('thought.discussSeed', { title: x.title }) })}>
          <Icon name="chat" size={16} /> {t('insights.discuss')}
        </button>
        {canDismiss && (
          <>
            <span className="spacer" />
            <button className="btn quiet small-btn" onClick={() => void rpc.call('thoughts.dismiss', { id: x.id })}>
              <Icon name="x" size={16} /> {t('thought.dismiss')}
            </button>
          </>
        )}
      </div>
    </article>
  );
}

/** The latest step in one line: what Nabu did last. */
function stepText(s: ThoughtStepView): string {
  const base = t(`thought.stage.${s.stage}` as MessageKey);
  if ((s.stage === 'proposed' || s.stage === 'asked' || s.stage === 'checked') && s.detail) return `${base}: ${s.detail}`;
  return base;
}
