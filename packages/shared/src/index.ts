// Shared protocol types between agentd and the desktop UI.
// Only types live here so that imports are erased at build time.

export type ModelRole = 'monitor' | 'notice' | 'reflect' | 'execute' | 'chat';

/** Interface and assistant languages. Arabic is right-to-left. */
export type Locale = 'en' | 'tr' | 'es' | 'pt' | 'fr' | 'de' | 'it' | 'nl' | 'pl' | 'ru' | 'uk' | 'ar' | 'hi' | 'id' | 'ja' | 'ko' | 'zh';
export type ProviderId = 'anthropic' | 'openai' | 'ollama' | 'lmstudio';

export interface ModelRoute {
  provider: ProviderId;
  model: string;
}

export interface Settings {
  routes: Record<ModelRole, ModelRoute>;
  /** Fallback route used when the primary provider of a role is unavailable. */
  fallbacks: Partial<Record<ModelRole, ModelRoute>>;
  ollamaBaseUrl: string;
  /** LM Studio's local server (OpenAI-compatible). */
  lmstudioBaseUrl: string;
  /** Maximum number of insights pushed as notifications per day; the rest go to the digest. */
  dailyPushBudget: number;
  emailPollMinutes: number;
  noticeIntervalMinutes: number;
  /** Max agent steps for one execution task. */
  executeMaxSteps: number;
  browserHeadless: boolean;
  /** Language of the interface and of everything the assistant writes. */
  language: Locale;
  /** Let local reasoning models think during execution (slow on CPU). Monitor/notice never think. */
  localThinking: boolean;
  /** Context window requested from Ollama for execution tasks. */
  localExecuteContext: number;
  /** How much Nabu may do on its own where no source or conversation says otherwise. */
  defaultAutonomy: AutonomyLevel;
}

/**
 * How much Nabu may do on its own, per source or conversation:
 * observer = only notes what it sees (no cards); advisor = suggests, the user says yes and sends;
 * assistant = prepares replies and project work by itself, the user approves sending;
 * autonomous = prepares and sends by itself after a short, stoppable wait (guards apply).
 * Publishing code (git push) always waits for the user.
 */
export type AutonomyLevel = 'observer' | 'advisor' | 'assistant' | 'autonomous';

/** Someone or something Nabu knows from the sources: a person or firm that writes, or a group chat. */
export interface EntityView {
  id: string;
  kind: 'contact' | 'group';
  name: string;
  emails: string[];
  notes: string;
  /** Messages and conversations it appears in. */
  mentions: number;
  conversations: number;
  lastSeen: number;
  /** Has important messages (not only newsletters or notices). */
  important: boolean;
}

export interface EntityConversation {
  sourceId: string;
  threadKey: string;
  name: string;
  sourceKind: string;
  messages: number;
  lastAt: number;
  /** Autonomy set for this conversation, if any (else the source's or the default applies). */
  level: AutonomyLevel | null;
  effective: AutonomyLevel;
}

export interface EntityDetail extends EntityView {
  conversationsList: EntityConversation[];
  facts: { summary: string; at: number; importance: number; where: string }[];
  goals: GoalView[];
}

/** Something Nabu works toward: a goal the user set, or checking that a finished job really solved it. */
export interface GoalView {
  id: string;
  kind: 'user' | 'verify';
  title: string;
  detail: string;
  status: 'active' | 'done' | 'stuck' | 'dropped';
  conversations: Extract<TaskAttachment, { kind: 'chat' }>[];
  dueAt: number | null;
  /** Nabu's latest reading of where it stands. */
  assessment: string;
  lastCheckedAt: number | null;
  nextCheckAt: number | null;
  taskId: string | null;
  createdAt: number;
  steps: { stage: 'created' | 'linked' | 'progress' | 'no_news' | 'stuck' | 'done' | 'raised' | 'dropped' | 'reopened'; detail: string; at: number }[];
}

export type SecretKey = 'anthropic_api_key' | 'openai_api_key' | `source:${string}`;

