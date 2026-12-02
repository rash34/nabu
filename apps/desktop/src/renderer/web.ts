// In a phone browser (remote access) there is no Electron preload: provide the same bridge.
// The access key arrives in the link's #fragment (never sent to any server), is kept in
// localStorage and removed from the address bar.

const KEY = 'nabu.remoteKey';

if (!window.nabu) {
  const fromLink = /[#&]k=([A-Za-z0-9_-]{32,})/.exec(location.hash)?.[1];
  if (fromLink) {
    localStorage.setItem(KEY, fromLink);
    history.replaceState(null, '', location.pathname);
  }
  document.documentElement.classList.add('web');
  const noop = () => undefined;
  window.nabu = {
    getConnection: async () => {
      const token = localStorage.getItem(KEY);
      if (!token) throw new Error('Bu sayfayı Nabu’nun gönderdiği bağlantıyla açın.');
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      return { port: 0, token, url: `${proto}://${location.host}/ws?token=${encodeURIComponent(token)}` };
    },
    onReconnect: noop,
    notify: (title, body) => {
      if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body });
    },
    setLocale: noop,
    platform: 'web',
    window: { minimize: noop, toggleMaximize: noop, close: noop, isMaximized: async () => false, onMaximized: noop },
  };
}

export {};
