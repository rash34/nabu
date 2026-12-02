import { contextBridge, ipcRenderer } from 'electron';

// Minimal, explicit bridge: the renderer only learns how to reach agentd and can raise notifications.
contextBridge.exposeInMainWorld('nabu', {
  getConnection: (): Promise<{ port: number; token: string }> => ipcRenderer.invoke('agentd:connection'),
  onReconnect: (cb: (c: { port: number; token: string }) => void) => {
    ipcRenderer.on('agentd:ready', (_e, c) => cb(c));
  },
  notify: (title: string, body: string) => ipcRenderer.send('notify', { title, body }),
  // Tray menu labels follow the app language.
  setLocale: (locale: string) => ipcRenderer.send('ui:locale', locale),
  platform: process.platform,
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder'),
  window: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggleMaximize'),
    close: () => ipcRenderer.send('win:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:isMaximized'),
    onMaximized: (cb: (max: boolean) => void) => {
      ipcRenderer.on('win:maximized', (_e, max: boolean) => cb(max));
    },
  },
});