export type SourceView =
  | (SourceBase & { kind: 'email_imap'; config: EmailSourceConfig })
  | (SourceBase & { kind: 'whatsapp'; config: WhatsAppSourceConfig });

interface SourceBase {
  id: string;
  displayName: string;
  /** "pairing": a WhatsApp source waiting for its QR code to be scanned. */
  status: 'active' | 'error' | 'paused' | 'pairing';
  lastError: string | null;
  lastSyncAt: number | null;
}

/** Read-only WhatsApp link (unofficial client, paired as a linked device). */
export interface WhatsAppSourceConfig {
  /** The linked phone number, known after pairing. */
  phone: string | null;
  includeGroups: boolean;
}

export interface EmailSourceConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  mailbox: string;
  /** Only messages newer than this many days are read on first sync. */
  initialDays: number;
}

export type InsightStatus = 'pending' | 'accepted' | 'rejected' | 'muted' | 'done' | 'expired';
export type InsightDelivery = 'push' | 'digest' | 'suppressed';

export interface ProposedAction {
  kind: 'draft_reply' | 'research' | 'remind' | 'summarize' | 'rule' | 'follow' | 'project';
  /** For project: which registered project the work happens in. */
  projectId?: string;
  label: string;
  /** For remind: when the reminder fires (default: a sensible time before the deadline). */
  dueAt?: number;
  /** Instruction handed to the executor when the user accepts. */
  instruction: string;
  /** What the task may work with (folders, repos, conversations), e.g. from a standing rule. */
  attachments?: TaskAttachment[];
  ruleId?: string;
}

/**
 * A standing rule: whenever a watched conversation gets new messages that match, do this job.
 * "requests" uses the noticing (asks / needs a reply); "keyword" needs the word in the message.
 */
export interface RuleView {
  id: string;
  name: string;
  enabled: boolean;
  instruction: string;
  /** The conversation that is watched. */
  trigger: Extract<TaskAttachment, { kind: 'chat' }>;
  match: 'requests' | 'all' | 'keyword';
  keyword: string | null;
  /** ask = an approval card first; auto = start the task right away (a push still waits for approval). */
  approval: 'ask' | 'auto';
  /** Folders, repos and other conversations the job may use. */
  attachments: TaskAttachment[];
  runs: number;
  lastRunAt: number | null;
  createdAt: number;
}

export interface InsightView {
  id: string;
  signalKind: string;
  title: string;
  summary: string;
  evidence: { observationId: string; subject: string; from: string | null; date: number }[];
  score: number;
  delivery: InsightDelivery;
  action: ProposedAction | null;
  status: InsightStatus;
  createdAt: number;
  taskId: string | null;
}

/** Something Nabu noticed in a source: the latest important message of one conversation or e-mail thread. */
export interface NoticedView {
  id: string;
  observationId: string;
  category: string;
  summary: string;
  importance: number;
  needsReply: boolean;
  requestedAction: string | null;
  author: string | null;
  /** E-mail subject, or the WhatsApp chat name. */
  where: string;
  sourceKind: 'email_imap' | 'whatsapp' | string;
  occurredAt: number;
  /** Important messages folded into this one (same thread, same window). */
  count: number;
}

/**
 * Where a thought is: investigating (looking into it), watching (nothing to do yet), proposed (a card
 * waits for the user's approval), acting (the approved work runs), closed (handled), dismissed.
 */
export type ThoughtPhase = 'investigating' | 'watching' | 'proposed' | 'acting' | 'closed' | 'dismissed';

/** One step of a thought. System steps carry no title; the UI names them by stage. */
export interface ThoughtStepView {
  stage: 'noticed' | 'thought' | 'checked' | 'checkedNone' | 'proposed' | 'asked' | 'accepted' | 'rejected' | 'taskDone' | 'taskFailed' | 'handled' | 'watching' | 'reopened' | 'dismissed' | 'answered';
  title: string;
  detail: string;
  at: number;
}

