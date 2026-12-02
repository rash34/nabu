import type { AgentEvent, RpcMethod, RpcMethods } from '@nabu/shared';
import { t } from './i18n';

declare global {
  interface Window {
    nabu: {
      getConnection: () => Promise<{ port: number; token: string; url?: string }>;
      onReconnect: (cb: (c: { port: number; token: string }) => void) => void;
      notify: (title: string, body: string) => void;
      setLocale: (locale: string) => void;
      platform: string;
      /** Desktop only; the phone page has no folder picker. */
      pickFolder?: () => Promise<string | null>;
      window: {
        minimize: () => void;
        toggleMaximize: () => void;
        close: () => void;
        isMaximized: () => Promise<boolean>;
        onMaximized: (cb: (max: boolean) => void) => void;
      };
    };
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

class Client {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(e: AgentEvent) => void>();
  private statusListeners = new Set<(connected: boolean) => void>();
  private ready: Promise<void> | null = null;
  private target: string | null = null;

  async connect(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const { port, token, url } = await window.nabu.getConnection();
      await this.open(port, token, url);
    })();
    window.nabu.onReconnect(({ port, token }) => {
      // Only reconnect when agentd actually restarted (new port/token); a second socket
      // to the same agentd would deliver every event twice.
      if (`${port}:${token}` === this.target && this.ws && this.ws.readyState <= WebSocket.OPEN) return;
      this.ready = this.open(port, token);
    });
    return this.ready;
  }

  private open(port: number, token: string, url?: string): Promise<void> {
    const key = `${port}:${token}`;
    if (this.target === key && this.ws && this.ws.readyState <= WebSocket.OPEN && this.ready) return this.ready;
    this.target = key;
    const previous = this.ws;
    this.ws = null;
    if (previous) {
      previous.onclose = null;
      previous.onmessage = null;
      previous.close();
    }
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url ?? `ws://127.0.0.1:${port}?token=${token}`);
      // Track the socket while it is still connecting too: a reconnect signal that arrives before
      // it opens must not create a second socket (every streamed word would then arrive twice).
      this.ws = ws;
      ws.onopen = () => {
        if (this.ws !== ws) return ws.close();
        this.statusListeners.forEach((l) => l(true));
        resolve();
      };
      ws.onerror = () => reject(new Error(t('error.connect')));
      ws.onclose = () => {
        this.statusListeners.forEach((l) => l(false));
        this.pending.forEach((p) => p.reject(new Error(t('error.closed'))));
        this.pending.clear();
        // In a phone browser the socket drops when the screen locks or the network changes: retry.
        if (window.nabu.platform === 'web' && this.ws === ws) {
          this.ready = null;
          setTimeout(() => void this.connect().catch(() => undefined), 2000);
        }
      };
      ws.onmessage = (msg) => {
        if (this.ws !== ws) return; // superseded socket
        const data = JSON.parse(msg.data as string);
        if (data.event) {
          this.listeners.forEach((l) => l(data.event as AgentEvent));
          return;
        }
        const p = this.pending.get(data.id);
        if (!p) return;
        this.pending.delete(data.id);
        if (data.error) p.reject(new Error(data.error.message));
        else p.resolve(data.result);
      };
    });
  }

  async call<M extends RpcMethod>(method: M, ...args: RpcMethods[M]['params'] extends void ? [] : [RpcMethods[M]['params']]): Promise<RpcMethods[M]['result']> {
    await this.connect();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws!.send(JSON.stringify({ id, method, params: args[0] }));
    });
  }

  onEvent(l: (e: AgentEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onStatus(l: (connected: boolean) => void): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }
}

export const rpc = new Client();
