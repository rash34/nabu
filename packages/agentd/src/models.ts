import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOllama } from 'ollama-ai-provider-v2';
import { extractReasoningMiddleware, wrapLanguageModel, type LanguageModel } from 'ai';
import type { ModelRole, ModelRoute, ProviderId, Settings } from '@nabu/shared';
import { getSecret } from './secrets.js';
import { m } from './i18n.js';

export class ProviderUnavailableError extends Error {}

function buildModel(route: ModelRoute, settings: Settings): LanguageModel {
  switch (route.provider) {
    case 'anthropic': {
      const apiKey = getSecret('anthropic_api_key');
      if (!apiKey) throw new ProviderUnavailableError(m('model.noKey', { provider: 'Anthropic' }));
      return createAnthropic({ apiKey })(route.model);
    }
    case 'openai': {
      const apiKey = getSecret('openai_api_key');
      if (!apiKey) throw new ProviderUnavailableError(m('model.noKey', { provider: 'OpenAI' }));
      return createOpenAI({ apiKey })(route.model);
    }
    case 'ollama': {
      // Native Ollama API (not the /v1 OpenAI shim): it lets us set num_ctx and turn thinking off.
      const baseURL = settings.ollamaBaseUrl.replace(/\/$/, '') + '/api';
      return createOllama({ baseURL, compatibility: 'strict' })(route.model);
    }
    case 'lmstudio': {
      // LM Studio speaks the OpenAI Chat Completions API and needs no real key. The context window is
      // fixed when the model is loaded in LM Studio; thinking models may write <think> into the text.
      const baseURL = settings.lmstudioBaseUrl.replace(/\/$/, '') + '/v1';
      const model = createOpenAI({ baseURL, apiKey: 'lm-studio', name: 'lmstudio' }).chat(route.model);
      return wrapLanguageModel({ model, middleware: extractReasoningMiddleware({ tagName: 'think' }) });
    }
  }
}

/** Models that run on this computer (Ollama, LM Studio): small, slow, and free. */
export const isLocal = (provider: ProviderId): boolean => provider === 'ollama' || provider === 'lmstudio';

/** Per-call provider options. Ollama defaults (4096 ctx, thinking on) are traps for agents (report §8). */
function providerOptionsFor(role: ModelRole, route: ModelRoute, settings: Settings): ProviderOptions {
  if (route.provider !== 'ollama') return {};
  return {
    ollama: {
      // Chat always thinks on Ollama: small reasoning models leak their thoughts into the answer
      // when thinking is "off", whereas with thinking on Ollama returns them on a separate channel.
      think: role === 'chat' || (settings.localThinking && role === 'execute'),
      options: { num_ctx: role === 'execute' || role === 'chat' ? settings.localExecuteContext : 8192 },
    },
  };
}

export type ProviderOptions = Record<string, Record<string, JSONLike>>;
type JSONLike = string | number | boolean | null | JSONLike[] | { [k: string]: JSONLike };

let ollamaCache: { at: number; ok: boolean; models: string[] } | null = null;

export async function ollamaStatus(settings: Settings): Promise<{ ok: boolean; models: string[] }> {
  if (ollamaCache && Date.now() - ollamaCache.at < 30_000) return ollamaCache;
  try {
    const res = await fetch(settings.ollamaBaseUrl.replace(/\/$/, '') + '/api/tags', { signal: AbortSignal.timeout(2000) });
    const json = (await res.json()) as { models?: { name: string }[] };
    ollamaCache = { at: Date.now(), ok: res.ok, models: (json.models ?? []).map((m) => m.name) };
  } catch {
    ollamaCache = { at: Date.now(), ok: false, models: [] };
  }
  return ollamaCache;
}

let lmstudioCache: { at: number; ok: boolean; models: string[] } | null = null;

export async function lmstudioStatus(settings: Settings): Promise<{ ok: boolean; models: string[] }> {
  if (lmstudioCache && Date.now() - lmstudioCache.at < 30_000) return lmstudioCache;
  try {
    const res = await fetch(settings.lmstudioBaseUrl.replace(/\/$/, '') + '/v1/models', { signal: AbortSignal.timeout(2000) });
    const json = (await res.json()) as { data?: { id: string }[] };
    // Embedding models cannot answer; they are listed too.
    const models = (json.data ?? []).map((m) => m.id).filter((id) => !/embed/i.test(id));
    lmstudioCache = { at: Date.now(), ok: res.ok, models };
  } catch {
    lmstudioCache = { at: Date.now(), ok: false, models: [] };
  }
  return lmstudioCache;
}

export function providerConfigured(provider: ProviderId): boolean {
  if (provider === 'anthropic') return getSecret('anthropic_api_key') !== null;
  if (provider === 'openai') return getSecret('openai_api_key') !== null;
  return true;
}

async function routeUsable(route: ModelRoute, settings: Settings): Promise<boolean> {
  if (route.provider === 'ollama') {
    const s = await ollamaStatus(settings);
    return s.ok && s.models.includes(route.model);
  }
  if (route.provider === 'lmstudio') {
    const s = await lmstudioStatus(settings);
    return s.ok && s.models.includes(route.model);
  }
  return providerConfigured(route.provider);
}

/**
 * Resolve the model for a role: the primary route if usable, otherwise the fallback.
 * Returns the route actually chosen so callers can record which model did the work.
 */
export async function modelFor(
  role: ModelRole,
  settings: Settings,
): Promise<{ model: LanguageModel; route: ModelRoute; providerOptions: ProviderOptions }> {
  const candidates = [settings.routes[role], settings.fallbacks[role]].filter((r): r is ModelRoute => !!r);
  for (const route of candidates) {
    if (await routeUsable(route, settings)) {
      return { model: buildModel(route, settings), route, providerOptions: providerOptionsFor(role, route, settings) };
    }
  }
  // Last resort: a model that is actually installed locally (Ollama first, then LM Studio) (prefer the known-good chat model),
  // so a mistyped or missing model name does not stop the work.
  const local = await ollamaStatus(settings);
  if (local.ok && local.models.length) {
    const preferred = ['qwen3:4b-instruct-2507-q4_K_M', 'qwen3:4b'].find((x) => local.models.includes(x)) ?? local.models[0];
    const route: ModelRoute = { provider: 'ollama', model: preferred };
    return { model: buildModel(route, settings), route, providerOptions: providerOptionsFor(role, route, settings) };
  }
  const studio = await lmstudioStatus(settings);
  if (studio.ok && studio.models.length) {
    const route: ModelRoute = { provider: 'lmstudio', model: studio.models[0]! };
    return { model: buildModel(route, settings), route, providerOptions: providerOptionsFor(role, route, settings) };
  }
  const tried = candidates.map((r) => `${r.provider}/${r.model}`).join(', ');
  throw new ProviderUnavailableError(m('model.none', { role, tried }));
}
