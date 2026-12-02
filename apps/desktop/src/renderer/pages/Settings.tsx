import type { MessageKey } from '../i18n/locales/en';
import { useEffect, useState } from 'react';
import type { Locale, ModelRole, ProviderId, Settings, StatusView } from '@nabu/shared';
import { rpc } from '../rpc';
import { Icon } from '../Icon';
import { LOCALES, seconds, setLocale, t } from '../i18n';

const ROLES: ModelRole[] = ['monitor', 'notice', 'reflect', 'chat', 'execute'];
const roleLabel = (r: ModelRole) => t(`role.${r}`);
const roleHint = (r: ModelRole) => t(`role.${r}.hint`);

const providers = (): { id: ProviderId; label: string }[] => [
  { id: 'ollama', label: t('provider.ollama') },
  { id: 'lmstudio', label: t('provider.lmstudio') },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' },
];

export function SettingsPage({ status }: { status: StatusView | null }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [anthropicKey, setAnthropicKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [tests, setTests] = useState<Partial<Record<ModelRole, string>>>({});
  const [saved, setSaved] = useState(false);

  const loadKeys = () => rpc.call('secrets.has', { keys: ['anthropic_api_key', 'openai_api_key'] }).then(setKeys);

  useEffect(() => {
    void rpc.call('settings.get').then(setSettings);
    void loadKeys();
  }, []);

  if (!settings) return <div className="page muted">{t('common.loading')}</div>;

  const ollamaModels = status?.providers.ollama.detail ? status.providers.ollama.detail.split(', ') : [];
  const lmstudioModels = status?.providers.lmstudio?.detail ? status.providers.lmstudio.detail.split(', ') : [];

  const save = async (patch: Partial<Settings>) => {
    const next = await rpc.call('settings.update', patch);
    setSettings(next);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const setRoute = (role: ModelRole, provider: ProviderId, model: string) =>
    save({ routes: { ...settings.routes, [role]: { provider, model } } });

  /** A model name that exists for the newly chosen provider (the old name belongs to the old one). */
  const defaultModel = (role: ModelRole, provider: ProviderId): string => {
    if (provider === 'anthropic') return role === 'execute' ? 'claude-opus-5-5' : role === 'monitor' ? 'claude-haiku-5-5' : 'claude-sonnet-5-5';
    if (provider === 'openai') return 'gpt-5';
    if (provider === 'lmstudio') return lmstudioModels.find((x) => /qwen3.*4b/i.test(x)) ?? lmstudioModels[0] ?? '';
    const preferred = role === 'monitor' || role === 'notice' ? ['qwen3:4b'] : ['qwen3:4b-instruct-2507-q4_K_M', 'qwen3:4b'];
    return preferred.find((x) => ollamaModels.includes(x)) ?? ollamaModels[0] ?? 'qwen3:4b';
  };

  const saveKey = async (key: 'anthropic_api_key' | 'openai_api_key', value: string) => {
    await rpc.call('secrets.set', { key, value: value.trim() || null });
    setAnthropicKey('');
    setOpenaiKey('');
    await loadKeys();
  };

  const test = async (role: ModelRole) => {
    setTests((x) => ({ ...x, [role]: t('settings.testing') }));
    const r = await rpc.call('models.test', { role });
    setTests((x) => ({ ...x, [role]: `${r.ok ? '✓' : '✕'} ${r.detail} (${seconds(r.ms / 1000)})` }));
  };

  return (
    <div className="page narrow">
      <header className="page-head">
        <div>
          <div className="eyebrow">{t('settings.eyebrow')}</div>
          <h1>{t('nav.settings')}</h1>
          <p className="muted">{t('settings.lead')}</p>
        </div>
        <span className="saved" role="status" aria-live="polite">{saved && (<><Icon name="check" size={16} /> {t('settings.saved')}</>)}</span>
      </header>

      <section className="card">
        <h3>
          <label htmlFor="lang-select">{t('settings.language')}</label>
        </h3>
        <p className="muted small">{t('settings.languageHint')}</p>
        <select
          id="lang-select"
          className="lang-select"
          value={settings.language}
          onChange={(e) => {
            const l = e.target.value as Locale;
            setLocale(l);
            void save({ language: l });
          }}
        >
          {LOCALES.map((l) => (
            <option key={l.code} value={l.code} lang={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </section>

      <section className="card send-mode" aria-labelledby="autonomy-title">
        <h3 id="autonomy-title">{t('autonomy.title')}</h3>
        <p className="muted small">{t('autonomy.lead')}</p>
        <div className="mode-options four" role="radiogroup" aria-labelledby="autonomy-title">
          {(['observer', 'advisor', 'assistant', 'autonomous'] as const).map((m) => (
            <label key={m} className={settings.defaultAutonomy === m ? 'mode-option on' : 'mode-option'}>
              <input type="radio" name="autonomy" checked={settings.defaultAutonomy === m} onChange={() => void save({ defaultAutonomy: m })} />
              <span>
                <b>{t(`autonomy.${m}` as MessageKey)}</b>
                <small className="muted">{t(`autonomy.${m}.hint` as MessageKey)}</small>
              </span>
            </label>
          ))}
        </div>
        <p className="muted small">{t('autonomy.where')}</p>
        {settings.defaultAutonomy === 'autonomous' && (
          <p className="warn small">
            <Icon name="alert" size={14} /> {t('send.autoWarn')}
          </p>
        )}
      </section>

      <section className="card">
        <h3>{t('settings.providers')}</h3>
        <div className="provider-row">
          <span className="provider-name">{t('provider.ollama')}</span>
          <span className={status?.providers.ollama.reachable ? 'status s-succeeded' : 'status s-failed'}>
            {status?.providers.ollama.reachable ? t('settings.running') : t('settings.notFound')}
          </span>
          <span className="muted small">{status?.providers.ollama.detail}</span>
        </div>
        <div className="provider-row">
          <span className="provider-name">{t('provider.lmstudio')}</span>
          <span className={status?.providers.lmstudio?.reachable ? 'status s-succeeded' : 'status s-failed'}>
            {status?.providers.lmstudio?.reachable ? t('settings.running') : t('settings.notFound')}
          </span>
          <span className="muted small">{status?.providers.lmstudio?.detail}</span>
        </div>
        <div className="provider-row">
          <span className="provider-name">Anthropic</span>
          <span className={keys.anthropic_api_key ? 'status s-succeeded' : 'status s-queued'}>{keys.anthropic_api_key ? t('settings.hasKey') : t('settings.noKey')}</span>
          <input type="password" aria-label={t('settings.apiKey', { provider: 'Anthropic' })} autoComplete="off" placeholder="sk-ant-…" value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} />
          <button className="btn ghost" onClick={() => saveKey('anthropic_api_key', anthropicKey)}>
            {anthropicKey ? t('common.save') : keys.anthropic_api_key ? t('common.delete') : t('common.save')}
          </button>
        </div>
        <div className="provider-row">
          <span className="provider-name">OpenAI</span>
          <span className={keys.openai_api_key ? 'status s-succeeded' : 'status s-queued'}>{keys.openai_api_key ? t('settings.hasKey') : t('settings.noKey')}</span>
          <input type="password" aria-label={t('settings.apiKey', { provider: 'OpenAI' })} autoComplete="off" placeholder="sk-…" value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} />
          <button className="btn ghost" onClick={() => saveKey('openai_api_key', openaiKey)}>
            {openaiKey ? t('common.save') : keys.openai_api_key ? t('common.delete') : t('common.save')}
          </button>
        </div>
        <p className="privacy"><Icon name="lock" size={16} /> {t('settings.keychain')}</p>
      </section>

      <section className="card">
        <h3>{t('settings.layers')}</h3>
        {ROLES.map((role) => {
          const route = settings.routes[role];
          const fb = settings.fallbacks[role];
          return (
            <div key={role} className="role-row">
              <div>
                <div className="role-title">{roleLabel(role)}</div>
                <div className="muted small">{roleHint(role)}</div>
                {fb && (
                  <div className="muted small">
                    {t('settings.fallback', { route: `${fb.provider}/${fb.model}` })}
                  </div>
                )}
              </div>
              <select aria-label={t('settings.providerOf', { role: roleLabel(role) })} value={route.provider} onChange={(e) => setRoute(role, e.target.value as ProviderId, defaultModel(role, e.target.value as ProviderId))}>
                {providers().map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <input
                aria-label={t('settings.modelOf', { role: roleLabel(role) })}
                list={route.provider === 'ollama' ? 'ollama-models' : route.provider === 'lmstudio' ? 'lmstudio-models' : undefined}
                defaultValue={route.model}
                key={`${role}-${route.provider}-${route.model}`}
                onBlur={(e) => e.target.value !== route.model && setRoute(role, route.provider, e.target.value.trim())}
              />
              <button className="btn ghost" onClick={() => test(role)}>
                {t('settings.test')}
              </button>
              {tests[role] && <div className="test-result" role="status">{tests[role]}</div>}
            </div>
          );
        })}
        <datalist id="ollama-models">
          {ollamaModels.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <datalist id="lmstudio-models">
          {lmstudioModels.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </section>

      <section className="card">
        <h3>{t('settings.budget')}</h3>
        <div className="row">
          <label>
            {t('settings.maxPush')}
            <input type="number" min={0} max={20} value={settings.dailyPushBudget} onChange={(e) => save({ dailyPushBudget: Number(e.target.value) })} />
          </label>
          <label>
            {t('settings.pollMinutes')}
            <input type="number" min={1} value={settings.emailPollMinutes} onChange={(e) => save({ emailPollMinutes: Number(e.target.value) })} />
          </label>
          <label>
            {t('settings.noticeMinutes')}
            <input type="number" min={5} value={settings.noticeIntervalMinutes} onChange={(e) => save({ noticeIntervalMinutes: Number(e.target.value) })} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={!settings.browserHeadless} onChange={(e) => save({ browserHeadless: !e.target.checked })} />
          {t('settings.browserVisible')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.localThinking} onChange={(e) => save({ localThinking: e.target.checked })} />
          {t('settings.localThinking')}
        </label>
      </section>
    </div>
  );
}
