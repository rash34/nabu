import type { RpcMethod, RpcMethods, SecretKey, StatusView } from '@nabu/shared';
import { generateText } from 'ai';
import type { Db } from './db.js';
import { getSettings, updateSettings } from './settings.js';
import { hasSecret, setSecret } from './secrets.js';
import { lmstudioStatus, modelFor, ollamaStatus, providerConfigured } from './models.js';
import { addEmailSource, getSource, listSources, removeSource } from './sources/email.js';
import { addWhatsAppSource, removeWhatsAppSource } from './sources/whatsapp.js';
import { getInsight, listInsights, runNotice } from './notice.js';
import { projectActionFor, respondToInsight } from './decisions.js';
import { createProject, deleteProject, listProjects } from './projects.js';
import { getEntity, listEntities, setNotes, updateWorld } from './world.js';
import { checkGoalNow, createGoal, goalsForThreads, listGoals, setGoalStatus } from './goals.js';
import { listLevels, setLevel } from './autonomy.js';
import { approveTask, cancelTask, createTask, getTask, listTasks } from './executor.js';
import { bus } from './events.js';
import { deleteConversation, getConversation, listConversations, sendChat, stopChat } from './chat.js';
import { cancelReminder, listReminders } from './reminders.js';
import { recentActivity } from './events.js';
import { audit } from './db.js';
import { listNoticed } from './noticed.js';
import { checkPath, conversations } from './workspace.js';
import { createRule, deleteRule, listRules, setRuleEnabled } from './rules.js';
import { dismissThought, listThoughts, recordAnswer } from './reflect.js';
import { remindLater, reviseTask, setOutcome } from './outcomes.js';
import { cancelAutoSend, sendDraft } from './send.js';

type Handler<M extends RpcMethod> = (params: RpcMethods[M]['params']) => Promise<RpcMethods[M]['result']> | RpcMethods[M]['result'];
export type Handlers = { [M in RpcMethod]: Handler<M> };

const ALLOWED_SECRET_KEYS: SecretKey[] = ['anthropic_api_key', 'openai_api_key'];

