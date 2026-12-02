import { useEffect, useRef, useState } from 'react';
import type { ApprovalView, DraftView, TaskAttachment, TaskStepView, TaskView } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon, type IconName } from '../Icon';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';
import { Markdown } from '../Markdown';
import { ProjectMenu, useProjects } from './Projects';

const statusLabel = (s: TaskView['status']) => t(`task.${s}` as MessageKey);
const KNOWN_TOOLS = new Set([
  'web_search', 'open_page', 'read_email', 'save_draft', 'model', 'list_files', 'read_file', 'search_files', 'write_file',
  'git_status', 'git_diff', 'git_log', 'git_commit', 'request_push', 'read_conversation', 'auto_send',
]);
const toolLabel = (name: string) => (KNOWN_TOOLS.has(name) ? t(`step.${name}` as MessageKey) : name);
const TOOL_ICON: Record<string, IconName> = {
  web_search: 'search', open_page: 'globe', read_email: 'mail', save_draft: 'file', list_files: 'list', read_file: 'file',
  search_files: 'search', write_file: 'file', git_status: 'list', git_diff: 'list', git_log: 'list', git_commit: 'check',
  request_push: 'arrowRight', read_conversation: 'chat', model: 'spark', auto_send: 'alert',
};

/** Which bucket of the list a task sits in. */
function groupOf(x: TaskView): 'you' | 'busy' | 'done' | 'failed' {
  if (x.approvals.some((a) => a.status === 'waiting')) return 'you';
  if (x.status === 'succeeded' && x.drafts.length > 0 && x.outcome === null) return 'you';
  if (x.status === 'running' || x.status === 'queued') return 'busy';
  if (x.status === 'failed' || x.status === 'cancelled') return 'failed';
  return 'done';
}
const GROUPS = ['you', 'busy', 'done', 'failed'] as const;

/** One short line for a step: what tool ran and on what (a path, a query, a commit message). */
function stepSummary(s: TaskStepView): string {
  let input: Record<string, unknown> = {};
  try {
    input = JSON.parse(s.content) as Record<string, unknown>;
  } catch {
    return s.content;
  }
  const pick = (...keys: string[]) => keys.map((k) => input[k]).find((v) => typeof v === 'string' && v) as string | undefined;
  const v = pick('path', 'query', 'url', 'message', 'subject', 'body', 'observationId', 'name') ?? '';
  return v.replace(/\s+/g, ' ').slice(0, 140);
}

