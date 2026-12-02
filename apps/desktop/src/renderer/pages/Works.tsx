import { useEffect, useRef, useState } from 'react';
import type { ConversationRef, RuleView, TaskAttachment } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon } from '../Icon';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';
import { AttachmentChips, TasksPage } from './Tasks';
import { ProjectMenu, useProjects } from './Projects';

/**
 * İşler: give Nabu a job and what it may work with — conversations to read, folders to edit,
 * git repositories to change and commit in (a push waits for approval) — and follow every job.
 */
export function WorksPage({ focusTask }: { focusTask: string | null }) {
  const [focus, setFocus] = useState<string | null>(focusTask);
  const [tab, setTab] = useState<'jobs' | 'rules'>('jobs');
  const [composing, setComposing] = useState(false);
  const [ruleCount, setRuleCount] = useState(0);
  useEffect(() => setFocus(focusTask), [focusTask]);
  useEffect(() => {
    const load = () => rpc.call('rules.list').then((r) => setRuleCount(r.length)).catch(() => undefined);
    void load();
    return rpc.onEvent((e) => {
      if (e.type === 'rule.updated') void load();
    });
  }, []);

  return (
    <div className="page works">
      <header className="page-head works-head">
        <div>
          <h1>{t('nav.works')}</h1>
          <p className="muted">{t('works.lead')}</p>
        </div>
        <div className="head-actions">
          <div className="segmented" role="tablist" aria-label={t('nav.works')}>
            <button role="tab" aria-selected={tab === 'jobs'} className={tab === 'jobs' ? 'on' : ''} onClick={() => setTab('jobs')}>
              <Icon name="list" size={14} /> {t('works.tabJobs')}
            </button>
            <button role="tab" aria-selected={tab === 'rules'} className={tab === 'rules' ? 'on' : ''} onClick={() => setTab('rules')}>
              <Icon name="refresh" size={14} /> {t('rules.title')} {ruleCount > 0 && <span className="count">{ruleCount}</span>}
            </button>
          </div>
          {!composing && (
            <button className="btn primary" onClick={() => setComposing(true)}>
              <Icon name="plus" /> {t('works.new')}
            </button>
          )}
        </div>
      </header>
      {composing && (
        <Composer
          onClose={() => setComposing(false)}
          onCreated={(id) => {
            setComposing(false);
            setTab('jobs');
            setFocus(id);
          }}
          onRule={() => {
            setComposing(false);
            setTab('rules');
          }}
        />
      )}
      {tab === 'jobs' ? <TasksPage focusId={focus} /> : <RuleList />}
    </div>
  );
}

type Picker = null | 'chat' | 'folder';

