import { useEffect, useState } from 'react';
import type { GoalView, TaskAttachment } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon } from '../Icon';
import { formatWhen, t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';
import { AttachmentChips } from './Tasks';
import { ChatPicker } from './Works';

type Chat = Extract<TaskAttachment, { kind: 'chat' }>;

export function useGoals(): GoalView[] {
  const [items, setItems] = useState<GoalView[]>([]);
  useEffect(() => {
    const load = () => rpc.call('goals.list', {}).then(setItems).catch(() => undefined);
    void load();
    return rpc.onEvent((e) => {
      if (e.type === 'goal.updated') void load();
    });
  }, []);
  return items;
}

/** "Hedeflerim" on Karar aldıklarım: goals the user set and the checks Nabu runs after its work. */
export function GoalsSection() {
  const goals = useGoals();
  const [adding, setAdding] = useState(false);
  const open = goals.filter((g) => g.status === 'active' || g.status === 'stuck');
  return (
    <section className="goals-section" aria-label={t('goals.title')}>
      <div className="section-head">
        <div>
          <h2 className="section-title">
            {t('goals.title')} <span className="count">· {open.length}</span>
          </h2>
          <p className="muted small">{t('goals.lead')}</p>
        </div>
        {!adding && (
          <button className="btn ghost" onClick={() => setAdding(true)}>
            <Icon name="plus" /> {t('goals.add')}
          </button>
        )}
      </div>
      {adding && <AddGoal onDone={() => setAdding(false)} />}
      <div className="goals">
        {goals.map((g) => (
          <GoalCard key={g.id} g={g} />
        ))}
        {goals.length === 0 && !adding && <p className="muted small">{t('goals.empty')}</p>}
      </div>
    </section>
  );
}

const STATUS_CLASS: Record<GoalView['status'], string> = { active: 's-running', stuck: 's-failed', done: 's-succeeded', dropped: 's-cancelled' };

export function GoalCard({ g }: { g: GoalView }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const live = g.status === 'active' || g.status === 'stuck';
  return (
    <article className={`card goal g-${g.status}`}>
      <div className="card-top">
        <span className="chip">
          <Icon name={g.kind === 'verify' ? 'search' : 'star'} size={14} /> {g.kind === 'verify' ? t('goals.kind.verify') : t('goals.kind.user')}
        </span>
        <span className={`status ${STATUS_CLASS[g.status]}`}>{t(`goals.status.${g.status}` as MessageKey)}</span>
      </div>
      <h3>{g.title}</h3>
      {g.assessment ? <p>{g.assessment}</p> : <p className="muted small">{live ? t('goals.notYet') : ''}</p>}
      <p className="muted small">
        {g.lastCheckedAt ? t('goals.checked', { when: timeAgo(g.lastCheckedAt) }) : t('goals.neverChecked')}
        {g.dueAt ? ` · ${t('goals.due', { when: formatWhen(g.dueAt) })}` : ''}
      </p>
      {g.conversations.length > 0 && <AttachmentChips items={g.conversations} />}
      {open && (
        <ol className="goal-steps">
          {g.steps.map((s, i) => (
            <li key={i}>
              <b>{t(`goals.stage.${s.stage}` as MessageKey)}</b>
              {s.detail && <span> {s.detail}</span>}
              <span className="muted small"> · {timeAgo(s.at)}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="actions">
        {live && (
          <button className="btn ghost small-btn" disabled={busy} onClick={() => act(() => rpc.call('goals.check', { id: g.id }))}>
            <Icon name="refresh" size={14} /> {t('goals.checkNow')}
          </button>
        )}
        <button className="btn quiet small-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('goals.hideSteps') : t('goals.showSteps', { n: g.steps.length })}
        </button>
        <span className="spacer" />
        {live ? (
          <>
            <button className="btn ghost small-btn" disabled={busy} onClick={() => act(() => rpc.call('goals.setStatus', { id: g.id, status: 'done' }))}>
              <Icon name="check" size={14} /> {t('goals.markDone')}
            </button>
            <button className="btn quiet small-btn" disabled={busy} onClick={() => act(() => rpc.call('goals.setStatus', { id: g.id, status: 'dropped' }))}>
              {t('goals.drop')}
            </button>
          </>
        ) : (
          <button className="btn quiet small-btn" disabled={busy} onClick={() => act(() => rpc.call('goals.setStatus', { id: g.id, status: 'active' }))}>
            {t('goals.reopen')}
          </button>
        )}
      </div>
    </article>
  );
}

function AddGoal({ onDone }: { onDone: () => void }) {
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [due, setDue] = useState('');
  const [chats, setChats] = useState<Chat[]>([]);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await rpc.call('goals.create', { title, detail, dueAt: due ? new Date(`${due}T18:00`).getTime() : null, conversations: chats });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card add-project"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        <span>{t('goals.what')}</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('goals.whatPlaceholder')} required />
      </label>
      <label>
        <span>{t('goals.detail')}</span>
        <textarea rows={2} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder={t('goals.detailPlaceholder')} />
      </label>
      <label>
        <span>{t('goals.dueLabel')}</span>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>
      <div>
        <span className="field-label">{t('goals.conversations')}</span>
        <p className="muted small">{t('goals.conversationsHint')}</p>
        {chats.length > 0 && <AttachmentChips items={chats} onRemove={(i) => setChats((xs) => xs.filter((_, j) => j !== i))} />}
        <button type="button" className="btn ghost small-btn" aria-expanded={picking} onClick={() => setPicking(!picking)}>
          <Icon name="chat" size={14} /> {t('works.addChat')}
        </button>
        {picking && (
          <ChatPicker
            onPick={(a) => {
              if (a.kind === 'chat' && !chats.some((c) => c.sourceId === a.sourceId && c.threadKey === a.threadKey)) setChats([...chats, a]);
              setPicking(false);
            }}
          />
        )}
      </div>
      {error && (
        <div className="error" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
      <div className="actions">
        <button className="btn primary" type="submit" disabled={busy || !title.trim()}>
          <Icon name="check" /> {t('goals.save')}
        </button>
        <button className="btn ghost" type="button" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
