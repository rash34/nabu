import { useEffect, useState } from 'react';
import type { InsightView, ProjectView, TaskView } from '@nabu/shared';
import { ProjectMenu, useProjects } from './Projects';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon, type IconName } from '../Icon';
import type { Tab } from '../App';
import mascotUrl from '../assets/nabu-mascot.png';
import { getLocale, t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';

const KIND: Record<string, { icon: IconName; tone: string }> = {
  unanswered_request: { icon: 'reply', tone: 'tone-warn' },
  deadline_soon: { icon: 'clock', tone: 'tone-danger' },
  spend_increase: { icon: 'coins', tone: 'tone-info' },
  important_message: { icon: 'star', tone: 'tone-ok' },
  reminder: { icon: 'clock', tone: 'tone-info' },
  rule: { icon: 'refresh', tone: 'tone-ok' },
  thought: { icon: 'spark', tone: 'tone-warn' },
  question: { icon: 'reply', tone: 'tone-info' },
  goal: { icon: 'star', tone: 'tone-warn' },
  still_waiting: { icon: 'clock', tone: 'tone-warn' },
};
const kindOf = (k: string) =>
  KIND[k] ? { ...KIND[k], label: t(`kind.${k}` as MessageKey) } : { label: k, icon: 'spark' as IconName, tone: 'tone-warn' };

export function InsightsPage({
  onTask,
  onNavigate,
  onDiscuss,
  embedded,
}: {
  /** Inside "Karar aldıklarım": only the approval cards, no page header or empty state. */
  embedded?: boolean;
  onTask: (t: TaskView | null) => void;
  onNavigate: (t: Tab) => void;
  onDiscuss: (insightId: string, text: string) => void;
}) {
  const [items, setItems] = useState<InsightView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [hasSources, setHasSources] = useState<boolean | null>(null);

  const load = () => rpc.call('insights.list', { status: 'pending' }).then(setItems).catch((e) => setError(String(e.message ?? e)));

  useEffect(() => {
    void load();
    void rpc.call('sources.list').then((s) => setHasSources(s.length > 0));
    return rpc.onEvent((e) => {
      if (e.type === 'insight.created' || e.type === 'insight.updated') void load();
    });
  }, []);

  const respond = async (insight: InsightView, reaction: 'accept' | 'reject' | 'mute', projectId?: string) => {
    setBusy(insight.id);
    setError(null);
    try {
      const { task } = await rpc.call('insights.respond', { id: insight.id, reaction, projectId });
      await load();
      if (task) onTask(task);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // Answering a question card, or putting a card away until later.
  const act = async (insight: InsightView, run: () => Promise<unknown>) => {
    setBusy(insight.id);
    setError(null);
    try {
      await run();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const answer = (i: InsightView, text: string) => act(i, () => rpc.call('insights.answer', { id: i.id, text }));
  const later = (i: InsightView, at: number) => act(i, () => rpc.call('insights.remindLater', { id: i.id, at }));
  const projects = useProjects();
  const handlers = { busy, respond, discuss: onDiscuss, answer, later, projects };

  const checkNow = async () => {
    setChecking(true);
    setError(null);
    try {
      await rpc.call('sources.syncNow');
      await rpc.call('notice.runNow');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const push = items.filter((i) => i.delivery === 'push');
  const digest = items.filter((i) => i.delivery !== 'push');

  if (embedded) {
    if (!items.length) return null;
    return (
      <>
        {error && (
          <div className="error" role="alert">
            <Icon name="alert" /> {error}
          </div>
        )}
        <Section title={t('decided.approvals')} now items={items} {...handlers} />
      </>
    );
  }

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
      {items.length === 0 && (
        <div className="empty">
          <img className="mascot pixel" src={mascotUrl} alt="" width={112} height={112} />
          <h3>{t('insights.emptyTitle')}</h3>
          {hasSources === false ? (
            <>
              <p>{t('insights.emptyNoSource')}</p>
              <button className="btn primary" onClick={() => onNavigate('sources')}>
                <Icon name="mail" /> {t('common.connectEmail')}
              </button>
            </>
          ) : (
            <p>{t('insights.emptyHasSource')}</p>
          )}
        </div>
      )}
      {push.length > 0 && <Section title={t('insights.now')} now items={push} {...handlers} />}
      {digest.length > 0 && <Section title={t('insights.digest')} items={digest} {...handlers} />}
    </div>
  );
}

function Section({
  title,
  items,
  busy,
  respond,
  now,
  discuss,
  answer,
  later,
  projects,
}: {
  title: string;
  items: InsightView[];
  busy: string | null;
  respond: (i: InsightView, r: 'accept' | 'reject' | 'mute', projectId?: string) => void;
  projects: ProjectView[];
  now?: boolean;
  discuss: (insightId: string, text: string) => void;
  answer: (i: InsightView, text: string) => void;
  later: (i: InsightView, at: number) => void;
}) {
  return (
    <section aria-label={title}>
      <h2 className="section-title">
        {title} <span className="count">· {items.length}</span>
      </h2>
      <div className="cards">
        {items.map((i) => {
          const k = kindOf(i.signalKind);
          const isBusy = busy === i.id;
          return (
            <article key={i.id} className={`card insight ${k.tone}${now ? ' now' : ''}`}>
              <div className="card-top">
                <span className="chip">
                  <Icon name={k.icon} size={14} />
                  {k.label}
                </span>
                <span className="muted small">{timeAgo(i.createdAt)}</span>
              </div>
              <h3>{i.title}</h3>
              <p>{i.summary}</p>
              {i.evidence.length > 0 && (
                <ul className="evidence" aria-label={t('insights.evidence')}>
                  {i.evidence.map((e) => (
                    <li key={e.observationId}>
                      <Icon name="mail" size={14} />
                      <span>
                        <b>{e.subject}</b> — {e.from ?? t('insights.unknownSender')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {i.signalKind === 'question' && <AnswerBox disabled={isBusy} onAnswer={(text) => answer(i, text)} />}
              <div className="actions">
                {i.signalKind !== 'question' && (
                  <button className="btn primary" disabled={isBusy} onClick={() => respond(i, 'accept')}>
                    <Icon name={i.action?.kind === 'remind' ? 'clock' : i.action?.kind === 'follow' ? 'eye' : i.action?.kind === 'project' ? 'list' : 'check'} />
                    {i.action ? t('insights.yesAction', { action: i.action.label.toLocaleLowerCase(getLocale()) }) : t('insights.ok')}
                  </button>
                )}
                <button className="btn ghost" disabled={isBusy} onClick={() => discuss(i.id, t('insights.discussSeed'))}>
                  <Icon name="chat" size={16} /> {t('insights.discuss')}
                </button>
                {/* A request that is really a change in a project (e.g. the CRM): do it there instead. */}
                {i.signalKind !== 'reminder' && i.action?.kind !== 'project' && i.action?.kind !== 'rule' && (
                  <ProjectMenu projects={projects} disabled={isBusy} onPick={(p) => respond(i, 'accept', p.id)} />
                )}
                <LaterMenu disabled={isBusy} onPick={(at) => later(i, at)} />
                {/* A reminder the user asked for has nothing to reject or mute. */}
                {i.signalKind !== 'reminder' && (
                  <>
                    <button className="btn ghost" disabled={isBusy} onClick={() => respond(i, 'reject')}>
                      {t('insights.no')}
                    </button>
                    <span className="spacer" />
                    <button className="btn quiet small-btn" disabled={isBusy} onClick={() => respond(i, 'mute')}>
                      <Icon name="bellOff" size={16} />
                      {t('insights.mute')}
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** Nabu asked something only the user knows; the answer goes back into its thinking. */
function AnswerBox({ disabled, onAnswer }: { disabled: boolean; onAnswer: (text: string) => void }) {
  const [text, setText] = useState('');
  const send = () => text.trim() && onAnswer(text.trim());
  return (
    <form
      className="answer-box"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        aria-label={t('insights.answerLabel')}
        placeholder={t('insights.answerPlaceholder')}
        value={text}
        rows={2}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      <button className="btn primary" type="submit" disabled={disabled || !text.trim()}>
        <Icon name="reply" size={16} /> {t('insights.answerSend')}
      </button>
    </form>
  );
}

/** Put the card away until a time; it comes back as a reminder card. */
function LaterMenu({ disabled, onPick }: { disabled: boolean; onPick: (at: number) => void }) {
  const [open, setOpen] = useState(false);
  const at = (h: number, dayOffset = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(h, 0, 0, 0);
    return d.getTime();
  };
  const evening = at(18) > Date.now() + 30 * 60_000 ? at(18) : at(18, 1);
  const options: [string, number][] = [
    [t('insights.later1h'), Date.now() + 3_600_000],
    [t('insights.laterEvening'), evening],
    [t('insights.laterTomorrow'), at(9, 1)],
  ];
  return (
    <div className="later" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button className="btn ghost" disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="clock" size={16} /> {t('insights.later')}
      </button>
      {open && (
        <div className="later-menu" role="menu">
          {options.map(([label, ts]) => (
            <button
              key={label}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onPick(ts);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