function Composer({ onCreated, onClose, onRule }: { onCreated: (id: string) => void; onClose: () => void; onRule: () => void }) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<TaskAttachment[]>([]);
  const [picker, setPicker] = useState<Picker>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'once' | 'rule'>('once');
  const [ruleName, setRuleName] = useState('');
  const [triggerIdx, setTriggerIdx] = useState(0);
  const [match, setMatch] = useState<RuleView['match']>('requests');
  const [keyword, setKeyword] = useState('');
  const [approval, setApproval] = useState<RuleView['approval']>('ask');
  const projects = useProjects();
  const chats = attachments.filter((a): a is Extract<TaskAttachment, { kind: 'chat' }> => a.kind === 'chat');
  const trigger = chats[Math.min(triggerIdx, chats.length - 1)];
  const ruleReady = !!trigger && !!text.trim() && (match !== 'keyword' || !!keyword.trim());

  const add = (a: TaskAttachment) => {
    setAttachments((xs) =>
      xs.some((x) => (x.kind === 'chat' && a.kind === 'chat' ? x.sourceId === a.sourceId && x.threadKey === a.threadKey : x.kind !== 'chat' && a.kind !== 'chat' && x.path === a.path))
        ? xs
        : [...xs, a],
    );
    setPicker(null);
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    if (mode === 'rule' && !ruleReady) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'rule') {
        await rpc.call('rules.create', {
          name: ruleName.trim() || text.trim().split(/\s+/).slice(0, 6).join(' '),
          instruction: text.trim(),
          trigger: trigger!,
          match,
          keyword: match === 'keyword' ? keyword.trim() : null,
          approval,
          attachments: attachments.filter((a) => a !== trigger),
        });
        setText('');
        setAttachments([]);
        setRuleName('');
        setKeyword('');
        onRule();
        return;
      }
      const task = await rpc.call('tasks.ask', { instruction: text.trim(), attachments });
      setText('');
      setAttachments([]);
      onCreated(task.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const hasFiles = attachments.some((a) => a.kind !== 'chat');

  return (
    <section className="card composer" aria-label={t('tasks.askLabel')}>
      <div className="composer-top">
        <label htmlFor="work-input" className="composer-label">
          {mode === 'rule' ? t('rules.instructionLabel') : t('tasks.askLabel')}
        </label>
        <div className="segmented" role="radiogroup" aria-label={t('rules.mode')}>
          <button role="radio" aria-checked={mode === 'once'} className={mode === 'once' ? 'on' : ''} onClick={() => setMode('once')}>
            {t('rules.once')}
          </button>
          <button role="radio" aria-checked={mode === 'rule'} className={mode === 'rule' ? 'on' : ''} onClick={() => setMode('rule')}>
            <Icon name="refresh" size={14} /> {t('rules.standing')}
          </button>
        </div>
        <button className="icon-btn" aria-label={t('common.cancel')} title={t('common.cancel')} onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <textarea
        id="work-input"
        placeholder={mode === 'rule' ? t('rules.placeholder') : t('works.placeholder')}
        value={text}
        rows={4}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
        }}
      />
      {attachments.length > 0 && <AttachmentChips items={attachments} onRemove={(i) => setAttachments((xs) => xs.filter((_, j) => j !== i))} />}
      {mode === 'rule' && (
        <div className="rule-form">
          <label>
            <span>{t('rules.name')}</span>
            <input type="text" value={ruleName} placeholder={t('rules.namePlaceholder')} onChange={(e) => setRuleName(e.target.value)} />
          </label>
          <label>
            <span>{t('rules.when')}</span>
            {chats.length === 0 ? (
              <span className="muted small rule-need">{t('rules.needChat')}</span>
            ) : (
              <select value={Math.min(triggerIdx, chats.length - 1)} onChange={(e) => setTriggerIdx(Number(e.target.value))}>
                {chats.map((c, i) => (
                  <option key={i} value={i}>
                    {t('rules.whenChat', { chat: c.name })}
                  </option>
                ))}
              </select>
            )}
          </label>
          <label>
            <span>{t('rules.match')}</span>
            <select value={match} onChange={(e) => setMatch(e.target.value as RuleView['match'])}>
              <option value="requests">{t('rules.match.requests')}</option>
              <option value="all">{t('rules.match.all')}</option>
              <option value="keyword">{t('rules.match.keyword')}</option>
            </select>
          </label>
          {match === 'keyword' && (
            <label>
              <span>{t('rules.keyword')}</span>
              <input type="text" value={keyword} onChange={(e) => setKeyword(e.target.value)} />
            </label>
          )}
          <fieldset className="rule-approval">
            <legend>{t('rules.before')}</legend>
            <label>
              <input type="radio" name="rule-approval" checked={approval === 'ask'} onChange={() => setApproval('ask')} /> {t('rules.ask')}
            </label>
            <label>
              <input type="radio" name="rule-approval" checked={approval === 'auto'} onChange={() => setApproval('auto')} /> {t('rules.auto')}
            </label>
            {approval === 'auto' && <p className="muted small">{t('rules.autoNote')}</p>}
          </fieldset>
        </div>
      )}
      <div className="composer-row">
        <span className="composer-add">{t('works.addSource')}</span>
        <button className={picker === 'chat' ? 'btn ghost small-btn active' : 'btn ghost small-btn'} aria-expanded={picker === 'chat'} onClick={() => setPicker(picker === 'chat' ? null : 'chat')}>
          <Icon name="chat" size={15} /> {t('works.addChat')}
        </button>
        <button className={picker === 'folder' ? 'btn ghost small-btn active' : 'btn ghost small-btn'} aria-expanded={picker === 'folder'} onClick={() => setPicker(picker === 'folder' ? null : 'folder')}>
          <Icon name="file" size={15} /> {t('works.addFolder')}
        </button>
        <ProjectMenu
          projects={projects}
          label={t('projects.title')}
          onPick={(p) => add({ kind: p.isRepo ? 'repo' : 'folder', path: p.path })}
        />
        <span className="spacer" />
        <span className="hint">{t('tasks.askHint')}</span>
        <button className="btn primary" onClick={submit} disabled={!text.trim() || busy || (mode === 'rule' && !ruleReady)} aria-busy={busy}>
          <Icon name={mode === 'rule' ? 'check' : 'arrowRight'} /> {mode === 'rule' ? t('rules.save') : t('tasks.do')}
        </button>
      </div>
      {picker === 'chat' && <ChatPicker onPick={add} />}
      {picker === 'folder' && <FolderPicker onPick={add} />}
      {hasFiles && (
        <p className="privacy">
          <Icon name="lock" size={15} /> {t('works.safety')}
        </p>
      )}
      {error && (
        <div className="error" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
    </section>
  );
}

