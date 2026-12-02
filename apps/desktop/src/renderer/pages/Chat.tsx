import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessageView, ChatToolUse, ConversationView } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon, type IconName } from '../Icon';
import { RichText } from '../RichText';
import mascotUrl from '../assets/nabu-mascot.png';
import headUrl from '../assets/nabu-head.png';
import { seconds, t } from '../i18n';

const tr = t;
import type { MessageKey } from '../i18n/locales/en';

export interface ChatSeed {
  insightId: string | null;
  text: string;
  nonce: number;
}

const TOOL_ICON: Record<string, IconName> = {
  web_search: 'search',
  open_page: 'globe',
  search_emails: 'mail',
  read_email: 'mail',
  noticed_items: 'spark',
  save_draft: 'file',
  start_task: 'list',
  insight_decision: 'check',
  reminder_created: 'clock',
  reminder_needs_time: 'clock',
};

const SUGGESTIONS: MessageKey[] = ['chat.suggest1', 'chat.suggest2', 'chat.suggest3', 'chat.suggest4'];

export function ChatPage({ seed, onSeedUsed }: { seed: ChatSeed | null; onSeedUsed: () => void }) {
  const [convs, setConvs] = useState<ConversationView[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Phones show one pane at a time: the chat, or the list of chats.
  const [showList, setShowList] = useState(false);
  const activeRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const seedUsed = useRef<number | null>(null);

  const streaming = messages.some((m) => m.status === 'streaming');

  const loadList = () => rpc.call('chat.list').then(setConvs);
  const open = async (id: string | null) => {
    setShowList(false);
    activeRef.current = id;
    setActiveId(id);
    setError(null);
    if (!id) {
      setMessages([]);
      return;
    }
    const c = await rpc.call('chat.get', { id });
    if (activeRef.current === id) setMessages(c.messages ?? []);
  };

  useEffect(() => {
    void loadList();
    return rpc.onEvent((e) => {
      if (e.type === 'chat.conversation') void loadList();
      if (e.type === 'chat.delta' && e.conversationId === activeRef.current) {
        setMessages((ms) => ms.map((m) => (m.id === e.messageId ? { ...m, content: m.content + e.text } : m)));
      }
      if (e.type === 'chat.reasoning' && e.conversationId === activeRef.current) {
        setMessages((ms) => ms.map((m) => (m.id === e.messageId ? { ...m, reasoning: (m.reasoning ?? '') + e.text } : m)));
      }
      if (e.type === 'chat.snapshot' && e.conversationId === activeRef.current) {
        setMessages((ms) => ms.map((m) => (m.id === e.messageId ? { ...m, content: e.content, reasoning: e.reasoning } : m)));
      }
      if (e.type === 'chat.tool' && e.conversationId === activeRef.current) {
        setMessages((ms) =>
          ms.map((m) => {
            if (m.id !== e.messageId) return m;
            const tools = [...m.tools];
            tools[e.index] = e.tool;
            return { ...m, tools };
          }),
        );
      }
      if (e.type === 'chat.done') {
        void loadList();
        if (e.message.conversationId === activeRef.current) setMessages((ms) => ms.map((m) => (m.id === e.message.id ? e.message : m)));
      }
    });
  }, []);

  // Keep the newest message in view while streaming.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = async (text: string, insightId?: string) => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    setError(null);
    try {
      const prev = insightId ? null : activeRef.current;
      const r = await rpc.call('chat.send', { conversationId: prev, text: t, insightId: insightId ?? null });
      activeRef.current = r.conversation.id;
      setActiveId(r.conversation.id);
      setMessages((ms) => (prev === r.conversation.id ? [...ms, r.userMessage, r.assistantMessage] : [r.userMessage, r.assistantMessage]));
      setDraft('');
      void loadList();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  // Opening the chat from an insight card starts a focused conversation, once. If that insight
  // already has a conversation, reopen it instead of starting another one.
  useEffect(() => {
    if (!seed || seedUsed.current === seed.nonce) return;
    seedUsed.current = seed.nonce;
    onSeedUsed();
    void (async () => {
      const existing = seed.insightId ? (await rpc.call('chat.list')).find((c) => c.insightId === seed.insightId) : undefined;
      if (existing) await open(existing.id);
      else await send(seed.text, seed.insightId ?? undefined);
    })();
  }, [seed]);

  const remove = async (id: string) => {
    if (!confirm(t('chat.confirmDelete'))) return;
    await rpc.call('chat.delete', { id });
    if (activeRef.current === id) void open(null);
    void loadList();
  };

  return (
    <div className={showList ? 'page split chat show-list' : 'page split chat'}>
      <div className="list-pane">
        <header className="page-head">
          <div>
            <div className="eyebrow">{t('chat.eyebrow')}</div>
            <h1>{t('nav.chat')}</h1>
          </div>
        </header>
        <button className="btn primary full" onClick={() => { void open(null); inputRef.current?.focus(); }}>
          <Icon name="plus" /> {t('chat.new')}
        </button>
        <ul className="task-list conv-list" aria-label={t('chat.list')}>
          {convs.map((c) => (
            <li key={c.id} className="conv-row">
              <button className={c.id === activeId ? 'task-item active' : 'task-item'} aria-current={c.id === activeId ? 'true' : undefined} onClick={() => void open(c.id)}>
                <span className="task-title">{c.title}</span>
                <span className="task-meta">
                  {c.insightId && <Icon name="spark" size={13} />}
                  {timeAgo(c.updatedAt)}
                </span>
              </button>
              <button className="icon-btn" aria-label={t('chat.deleteLabel', { title: c.title })} onClick={() => void remove(c.id)}>
                <Icon name="trash" size={15} />
              </button>
            </li>
          ))}
          {convs.length === 0 && <li className="muted small pad">{t('chat.none')}</li>}
        </ul>
      </div>

      <div className="chat-pane">
        <div className="chat-mobile-bar mobile-only">
          <button className="btn ghost small-btn" onClick={() => setShowList(true)}>
            <Icon name="list" size={14} /> {t('chat.list')}
          </button>
          <button className="btn ghost small-btn" onClick={() => void open(null)}>
            <Icon name="plus" size={14} /> {t('chat.new')}
          </button>
        </div>
        <div className="chat-scroll" ref={scrollRef} aria-live="polite">
          {messages.length === 0 && (
            <div className="chat-welcome">
              <img className="mascot pixel" src={mascotUrl} alt="" width={132} height={132} />
              <h2>{t('chat.welcomeTitle')}</h2>
              <p className="muted">{t('chat.welcomeLead')}</p>
              <div className="suggestions">
                {SUGGESTIONS.map((k) => (
                  <button key={k} className="suggestion" onClick={() => void send(t(k))}>
                    {t(k)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m) => (
            <Message key={m.id} m={m} />
          ))}
        </div>

        <div className="composer">
          {error && (
            <div className="error" role="alert">
              <Icon name="alert" size={16} /> {error}
            </div>
          )}
          <div className="composer-box">
            <label htmlFor="chat-input" className="sr-only">
              {t('chat.inputLabel')}
            </label>
            <textarea
              id="chat-input"
              ref={inputRef}
              rows={1}
              placeholder={t('chat.placeholder')}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = Math.min(e.target.scrollHeight, 200) + 'px';
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!streaming) void send(draft);
                }
              }}
            />
            {streaming ? (
              <button className="btn ghost send" onClick={() => activeId && rpc.call('chat.stop', { conversationId: activeId })} aria-label={t('chat.stop')}>
                <Icon name="stop" />
              </button>
            ) : (
              <button className="btn primary send" disabled={!draft.trim() || sending} onClick={() => void send(draft)} aria-label={t('chat.send')}>
                <Icon name="arrowRight" />
              </button>
            )}
          </div>
          <div className="hint">{t('chat.hint')}</div>
        </div>
      </div>
    </div>
  );
}

function Message({ m }: { m: ChatMessageView }) {
  if (m.role === 'user') {
    return (
      <div className="msg user">
        <div className="bubble">{m.content}</div>
      </div>
    );
  }
  const thinking = m.status === 'streaming' && !m.content && !m.reasoning && m.tools.length === 0;
  return (
    <div className={`msg assistant s-${m.status}`}>
      <div className="avatar" aria-hidden>
        <img className="pixel" src={headUrl} alt="" width={28} height={28} />
      </div>
      <div className="msg-body">
        {m.tools.length > 0 && (
          <div className="tool-chips">
            {m.tools.map((t, i) => (
              <ToolChip key={i} t={t} />
            ))}
          </div>
        )}
        {m.reasoning && <Thinking text={m.reasoning} live={m.status === 'streaming' && !m.content} />}
        {thinking && (
          <div className="thinking" role="status">
            <span />
            <span />
            <span />
            <span className="sr-only">{t('chat.thinking')}</span>
          </div>
        )}
        {m.content && (
          <div className="assistant-text">
            <RichText text={m.content} />
            {m.status === 'streaming' && <span className="caret" aria-hidden />}
          </div>
        )}
        {m.status === 'stopped' && <div className="muted small">{t('chat.stopped')}</div>}
        {m.model && m.status !== 'streaming' && <div className="model-tag">{m.model}</div>}
      </div>
    </div>
  );
}

/** Collapsible "thinking" block: open while the model is still thinking, folded once the answer starts. */
function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(live);
  const startedAt = useRef(Date.now());
  const [secs, setSecs] = useState<number | null>(null);
  useEffect(() => {
    if (live) setOpen(true);
    else {
      setOpen(false);
      setSecs((s) => s ?? Math.max(1, Math.round((Date.now() - startedAt.current) / 1000)));
    }
  }, [live]);
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (live && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [text, live]);
  return (
    <details className={live ? 'thought live' : 'thought'} open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <Icon name="spark" size={14} />
        {live ? t('chat.thinkingLive') : secs ? t('chat.thoughtFor', { time: seconds(secs) }) : t('chat.thought')}
        <span className="thought-hint">{open ? t('chat.hide') : t('chat.show')}</span>
      </summary>
      <div className="thought-body" ref={bodyRef}>
        {text.trim()}
      </div>
    </details>
  );
}

function ToolChip({ t }: { t: ChatToolUse }) {
  const meta = { label: TOOL_ICON[t.name] ? tr(`tool.${t.name}` as MessageKey) : t.name, icon: TOOL_ICON[t.name] ?? ('spark' as IconName) };
  let detail = '';
  try {
    const input = JSON.parse(t.input) as Record<string, unknown>;
    detail = t.name === 'insight_decision' || t.name === 'reminder_created' ? (t.output ?? '') : String(input.query ?? input.url ?? input.title ?? input.subject ?? '');
  } catch {
    /* ignore */
  }
  const pending = t.output === undefined;
  return (
    <span className={`tool-chip${t.error ? ' err' : ''}${pending ? ' pending' : ''}`} title={t.output ?? ''}>
      <Icon name={t.error ? 'alert' : meta.icon} size={14} />
      {meta.label}
      {detail && <span className="tool-detail">{detail.replace(/^https?:\/\//, '').slice(0, 48)}</span>}
    </span>
  );
}
