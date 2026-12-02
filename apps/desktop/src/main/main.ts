import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, Tray, nativeImage, shell, utilityProcess, type UtilityProcess } from 'electron';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { writeFileSync } from 'node:fs';

// The desktop shell only owns windows, tray and the agentd child process.
// All agent logic lives in agentd (report §6); the UI talks to it over the local WebSocket API.

let agentd: UtilityProcess | null = null;
let connection: { port: number; token: string } | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
const waiters: ((c: { port: number; token: string }) => void)[] = [];

// Tray labels: [open, quit, tooltip]. The renderer reports the chosen language (ui:locale).
const TRAY: Record<string, [string, string, string]> = {
  en: ['Open', 'Quit', 'Nabu — keeping track of your work'],
  tr: ['Aç', 'Çıkış', 'Nabu — işini takip ediyor'],
  es: ['Abrir', 'Salir', 'Nabu — al tanto de tu trabajo'],
  pt: ['Abrir', 'Sair', 'Nabu — acompanhando seu trabalho'],
  fr: ['Ouvrir', 'Quitter', 'Nabu — veille sur votre activité'],
  de: ['Öffnen', 'Beenden', 'Nabu — behält deine Arbeit im Blick'],
  it: ['Apri', 'Esci', 'Nabu — tiene d’occhio il tuo lavoro'],
  nl: ['Openen', 'Afsluiten', 'Nabu — houdt je werk bij'],
  pl: ['Otwórz', 'Zakończ', 'Nabu — pilnuje twojej pracy'],
  ru: ['Открыть', 'Выход', 'Nabu — следит за вашей работой'],
  uk: ['Відкрити', 'Вийти', 'Nabu — стежить за вашою роботою'],
  ar: ['فتح', 'خروج', 'Nabu — يتابع عملك'],
  hi: ['खोलें', 'बाहर निकलें', 'Nabu — आपके काम पर नज़र'],
  id: ['Buka', 'Keluar', 'Nabu — memantau pekerjaan Anda'],
  ja: ['開く', '終了', 'Nabu — あなたの仕事を見守り中'],
  ko: ['열기', '종료', 'Nabu — 당신의 일을 챙기는 중'],
  zh: ['打开', '退出', 'Nabu — 正在关注你的工作'],
};
const baseLocale = (l: string) => l.toLowerCase().split('-')[0];
let uiLocale = baseLocale(app.getLocale() || 'en');

function agentdPath(): string {
  // In dev the bundle sits in the workspace; packaging will copy it next to the app.
  return join(app.getAppPath(), '..', '..', 'packages', 'agentd', 'dist', 'agentd.mjs');
}