export function ChatPicker({ onPick }: { onPick: (a: TaskAttachment) => void }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<ConversationRef[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void rpc.call('tasks.conversations', { query: q }).then(setItems).catch(() => setItems([]));
    }, 200);
    return () => clearTimeout(timer.current);
  }, [q]);
  return (
    <div className="picker">
      <input autoFocus type="search" placeholder={t('works.searchChat')} aria-label={t('works.searchChat')} value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="picker-list">
        {items === null && <li className="muted small pad">{t('common.loading')}</li>}
        {items?.length === 0 && <li className="muted small pad">{t('works.noChat')}</li>}
        {items?.map((c) => (
          <li key={`${c.sourceId}|${c.threadKey}`}>
            <button onClick={() => onPick({ kind: 'chat', sourceId: c.sourceId, threadKey: c.threadKey, name: c.name, sourceKind: c.sourceKind })}>
              <Icon name={c.sourceKind === 'whatsapp' ? 'chat' : 'mail'} size={15} />
              <span className="picker-name">{c.name}</span>
              <span className="muted small">
                {t('works.messages', { n: c.messages })} · {timeAgo(c.lastAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FolderPicker({ onPick }: { onPick: (a: TaskAttachment) => void }) {
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const native = typeof window.nabu?.pickFolder === 'function';

  const check = async (p: string) => {
    setError(null);
    try {
      const r = await rpc.call('tasks.checkPath', { path: p.trim() });
      if (!r.ok) return setError(t(r.error === 'not_absolute' ? 'works.err.absolute' : 'works.err.folder'));
      onPick({ kind: r.isRepo ? 'repo' : 'folder', path: p.trim() });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="picker">
      <div className="picker-row">
        {native && (
          <button
            className="btn ghost small-btn"
            onClick={async () => {
              const p = await window.nabu.pickFolder!();
              if (p) await check(p);
            }}
          >
            <Icon name="file" size={15} /> {t('works.browse')}
          </button>
        )}
        <input
          type="text"
          placeholder={t('works.pathPlaceholder')}
          aria-label={t('works.pathPlaceholder')}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void check(path);
          }}
        />
        <button className="btn ghost small-btn" disabled={!path.trim()} onClick={() => check(path)}>
          <Icon name="plus" size={15} /> {t('works.add')}
        </button>
      </div>
      <p className="muted small">{t('works.folderHint')}</p>
      {error && (
        <div className="error" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
    </div>
  );
}

/** Standing rules: what Nabu does on its own whenever a watched conversation gets something new. */
function RuleList() {
  const [rules, setRules] = useState<RuleView[]>([]);
  useEffect(() => {
    const load = () => rpc.call('rules.list').then(setRules).catch(() => undefined);
    void load();
    return rpc.onEvent((e) => {
      if (e.type === 'rule.updated') void load();
    });
  }, []);
  if (!rules.length)
    return (
      <div className="empty">
        <div className="empty-mark">
          <Icon name="refresh" size={24} />
        </div>
        <p>{t('rules.empty')}</p>
      </div>
    );
  return (
    <section aria-label={t('rules.title')}>
      <div className="rules">
        {rules.map((r) => (
          <article key={r.id} className={r.enabled ? 'card rule' : 'card rule off'}>
            <div className="card-top">
              <span className={r.enabled ? 'chip tone-ok' : 'chip tone-muted'}>
                <Icon name="refresh" size={14} /> {r.enabled ? t('rules.on') : t('rules.off')}
              </span>
              <span className="muted small">
                {r.lastRunAt ? t('rules.ran', { n: r.runs, when: timeAgo(r.lastRunAt) }) : t('rules.never')}
              </span>
            </div>
            <h3>{r.name}</h3>
            <p className="rule-line">
              <Icon name="chat" size={14} /> {t('rules.whenChat', { chat: r.trigger.name })} · {t(`rules.match.${r.match}` as MessageKey)}
              {r.keyword ? ` "${r.keyword}"` : ''} · {r.approval === 'ask' ? t('rules.ask') : t('rules.auto')}
            </p>
            <p className="rule-instruction">{r.instruction}</p>
            {r.attachments.length > 0 && <AttachmentChips items={r.attachments} />}
            <div className="actions">
              <button className="btn ghost small-btn" onClick={() => void rpc.call('rules.setEnabled', { id: r.id, enabled: !r.enabled })}>
                <Icon name={r.enabled ? 'stop' : 'refresh'} size={14} /> {r.enabled ? t('rules.pause') : t('rules.resume')}
              </button>
              <span className="spacer" />
              <button
                className="btn quiet small-btn"
                onClick={() => {
                  if (window.confirm(t('rules.deleteConfirm', { name: r.name }))) void rpc.call('rules.delete', { id: r.id });
                }}
              >
                <Icon name="trash" size={14} /> {t('common.delete')}
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