export function createHandlers(db: Db, hooks: { syncAndProcess: () => Promise<void>; reflectNow?: () => void; goalsNow?: () => void; version: string }): Handlers {
  return {
    'status.get': async (): Promise<StatusView> => {
      const settings = getSettings(db);
      const [ollama, lmstudio] = await Promise.all([ollamaStatus(settings), lmstudioStatus(settings)]);
      const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      const lastNotice = db.prepare("SELECT value FROM settings WHERE key = 'last_notice_at'").get() as { value: string } | undefined;
      const lastSync = db.prepare('SELECT MAX(last_sync_at) AS t FROM sources').get() as { t: number | null };
      return {
        version: hooks.version,
        providers: {
          anthropic: { configured: providerConfigured('anthropic'), reachable: null },
          openai: { configured: providerConfigured('openai'), reachable: null },
          ollama: {
            configured: true,
            reachable: ollama.ok,
            // Comma-separated model names; the UI renders them in its own language.
            detail: ollama.ok ? ollama.models.slice(0, 12).join(', ') : '',
          },
          lmstudio: {
            configured: true,
            reachable: lmstudio.ok,
            detail: lmstudio.ok ? lmstudio.models.slice(0, 12).join(', ') : '',
          },
        },
        counts: {
          observations: count('SELECT COUNT(*) AS n FROM observations'),
          unprocessed: count('SELECT COUNT(*) AS n FROM observations WHERE processed_at IS NULL'),
          pendingInsights: count("SELECT COUNT(*) AS n FROM insights WHERE status = 'pending'"),
          runningTasks: count("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('queued','running')"),
        },
        lastEmailSyncAt: lastSync.t,
        lastNoticeAt: lastNotice ? Number(lastNotice.value) : null,
      };
    },
    'settings.get': () => getSettings(db),
    'settings.update': (patch) => {
      audit(db, 'user', 'settings.update', patch);
      return updateSettings(db, patch);
    },
    'secrets.set': ({ key, value }) => {
      if (!ALLOWED_SECRET_KEYS.includes(key)) throw new Error('Bu anahtar buradan ayarlanamaz');
      setSecret(key, value);
      audit(db, 'user', 'secret.set', { key, cleared: !value });
      return { ok: true };
    },
    'secrets.has': ({ keys }) => Object.fromEntries(keys.map((k) => [k, hasSecret(k)])),
    'models.test': async ({ role }) => {
      const start = Date.now();
      try {
        const { model, route, providerOptions } = await modelFor(role, getSettings(db));
        const { text } = await generateText({ model, prompt: 'Sadece "tamam" yaz.', providerOptions, maxRetries: 0 });
        return { ok: true, detail: `${route.provider}/${route.model}: ${text.trim().slice(0, 60)}`, ms: Date.now() - start };
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err), ms: Date.now() - start };
      }
    },
    'sources.list': () => listSources(db),
    'sources.addEmail': async ({ displayName, config, password }) => {
      const source = await addEmailSource(db, displayName, config, password);
      void hooks.syncAndProcess();
      return source;
    },
    'sources.addWhatsApp': ({ displayName, includeGroups }) => addWhatsAppSource(db, displayName, includeGroups),
    'sources.remove': async ({ id }) => {
      if (getSource(db, id).kind === 'whatsapp') await removeWhatsAppSource(id);
      removeSource(db, id);
      return { ok: true };
    },
    'sources.syncNow': async () => {
      void hooks.syncAndProcess();
      return { ok: true };
    },
    'insights.list': ({ status }) => listInsights(db, status ?? 'pending'),
    'insights.respond': ({ id, reaction, projectId }) => respondToInsight(db, id, reaction, projectId),
    'world.list': ({ query, all }) => {
      updateWorld(db);
      return listEntities(db, query ?? '', !!all);
    },
    'world.get': ({ id }) => getEntity(db, id, (th) => goalsForThreads(db, th)),
    'world.note': ({ id, notes }) => setNotes(db, id, notes),
    'goals.list': ({ all }) => listGoals(db, !!all),
    'goals.create': (p) => {
      const g = createGoal(db, p);
      void hooks.goalsNow?.();
      return g;
    },
    'goals.check': ({ id }) => {
      const g = checkGoalNow(db, id);
      void hooks.goalsNow?.();
      return g;
    },
    'goals.setStatus': ({ id, status }) => setGoalStatus(db, id, status),
    'autonomy.list': () => listLevels(db),
    'autonomy.set': ({ scope, level }) => {
      setLevel(db, scope, level);
      return { ok: true as const };
    },
    'projects.list': () => listProjects(db),
    'projects.create': (p) => createProject(db, p),
    'projects.delete': ({ id }) => {
      deleteProject(db, id);
      return { ok: true as const };
    },
    'tasks.withProject': ({ id, projectId }) => {
      const old = getTask(db, id);
      if (!old.insightId) throw new Error('Bu iş bir öneriden gelmedi');
      const insight = getInsight(db, old.insightId);
      const action = projectActionFor(db, insight, projectId);
      db.prepare('UPDATE insights SET action = ? WHERE id = ?').run(JSON.stringify(action), insight.id);
      db.prepare("UPDATE tasks SET outcome = 'revised', outcome_at = ? WHERE id = ?").run(Date.now(), id);
      bus.emitEvent({ type: 'task.updated', task: getTask(db, id) });
      return createTask(db, action.label, action.instruction, getInsight(db, insight.id), action.attachments ?? []);
    },
    'insights.answer': ({ id, text }) => {
      const insight = getInsight(db, id);
      if (insight.status !== 'pending') throw new Error('Bu kart zaten cevaplandı');
      recordAnswer(db, insight, text);
      const updated = getInsight(db, id);
      bus.emitEvent({ type: 'insight.updated', insight: updated });
      void hooks.reflectNow?.();
      return { insight: updated };
    },
    'insights.remindLater': ({ id, at }) => remindLater(db, id, at),
    'tasks.outcome': ({ id, outcome, sentText }) => setOutcome(db, id, outcome, sentText),
    'tasks.revise': ({ id, feedback }) => reviseTask(db, id, feedback),
    'tasks.send': ({ id, text }) => sendDraft(db, id, 'user', text),
    'tasks.cancelAutoSend': ({ id }) => cancelAutoSend(db, id),
    'thoughts.list': ({ scope }) => listThoughts(db, scope),
    'thoughts.dismiss': ({ id }) => {
      dismissThought(db, id);
      return { ok: true as const };
    },
    'noticed.list': ({ days }) => listNoticed(db, days ?? 3),
    'notice.runNow': async () => ({ created: await runNotice(db) }),
    'tasks.list': () => listTasks(db),
    'tasks.get': ({ id }) => getTask(db, id, true),
    'tasks.ask': ({ instruction, attachments }) => {
      const title = instruction.length > 60 ? instruction.slice(0, 57) + '…' : instruction;
      return createTask(db, title, instruction, null, attachments ?? []);
    },
    'rules.list': () => listRules(db),
    'rules.create': (p) => createRule(db, p),
    'rules.setEnabled': ({ id, enabled }) => setRuleEnabled(db, id, enabled),
    'rules.delete': ({ id }) => {
      deleteRule(db, id);
      return { ok: true as const };
    },
    'tasks.approve': ({ taskId, approvalId, approve }) => approveTask(db, taskId, approvalId, approve),
    'tasks.conversations': ({ query }) => conversations(db, query ?? ''),
    'tasks.checkPath': ({ path }) => checkPath(path),
    'tasks.retry': ({ id }) => {
      const old = getTask(db, id);
      let insight = null;
      try {
        insight = old.insightId ? getInsight(db, old.insightId) : null;
      } catch {
        /* insight removed */
      }
      return createTask(db, old.title, old.instruction, insight, old.attachments);
    },
    'tasks.cancel': ({ id }) => {
      cancelTask(db, id);
      return { ok: true };
    },
    'chat.list': () => listConversations(db),
    'chat.get': ({ id }) => getConversation(db, id),
    'chat.send': (params) => sendChat(db, params),
    'chat.stop': ({ conversationId }) => {
      stopChat(conversationId);
      return { ok: true };
    },
    'reminders.list': () => listReminders(db),
    'activity.list': () => recentActivity(),
    'reminders.cancel': ({ id }) => {
      cancelReminder(db, id);
      return { ok: true };
    },
    'chat.delete': ({ id }) => {
      deleteConversation(db, id);
      return { ok: true };
    },
  };
}
