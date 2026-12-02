import { EventEmitter } from 'node:events';
import type { ActivityItem, ActivityKind, AgentEvent } from '@nabu/shared';

class Bus extends EventEmitter {
  emitEvent(event: AgentEvent): void {
    this.emit('event', event);
  }
  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.on('event', listener);
    return () => this.off('event', listener);
  }
}

export const bus = new Bus();

// Recent activity for the panel ("reading the mail from X", "searching the web"), kept in memory.
const HISTORY = 300;
const history: ActivityItem[] = [];
let nextId = 1;

export function activity(kind: ActivityKind, params: ActivityItem['params'] = {}, tone: ActivityItem['tone'] = 'info'): void {
  // Untrusted text (subjects, titles) is only displayed; keep it short.
  const clean = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\s+/g, ' ').slice(0, 140) : v]));
  const item: ActivityItem = { id: nextId++, at: Date.now(), kind, params: clean, tone };
  history.push(item);
  if (history.length > HISTORY) history.shift();
  bus.emitEvent({ type: 'activity', item });
}

export function recentActivity(): ActivityItem[] {
  return [...history];
}

export function log(level: 'info' | 'warn' | 'error', message: string): void {
  const line = `[agentd] ${level.toUpperCase()} ${message}`;
  if (level === 'error') console.error(line);
  else console.log(line);
  bus.emitEvent({ type: 'log', level, message, at: Date.now() });
}