export interface ThoughtView {
  id: string;
  kind: 'problem' | 'opportunity' | 'risk' | 'request';
  title: string;
  summary: string;
  phase: ThoughtPhase;
  confidence: number;
  /** Conversation or e-mail subject the thought is about. */
  where: string;
  sourceKind: string;
  insightId: string | null;
  steps: ThoughtStepView[];
  createdAt: number;
  updatedAt: number;
}

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface TaskStepView {
  idx: number;
  kind: 'tool_call' | 'tool_result' | 'text' | 'reasoning' | 'error';
  name: string | null;
  content: string;
  at: number;
}

/** A message the assistant prepared. Never sent by Nabu: the user copies it or opens it in the app. */
export interface DraftView {
  to: string;
  subject: string;
  body: string;
  /** Where the reply goes, when known from the message it answers. */
  channel: 'whatsapp' | 'email' | null;
  /** Phone number (digits only) for WhatsApp, address for e-mail. */
  address: string | null;
}

/**
 * What a task may work with. A folder can be read and written inside it; a repo also gets git
 * (local commits; a push waits for the user's approval); a conversation can only be read.
 */
export type TaskAttachment =
  | { kind: 'folder'; path: string }
  | { kind: 'repo'; path: string }
  | { kind: 'chat'; sourceId: string; threadKey: string; name: string; sourceKind: string };

/**
 * A project the user works on: a folder or git repo plus a few words on what it is. When a request
 * in a conversation needs a change there (e.g. the CRM), Nabu proposes doing it in that project.
 */
export interface ProjectView {
  id: string;
  name: string;
  path: string;
  isRepo: boolean;
  description: string;
  createdAt: number;
}

/** A conversation or e-mail thread that can be attached to a task. */
export interface ConversationRef {
  sourceId: string;
  threadKey: string;
  name: string;
  sourceKind: string;
  lastAt: number;
  messages: number;
}

/** A step that leaves the computer (e.g. git push): prepared by the task, run only after approval. */
export interface ApprovalView {
  id: string;
  kind: 'git_push';
  /** Repository folder and branch for a push. */
  repo: string;
  branch: string;
  summary: string;
  status: 'waiting' | 'approved' | 'rejected' | 'done' | 'failed';
  output: string | null;
}

export interface TaskView {
  id: string;
  attachments: TaskAttachment[];
  approvals: ApprovalView[];
  /** Set when a standing rule started the task. */
  ruleId: string | null;
  insightId: string | null;
  title: string;
  instruction: string;
  status: TaskStatus;
  result: string | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  drafts: DraftView[];
  /**
   * What became of the task's draft: sent (the user said so), replied (Nabu saw the user's answer in
   * the conversation), revised (a new version was asked for) or dismissed. null while it waits.
   */
  outcome: 'sent' | 'replied' | 'revised' | 'dismissed' | null;
  outcomeAt: number | null;
  /** In auto send mode: when Nabu will send the draft unless the user stops it. */
  autoSendAt: number | null;
  steps?: TaskStepView[];
}

export interface StatusView {
  version: string;
  providers: Record<ProviderId, { configured: boolean; reachable: boolean | null; detail?: string }>;
  counts: { observations: number; unprocessed: number; pendingInsights: number; runningTasks: number };
  lastEmailSyncAt: number | null;
  lastNoticeAt: number | null;
}

export interface ChatToolUse {
  name: string;
  input: string;
  output?: string;
  error?: boolean;
}

export interface ChatMessageView {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  /** The model's thinking, shown separately from the answer. */
  reasoning: string;
  tools: ChatToolUse[];
  status: 'streaming' | 'done' | 'error' | 'stopped';
  model: string | null;
  createdAt: number;
}

export interface ConversationView {
  id: string;
  title: string;
  insightId: string | null;
  createdAt: number;
  updatedAt: number;
  messages?: ChatMessageView[];
}

/** JSON-RPC methods exposed by agentd over the local WebSocket. */
export interface ReminderView {
  id: string;
  text: string;
  dueAt: number;
  status: 'pending' | 'fired' | 'cancelled';
  conversationId: string | null;
  createdAt: number;
}

