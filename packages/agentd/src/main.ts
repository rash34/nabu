import { homedir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from './db.js';
import { getSettings } from './settings.js';
import { syncAllSources } from './sources/email.js';
import { processObservations } from './extract.js';
import { runNotice } from './notice.js';
import { runReflection } from './reflect.js';
import { runRules } from './rules.js';
import { recoverTasks } from './executor.js';
import { recoverChats } from './chat.js';
import { createHandlers } from './rpc.js';
import { startServer } from './server.js';
import { log } from './events.js';
import { fireDueReminders } from './reminders.js';
import { checkOutcomes } from './outcomes.js';
import { runAutoSends } from './send.js';
import { updateWorld } from './world.js';
import { runGoals } from './goals.js';
import { startWhatsAppSources, stopWhatsApp } from './sources/whatsapp.js';
import { closeBrowser } from './browser.js';
import { startRemote } from './remote.js';

const VERSION = '0.1.0';

// When launched by Electron's utilityProcess, a parentPort exists for messaging.
type ParentPort = { postMessage: (msg: unknown) => void };
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

async function main(): Promise<void> {
  const dataDir = process.env.NABU_DATA_DIR || join(homedir(), '.nabu');
  process.env.NABU_DATA_DIR = dataDir;
  const db = openDb(dataDir);
  log('info', `agentd ${VERSION} başlıyor, veri dizini: ${dataDir}`);

  // Pipeline: read sources -> extract facts -> notice. Guarded against overlap.
  let pipelineRunning = false;
  const syncAndProcess = async (): Promise<void> => {
    if (pipelineRunning) return;
    pipelineRunning = true;
    try {
      await syncAllSources(db);
      // Drain the extraction queue in batches; a big backlog (e.g. a freshly linked WhatsApp) must not
      // keep noticing waiting until everything is read, so it also runs every few minutes meanwhile.
      let lastNoticeRun = Date.now();
      while ((await processObservations(db)) > 0) {
        // Standing rules react to freshly read messages without waiting for the whole backlog.
        runRules(db);
        if (Date.now() - lastNoticeRun > 3 * 60_000) {
          await runNotice(db);
          lastNoticeRun = Date.now();
        }
      }
      runRules(db);
      updateWorld(db);
      await runNotice(db);
      // The user's goals first (few, and what the user cares about most), then think about what was
      // noticed: hypotheses, checks across sources, decisions.
      await runGoals(db);
      await runReflection(db);
    } catch (err) {
      log('error', `Hat hatası: ${err instanceof Error ? err.message : err}`);
    } finally {
      pipelineRunning = false;
    }
  };

  // An answered question is reconsidered right away, not on the next 10-minute tick.
  const reflectNow = (): void => {
    if (!pipelineRunning) void runReflection(db).catch((err) => log('error', `Düşünme hatası: ${err}`));
  };
  // "Check now" on a goal runs right away, even while the pipeline thinks (LM Studio serves both).
  const goalsNow = (): void => {
    void runGoals(db).catch((err) => log('error', `Hedef hatası: ${err}`));
  };
  const handlers = createHandlers(db, { syncAndProcess, reflectNow, goalsNow, version: VERSION });
  const server = await startServer(handlers);
  recoverTasks(db);
  recoverChats(db);
  startWhatsAppSources(db);
  const stopRemote = await startRemote(handlers, dataDir).catch((err) => {
    log('error', `Uzaktan erişim başlatılamadı: ${err}`);
    return null;
  });

  // Simple interval scheduler; re-reads settings on each tick so changes apply without restart.
  let lastSync = 0;
  let lastNotice = 0;
  let lastReflect = Date.now();
  const tick = setInterval(() => {
    fireDueReminders(db);
    try {
      checkOutcomes(db);
      void runAutoSends(db);
    } catch (err) {
      log('warn', `Takip kontrolü hatası: ${err}`);
    }
    const s = getSettings(db);
    const t = Date.now();
    if (t - lastSync >= s.emailPollMinutes * 60_000) {
      lastSync = t;
      lastNotice = t;
      void syncAndProcess();
    } else if (t - lastNotice >= s.noticeIntervalMinutes * 60_000) {
      lastNotice = t;
      void runNotice(db).catch((err) => log('error', `Fark etme hatası: ${err}`));
    } else if (!pipelineRunning && t - lastReflect >= 10 * 60_000) {
      // Quick reflection: follows up decisions and reviews watched topics; no model call if nothing is due.
      lastReflect = t;
      void runGoals(db)
        .then(() => runReflection(db))
        .catch((err) => log('error', `Düşünme hatası: ${err}`));
    }
  }, 30_000);
  // First pass shortly after startup.
  setTimeout(() => {
    lastSync = Date.now();
    lastNotice = lastSync;
    void syncAndProcess();
  }, 3_000);

  const ready = { type: 'ready', port: server.port, token: server.token, dataDir };
  // Connection file readable only by the user, for local tools and standalone runs.
  writeFileSync(join(dataDir, 'agentd.json'), JSON.stringify({ port: server.port, token: server.token, pid: process.pid }), { mode: 0o600 });
  if (parentPort) parentPort.postMessage(ready);
  else console.log(`NABU_READY ${JSON.stringify({ port: server.port, dataDir })}`);
  log('info', `Yerel API hazır: 127.0.0.1:${server.port}`);

  const shutdown = async () => {
    clearInterval(tick);
    stopWhatsApp();
    stopRemote?.();
    server.close();
    await closeBrowser();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[agentd] FATAL', err);
  process.exit(1);
});