function startAgentd(): void {
  const dataDir = process.env.NABU_DATA_DIR || join(homedir(), '.nabu');
  agentd = utilityProcess.fork(agentdPath(), [], {
    // NABU_LOCALE only seeds the first-run language; the saved setting wins afterwards.
    env: { ...process.env, NABU_DATA_DIR: dataDir, NABU_WEB_DIR: join(__dirname, 'renderer'), NABU_LOCALE: process.env.NABU_LOCALE || baseLocale(app.getLocale() || 'en') },
    stdio: 'pipe',
    serviceName: 'nabu-agentd',
  });
  agentd.stdout?.on('data', (d) => process.stdout.write(d));
  agentd.stderr?.on('data', (d) => process.stderr.write(d));
  agentd.on('message', (msg: { type?: string; port?: number; token?: string }) => {
    if (msg?.type === 'ready' && msg.port && msg.token) {
      connection = { port: msg.port, token: msg.token };
      waiters.splice(0).forEach((w) => w(connection!));
      win?.webContents.send('agentd:ready', connection);
    }
  });
  agentd.on('exit', (code) => {
    connection = null;
    agentd = null;
    if (!quitting) {
      console.error(`[desktop] agentd exited (${code}); restarting in 2s`);
      setTimeout(startAgentd, 2000);
    }
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Nabu',
    icon: join(app.getAppPath(), 'resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#121010',
    // Our own title bar (see TitleBar.tsx). macOS keeps its traffic lights, inset into our bar.
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : undefined,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.removeMenu();
  const sendMax = () => win?.webContents.send('win:maximized', win.isMaximized());
  win.on('maximize', sendMax);
  win.on('unmaximize', sendMax);
  win.loadFile(join(__dirname, 'renderer', 'index.html'));
  // External links open in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // whatsapp: opens the desktop app with the text filled in (the user picks the chat and presses send).
    if (/^(https?:\/\/|mailto:|whatsapp:\/\/send\?)/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Surface renderer errors in the terminal during development.
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.log(`[renderer] ${e.level}: ${e.message}`);
  });
  if (process.env.NABU_SMOKE) {
    // Smoke mode: print what the window shows, then quit.
    const size = /^(\d+)x(\d+)$/.exec(process.env.NABU_SMOKE_SIZE ?? '');
    if (size) win.setSize(Number(size[1]), Number(size[2]));
    setTimeout(async () => {
      const shots = process.env.NABU_SMOKE_SHOTS;
      const navCount: number = (await win?.webContents.executeJavaScript("document.querySelectorAll('button.nav').length")) ?? 0;
      for (let i = 0; i < navCount; i++) {
        const text = await win?.webContents
          .executeJavaScript(
            `(async () => { const b = document.querySelectorAll('button.nav')[${i}]; b.click(); await new Promise(r => setTimeout(r, 1200)); return b.textContent + '\\n' + document.querySelector('.content').innerText.slice(0, 500); })()`,
          )
          .catch((err: Error) => `ERR ${err.message}`);
        console.log(`[smoke] tab ${i}:\n${text}`);
        if (shots && win) {
          const img = await win.webContents.capturePage();
          writeFileSync(join(shots, `tab-${i}.png`), img.toPNG());
        }
      }
      if (shots && win && process.env.NABU_SMOKE_ACTIVITY) {
        await win.webContents.executeJavaScript("document.querySelector('.sidebar-foot').click(); new Promise(r => setTimeout(r, 600))");
        writeFileSync(join(shots, 'activity.png'), (await win.webContents.capturePage()).toPNG());
      }
      quitting = true;
      app.quit();
    }, Number(process.env.NABU_SMOKE) || 12_000);
  }
  win.on('close', (e) => {
    // Closing the window keeps the assistant running in the tray.
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
}

function trayMenu(): void {
  if (!tray) return;
  const [open, quit, tip] = TRAY[uiLocale] ?? TRAY.en;
  tray.setToolTip(tip);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: open, click: () => win?.show() },
      { type: 'separator' },
      {
        label: quit,
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createTray(): void {
  // tray.png (16px) + tray@2x.png (32px): Electron picks the right one for the display scale.
  const icon = nativeImage.createFromPath(join(app.getAppPath(), 'resources', 'tray.png'));
  tray = new Tray(icon);
  trayMenu();
  tray.on('click', () => win?.show());
}

ipcMain.on('ui:locale', (_e, locale: string) => {
  if (typeof locale !== 'string' || !(locale in TRAY) || locale === uiLocale) return;
  uiLocale = locale;
  trayMenu();
});

ipcMain.handle('agentd:connection', async () => {
  if (connection) return connection;
  return new Promise((resolve) => waiters.push(resolve));
});

ipcMain.on('win:minimize', () => win?.minimize());
ipcMain.on('win:toggleMaximize', () => {
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
// "Close" keeps the assistant running in the tray, like the window close button did before.
ipcMain.on('win:close', () => win?.hide());
ipcMain.handle('win:isMaximized', () => win?.isMaximized() ?? false);
// Folder picker for attaching a folder or repository to a task.
ipcMain.handle('dialog:pickFolder', async () => {
  const r = win ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] }) : await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return r.canceled ? null : (r.filePaths[0] ?? null);
});

ipcMain.on('notify', (_e, payload: { title: string; body: string }) => {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: payload.title, body: payload.body });
  n.on('click', () => win?.show());
  n.show();
});

// App name used by Windows notifications, the user-data folder and the About text.
app.setName('Nabu');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => win?.show());
  app.whenReady().then(() => {
    app.setAppUserModelId('ai.nabu.desktop');
    startAgentd();
    createWindow();
    createTray();
  });
  app.on('before-quit', () => {
    quitting = true;
    agentd?.kill();
  });
  app.on('window-all-closed', () => {
    /* keep running in tray */
  });
}