/**
 * What the assistant is doing right now, for the activity panel. The UI turns kind + params into
 * a sentence in the user's language (e.g. kind "readEmail", params { subject }).
 */
export interface ActivityItem {
  id: number;
  at: number;
  kind: ActivityKind;
  params: Record<string, string | number>;
  /** "busy" items describe work in progress; "error" items a problem. */
  tone: 'info' | 'busy' | 'ok' | 'error';
}

export type ActivityKind =
  | 'ruleFired'
  | 'replySent'
  | 'goalChecked'
  | 'autoStarted'
  | 'reflecting'
  | 'syncEmail'
  | 'syncDone'
  | 'readEmail'
  | 'readWhatsApp'
  | 'skipBulk'
  | 'noticing'
  | 'noticed'
  | 'chatReply'
  | 'tool'
  | 'taskStart'
  | 'taskDone'
  | 'taskFailed'
  | 'reminderSet'
  | 'reminderFired'
  | 'waMessages'
  | 'waConnected'
  | 'error';

export interface RpcMethods {
  'status.get': { params: void; result: StatusView };
  'settings.get': { params: void; result: Settings };
  'settings.update': { params: Partial<Settings>; result: Settings };
  'secrets.set': { params: { key: SecretKey; value: string | null }; result: { ok: true } };
  'secrets.has': { params: { keys: SecretKey[] }; result: Record<string, boolean> };
  'models.test': { params: { role: ModelRole }; result: { ok: boolean; detail: string; ms: number } };
  'sources.list': { params: void; result: SourceView[] };
  'sources.addEmail': { params: { displayName: string; config: EmailSourceConfig; password: string }; result: SourceView };
  'sources.addWhatsApp': { params: { displayName: string; includeGroups: boolean }; result: SourceView };
  'sources.remove': { params: { id: string }; result: { ok: true } };
  'sources.syncNow': { params: void; result: { ok: true } };
  'insights.list': { params: { status?: InsightStatus | 'all' }; result: InsightView[] };
  'insights.respond': {
    /** projectId: do it as work in that project (change, commit, push for approval, reply). */
    params: { id: string; reaction: 'accept' | 'reject' | 'mute'; projectId?: string };
    result: { insight: InsightView; task: TaskView | null };
  };
  /** The user's answer to a question card; the thought is reconsidered with it. */
  'insights.answer': { params: { id: string; text: string }; result: { insight: InsightView } };
  /** Put a card away until a time; it comes back as a reminder card. */
  'insights.remindLater': { params: { id: string; at: number }; result: { insight: InsightView } };
  /** The user used or dropped a task's draft. sentText is the final text when they edited it. */
  'tasks.outcome': { params: { id: string; outcome: 'sent' | 'dismissed'; sentText?: string }; result: TaskView };
  /** Ask for a new version of a task's draft with the user's change request. */
  'world.list': { params: { query?: string; all?: boolean }; result: EntityView[] };
  'world.get': { params: { id: string }; result: EntityDetail };
  'world.note': { params: { id: string; notes: string }; result: EntityView };
  'goals.list': { params: { all?: boolean }; result: GoalView[] };
  'goals.create': {
    params: { title: string; detail: string; dueAt: number | null; conversations: Extract<TaskAttachment, { kind: 'chat' }>[] };
    result: GoalView;
  };
  'goals.check': { params: { id: string }; result: GoalView };
  'goals.setStatus': { params: { id: string; status: 'done' | 'dropped' | 'active' }; result: GoalView };
  /** Levels set per source ("source:<id>") and per conversation ("thread:<sourceId>|<threadKey>"). */
  'autonomy.list': { params: void; result: Record<string, AutonomyLevel> };
  'autonomy.set': { params: { scope: string; level: AutonomyLevel | null }; result: { ok: true } };
  'projects.list': { params: void; result: ProjectView[] };
  'projects.create': { params: { name: string; path: string; description: string }; result: ProjectView };
  'projects.delete': { params: { id: string }; result: { ok: true } };
  /** Do a suggestion's job again, this time as work in a project. */
  'tasks.withProject': { params: { id: string; projectId: string }; result: TaskView };
  /** Send the task's draft into its conversation (WhatsApp or e-mail). text = the edited version. */
  'tasks.send': { params: { id: string; text?: string }; result: TaskView };
  'tasks.cancelAutoSend': { params: { id: string }; result: TaskView };
  'tasks.revise': { params: { id: string; feedback: string }; result: TaskView };
  'thoughts.list': { params: { scope: 'thinking' | 'decided' }; result: ThoughtView[] };
  'thoughts.dismiss': { params: { id: string }; result: { ok: true } };
  'noticed.list': { params: { days?: number }; result: NoticedView[] };
  'notice.runNow': { params: void; result: { created: number } };
  'tasks.list': { params: void; result: TaskView[] };
  'tasks.get': { params: { id: string }; result: TaskView };
  'tasks.ask': { params: { instruction: string; attachments?: TaskAttachment[] }; result: TaskView };
  'rules.list': { params: void; result: RuleView[] };
  'rules.create': { params: Omit<RuleView, 'id' | 'enabled' | 'runs' | 'lastRunAt' | 'createdAt'>; result: RuleView };
  'rules.setEnabled': { params: { id: string; enabled: boolean }; result: RuleView };
  'rules.delete': { params: { id: string }; result: { ok: true } };
  'tasks.approve': { params: { taskId: string; approvalId: string; approve: boolean }; result: TaskView };
  'tasks.conversations': { params: { query?: string }; result: ConversationRef[] };
  'tasks.checkPath': { params: { path: string }; result: { ok: boolean; isRepo: boolean; branch: string | null; error?: string } };
  'tasks.retry': { params: { id: string }; result: TaskView };
  'tasks.cancel': { params: { id: string }; result: { ok: true } };
  'chat.list': { params: void; result: ConversationView[] };
  'chat.get': { params: { id: string }; result: ConversationView };
  'chat.send': {
    params: { conversationId?: string | null; text: string; insightId?: string | null };
    result: { conversation: ConversationView; userMessage: ChatMessageView; assistantMessage: ChatMessageView };
  };
  'chat.stop': { params: { conversationId: string }; result: { ok: true } };
  'chat.delete': { params: { id: string }; result: { ok: true } };
  'reminders.list': { params: void; result: ReminderView[] };
  'activity.list': { params: void; result: ActivityItem[] };
  'reminders.cancel': { params: { id: string }; result: { ok: true } };
}