export function TasksPage({ focusId }: { focusId: string | null }) {
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [selected, setSelected] = useState<string | null>(focusId);
  const [detail, setDetail] = useState<TaskView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selectedRef = useRef(selected);
  const projects = useProjects();

  const loadList = () =>
    rpc.call('tasks.list').then((xs) => {
      setTasks(xs);
      // Open the most pressing job by default, so the page never starts empty.
      if (!selectedRef.current && xs.length) setSelected((xs.find((x) => groupOf(x) === 'you') ?? xs[0]!).id);
    });
  const loadDetail = (id: string) => rpc.call('tasks.get', { id }).then(setDetail);

  useEffect(() => {
    void loadList();
    return rpc.onEvent((e) => {
      if (e.type === 'task.updated') {
        void loadList();
        if (e.task.id === selectedRef.current) void loadDetail(e.task.id);
      }
      if (e.type === 'task.step' && e.taskId === selectedRef.current) {
        setDetail((d) => (d && d.id === e.taskId ? { ...d, steps: [...(d.steps ?? []), e.step] } : d));
      }
    });
  }, []);

  useEffect(() => {
    selectedRef.current = selected;
    if (selected) void loadDetail(selected);
    else setDetail(null);
  }, [selected]);

  useEffect(() => {
    if (focusId) setSelected(focusId);
  }, [focusId]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const answer = (a: ApprovalView, approve: boolean) =>
    run(async () => detail && setDetail(await rpc.call('tasks.approve', { taskId: detail.id, approvalId: a.id, approve })));

  const grouped = GROUPS.map((g) => ({ g, items: tasks.filter((x) => groupOf(x) === g) })).filter((x) => x.items.length);
  const hasWork = detail?.attachments.some((a) => a.kind !== 'chat');

  return (
    <div className={selected ? 'works-body has-detail' : 'works-body'}>
      <nav className="works-list" aria-label={t('tasks.list')}>
        {grouped.map(({ g, items }) => (
          <section key={g} aria-label={t(`works.group.${g}` as MessageKey)}>
            <h3 className={`group-title g-${g}`}>
              {t(`works.group.${g}` as MessageKey)} <span className="count">{items.length}</span>
            </h3>
            <ul>
              {items.map((x) => (
                <li key={x.id}>
                  <button className={x.id === selected ? 'work-item active' : 'work-item'} aria-current={x.id === selected ? 'true' : undefined} onClick={() => setSelected(x.id)}>
                    <span className={`dot d-${g}`} aria-hidden />
                    <span className="work-title">{x.title}</span>
                    <span className="work-meta">
                      <Icon name={x.ruleId ? 'refresh' : x.insightId ? 'spark' : 'chat'} size={12} />
                      {x.ruleId ? t('rules.fromRule') : x.insightId ? t('tasks.fromSuggestion') : t('tasks.yourRequest')} · {timeAgo(x.createdAt)}
                      {x.attachments.some((a) => a.kind !== 'chat') && (
                        <>
                          {' · '}
                          <Icon name="list" size={12} />
                        </>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {tasks.length === 0 && <p className="muted small pad">{t('tasks.empty')}</p>}
      </nav>

      <article className="work-detail" aria-live="polite">
        {!detail && (
          <div className="empty">
            <div className="empty-mark">
              <Icon name="list" size={24} />
            </div>
            <p>{t('tasks.pick')}</p>
          </div>
        )}
        {detail && (
          <>
            <button className="btn ghost small-btn mobile-only mobile-back" onClick={() => setSelected(null)}>
              <Icon name="arrowRight" size={14} className="flip-back" /> {t('tasks.list')}
            </button>
            <header className="work-head">
              <div className="work-head-meta">
                <span className={`status s-${detail.status}`}>{statusLabel(detail.status)}</span>
                {detail.outcome && <span className={`status o-${detail.outcome}`}>{t(`outcome.${detail.outcome}` as MessageKey)}</span>}
                <span className="muted small">
                  {detail.ruleId ? t('rules.fromRule') : detail.insightId ? t('tasks.fromSuggestion') : t('tasks.yourRequest')} · {timeAgo(detail.createdAt)}
                </span>
                <span className="spacer" />
                {detail.insightId && !hasWork && detail.status !== 'running' && detail.status !== 'queued' && (
                  <ProjectMenu
                    projects={projects}
                    label={t('projects.redoIn')}
                    onPick={(p) => run(async () => setSelected((await rpc.call('tasks.withProject', { id: detail.id, projectId: p.id })).id))}
                  />
                )}
                {(detail.status === 'failed' || detail.status === 'cancelled') && (
                  <button className="btn ghost small-btn" onClick={() => run(async () => setSelected((await rpc.call('tasks.retry', { id: detail.id })).id))}>
                    <Icon name="refresh" size={14} /> {t('tasks.retry')}
                  </button>
                )}
                {(detail.status === 'running' || detail.status === 'queued') && (
                  <button className="btn ghost small-btn" onClick={() => run(() => rpc.call('tasks.cancel', { id: detail.id }))}>
                    <Icon name="stop" size={14} /> {t('tasks.stop')}
                  </button>
                )}
              </div>
              <h2 className="work-name">{detail.title}</h2>
              {detail.attachments.length > 0 && <AttachmentChips items={detail.attachments} />}
              {detail.insightId || detail.ruleId ? (
                <details className="work-instruction">
                  <summary>{t('works.showInstruction')}</summary>
                  <Markdown text={detail.instruction} />
                </details>
              ) : (
                <p className="work-request">{detail.instruction}</p>
              )}
            </header>

            {error && (
              <div className="error" role="alert">
                <Icon name="alert" /> {error}
              </div>
            )}

            {detail.approvals.length > 0 && (
              <section className="approvals" aria-label={t('works.approvals')}>
                {detail.approvals.map((a) => (
                  <article key={a.id} className={`approval ap-${a.status}`}>
                    <div className="approval-head">
                      <Icon name={a.status === 'done' ? 'check' : a.status === 'failed' ? 'alert' : 'arrowRight'} size={16} />
                      <b>{t('works.pushTitle', { branch: a.branch })}</b>
                      <span className="muted small">{a.repo}</span>
                      <span className={`status s-${a.status === 'done' ? 'succeeded' : a.status === 'failed' || a.status === 'rejected' ? 'failed' : 'queued'}`}>
                        {t(`works.ap.${a.status}` as MessageKey)}
                      </span>
                    </div>
                    <pre className="approval-summary">{a.summary}</pre>
                    {a.output && <pre className="approval-output">{a.output}</pre>}
                    {a.status === 'waiting' && (
                      <div className="actions">
                        <button className="btn primary" onClick={() => answer(a, true)}>
                          <Icon name="check" /> {t('works.approvePush')}
                        </button>
                        <button className="btn ghost" onClick={() => answer(a, false)}>
                          {t('works.rejectPush')}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </section>
            )}

            {detail.drafts.length > 0 && (
              <section className="drafts" aria-label={t('tasks.drafts')}>
                <h3 className="block-title">
                  <Icon name="chat" size={16} /> {t('tasks.drafts')}
                </h3>
                {detail.drafts.map((d, i) => (
                  <DraftCard key={`${detail.id}-${i}-${detail.outcome ?? ''}`} d={d} task={i === 0 ? detail : undefined} />
                ))}
              </section>
            )}

            {detail.result && (
              <section className="result" aria-label={t('tasks.result')}>
                <h3 className="block-title">
                  <Icon name="check" size={16} /> {t('tasks.result')}
                </h3>
                <Markdown text={detail.result} />
              </section>
            )}
            {detail.error && (
              <div className="error" role="alert">
                <Icon name="alert" /> {detail.error}
              </div>
            )}

            <Steps steps={detail.steps ?? []} running={detail.status === 'running'} />
          </>
        )}
      </article>
    </div>
  );
}

/** How the job was done: tool calls as one line each, thinking and raw results tucked away. */
function Steps({ steps, running }: { steps: TaskStepView[]; running: boolean }) {
  const shown = steps.filter((s) => s.kind !== 'tool_result' || /"error"/.test(s.content));
  if (!shown.length) return null;
  return (
    <details className="work-steps" open={running}>
      <summary>
        {t('works.howDone')} <span className="count">· {shown.length}</span>
      </summary>
      <ol>
        {shown.map((s) => (
          <li key={s.idx} className={`wstep k-${s.kind}`}>
            <Icon name={(s.name && TOOL_ICON[s.name]) || (s.kind === 'reasoning' ? 'spark' : s.kind === 'error' ? 'alert' : 'dot')} size={14} />
            {s.kind === 'reasoning' ? (
              <details className="thought">
                <summary>{t('chat.thought')}</summary>
                <div className="thought-body">{s.content}</div>
              </details>
            ) : s.kind === 'tool_call' ? (
              <span>
                <b>{toolLabel(s.name ?? '')}</b> <span className="muted">{stepSummary(s)}</span>
              </span>
            ) : s.kind === 'text' && s.name === 'model' ? (
              <span className="muted small">
                {t('step.model')}: {s.content}
              </span>
            ) : (
              <span className={s.kind === 'error' ? 'danger-text' : ''}>{s.content.slice(0, 600)}</span>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * A prepared message: editable, copyable, and openable in WhatsApp or the mail app. Never sent by Nabu.
 * With its task, it also closes the loop: "did you send it?", "change something", "drop it".
 */
export function DraftCard({ d, task }: { d: DraftView; task?: TaskView }) {
  const [body, setBody] = useState(d.body);
  const [copied, setCopied] = useState(false);
  const [asked, setAsked] = useState(false);
  const [changing, setChanging] = useState(false);
  const [change, setChange] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = !!task && task.outcome === null;
  // Nabu sends it itself when the user presses Send (or on its own in an autonomous conversation).
  const canSend = open && !!d.channel;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!task?.autoSendAt) return;
    const id = setInterval(() => setTick((n) => n + 1), 10_000);
    return () => clearInterval(id);
  }, [task?.autoSendAt]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    await navigator.clipboard.writeText(d.channel === 'email' && d.subject ? `${d.subject}\n\n${body}` : body);
    setCopied(true);
    setAsked(true);
    setTimeout(() => setCopied(false), 1500);
  };
  // A person's number opens their chat; a group has no link, so WhatsApp opens with the text and the user picks the chat.
  const waLink =
    d.channel === 'whatsapp'
      ? d.address
        ? `https://wa.me/${d.address}?text=${encodeURIComponent(body)}`
        : `whatsapp://send?text=${encodeURIComponent(body)}`
      : null;
  const mailLink =
    d.channel === 'email' && d.address
      ? `mailto:${encodeURIComponent(d.address)}?subject=${encodeURIComponent(d.subject.startsWith('Re:') ? d.subject : `Re: ${d.subject}`)}&body=${encodeURIComponent(body)}`
      : null;
  return (
    <article className="draft">
      <div className="draft-meta">
        <span>
          <b>{t('drafts.to')}:</b> {d.to}
        </span>
        {d.channel !== 'whatsapp' && d.subject && (
          <span>
            <b>{t('drafts.subject')}:</b> {d.subject}
          </span>
        )}
      </div>
      <textarea
        value={body}
        readOnly={!!task && !open}
        onChange={(e) => setBody(e.target.value)}
        rows={Math.min(12, Math.max(3, body.split('\n').length + 1))}
      />
      {task && task.outcome && (
        <p className={`outcome o-${task.outcome}`}>
          <Icon name={task.outcome === 'dismissed' ? 'x' : 'check'} size={14} /> {t(`outcome.${task.outcome}` as MessageKey)}
        </p>
      )}
      {open && task!.autoSendAt && (
        <div className="auto-send" role="status">
          <Icon name="clock" size={14} />
          <span>{t('send.autoIn', { min: Math.max(1, Math.ceil((task!.autoSendAt - Date.now()) / 60_000)) })}</span>
          <button className="btn ghost small-btn" disabled={busy} onClick={() => run(() => rpc.call('tasks.cancelAutoSend', { id: task!.id }))}>
            <Icon name="stop" size={14} /> {t('send.stop')}
          </button>
        </div>
      )}
      {(!task || open) && (
        <div className="actions">
          {canSend && (
            <button className="btn primary small-btn" disabled={busy || !body.trim()} onClick={() => run(() => rpc.call('tasks.send', { id: task!.id, text: body }))}>
              <Icon name="arrowRight" size={14} /> {d.channel === 'email' ? t('send.email') : t('send.whatsapp')}
            </button>
          )}
          {waLink && (
            <a className={`btn ${canSend ? 'ghost' : 'primary'} small-btn`} href={waLink} target="_blank" rel="noreferrer" onClick={() => setAsked(true)}>
              <Icon name="chat" size={14} /> {d.address ? t('drafts.openWhatsApp') : t('drafts.openWhatsAppPick')}
            </a>
          )}
          {mailLink && (
            <a className={`btn ${canSend ? 'ghost' : 'primary'} small-btn`} href={mailLink} target="_blank" rel="noreferrer" onClick={() => setAsked(true)}>
              <Icon name="mail" size={14} /> {t('drafts.openEmail')}
            </a>
          )}
          <button className="btn ghost small-btn" onClick={copy}>
            <Icon name={copied ? 'check' : 'file'} size={14} /> {copied ? t('drafts.copied') : t('drafts.copy')}
          </button>
          {open && (
            <>
              <button className="btn ghost small-btn" disabled={busy} aria-expanded={changing} onClick={() => setChanging(!changing)}>
                <Icon name="refresh" size={14} /> {t('drafts.change')}
              </button>
              <span className="spacer" />
              <button className="btn quiet small-btn" disabled={busy} onClick={() => run(() => rpc.call('tasks.outcome', { id: task!.id, outcome: 'dismissed' }))}>
                <Icon name="x" size={14} /> {t('drafts.dismiss')}
              </button>
            </>
          )}
        </div>
      )}
      {open && asked && (
        <div className="sent-ask" role="group" aria-label={t('drafts.sentQ')}>
          <span>{t('drafts.sentQ')}</span>
          <button
            className="btn primary small-btn"
            disabled={busy}
            onClick={() => run(() => rpc.call('tasks.outcome', { id: task!.id, outcome: 'sent', sentText: body }))}
          >
            <Icon name="check" size={14} /> {t('drafts.sentYes')}
          </button>
          <button className="btn ghost small-btn" disabled={busy} onClick={() => setAsked(false)}>
            {t('drafts.notYet')}
          </button>
        </div>
      )}
      {open && changing && (
        <form
          className="change-box"
          onSubmit={(e) => {
            e.preventDefault();
            if (change.trim()) void run(() => rpc.call('tasks.revise', { id: task!.id, feedback: change.trim() }));
          }}
        >
          <input
            aria-label={t('drafts.change')}
            placeholder={t('drafts.changePlaceholder')}
            value={change}
            onChange={(e) => setChange(e.target.value)}
            autoFocus
          />
          <button className="btn primary small-btn" type="submit" disabled={busy || !change.trim()}>
            {t('drafts.changeSend')}
          </button>
        </form>
      )}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/** What a task works with: conversations, folders and repositories. */
export function AttachmentChips({ items, onRemove }: { items: TaskAttachment[]; onRemove?: (i: number) => void }) {
  return (
    <ul className="att-chips" aria-label={t('works.attached')}>
      {items.map((a, i) => (
        <li key={i} className={`att-chip att-${a.kind}`}>
          <Icon name={a.kind === 'chat' ? (a.sourceKind === 'whatsapp' ? 'chat' : 'mail') : a.kind === 'repo' ? 'list' : 'file'} size={14} />
          <span className="att-kind">{t(`works.kind.${a.kind}` as MessageKey)}</span>
          <span className="att-name" title={a.kind === 'chat' ? a.name : a.path}>
            {a.kind === 'chat' ? a.name : a.path.split(/[\/]/).filter(Boolean).at(-1) ?? a.path}
          </span>
          {onRemove && (
            <button className="icon-btn" aria-label={t('works.remove')} title={t('works.remove')} onClick={() => onRemove(i)}>
              <Icon name="x" size={13} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