export type RpcMethod = keyof RpcMethods;

export type AgentEvent =
  | { type: 'insight.created'; insight: InsightView }
  | { type: 'insight.updated'; insight: InsightView }
  | { type: 'task.updated'; task: TaskView }
  | { type: 'task.step'; taskId: string; step: TaskStepView }
  | { type: 'source.updated'; source: SourceView }
  | { type: 'whatsapp.qr'; sourceId: string; qr: string }
  | { type: 'activity'; item: ActivityItem }
  | { type: 'chat.delta'; conversationId: string; messageId: string; text: string }
  | { type: 'chat.reasoning'; conversationId: string; messageId: string; text: string }
  | { type: 'chat.snapshot'; conversationId: string; messageId: string; content: string; reasoning: string }
  | { type: 'chat.tool'; conversationId: string; messageId: string; tool: ChatToolUse; index: number }
  | { type: 'chat.done'; message: ChatMessageView }
  | { type: 'chat.conversation'; conversation: ConversationView }
  | { type: 'reminder.updated'; reminder: ReminderView }
  | { type: 'thought.updated'; thought: ThoughtView }
  | { type: 'rule.updated'; rule: RuleView | null }
  | { type: 'goal.updated'; goal: GoalView }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string; at: number };

export interface RpcRequest {
  id: number;
  method: RpcMethod;
  params?: unknown;
}

export interface RpcResponse {
  id: number;
  result?: unknown;
  error?: { message: string };
}

export interface RpcEventMessage {
  event: AgentEvent;
}
