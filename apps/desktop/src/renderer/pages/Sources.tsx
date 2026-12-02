import { ProjectsSection } from './Projects';
import { LevelSelect } from './World';
import { useEffect, useRef, useState } from 'react';
import type { AutonomyLevel, EmailSourceConfig, SourceView } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon } from '../Icon';
import { RichText } from '../RichText';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';

// Common IMAP presets so non-technical users don't need to know server names.
const PRESETS: Record<string, Pick<EmailSourceConfig, 'host' | 'port' | 'secure'> & { hint: MessageKey; link?: { label: MessageKey; url: string } }> = {
  gmail: { host: 'imap.gmail.com', port: 993, secure: true, hint: 'sources.gmailHint', link: { label: 'sources.gmailLink', url: 'https://myaccount.google.com/apppasswords' } },
  outlook: { host: 'outlook.office365.com', port: 993, secure: true, hint: 'sources.outlookHint', link: { label: 'sources.outlookLink', url: 'https://account.live.com/proofs/AppPassword' } },
  yandex: { host: 'imap.yandex.com', port: 993, secure: true, hint: 'sources.yandexHint' },
  yahoo: { host: 'imap.mail.yahoo.com', port: 993, secure: true, hint: 'sources.yahooHint' },
  other: { host: '', port: 993, secure: true, hint: 'sources.otherHint' },
};

export function SourcesPage() {
  const [sources, setSources] = useState<SourceView[]>([]);
  const [adding, setAdding] = useState<null | 'email' | 'whatsapp'>(null);
  const load = () => rpc.call('sources.list').then(setSources);
  const [levels, setLevels] = useState<Record<string, AutonomyLevel>>({});
  const [defaultLevel, setDefaultLevel] = useState<AutonomyLevel>('advisor');
  const loadLevels = () => rpc.call('autonomy.list').then(setLevels).catch(() => undefined);
  useEffect(() => {
    void loadLevels();
    void rpc.call('settings.get').then((x) => setDefaultLevel(x.defaultAutonomy)).catch(() => undefined);
  }, []);

  useEffect(() => {
    void load();
    return rpc.onEvent((e) => {
      if (e.type === 'source.updated') void load();
    });
  }, []);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">{t('sources.eyebrow')}</div>
          <h1>{t('nav.sources')}</h1>
          <p className="privacy">
            <Icon name="lock" size={16} /> {t('sources.privacy')}
          </p>
        </div>
        {!adding && (
          <div className="head-actions">
            <button className="btn ghost" onClick={() => setAdding('whatsapp')}>
              <Icon name="chat" /> {t('sources.addWhatsApp')}
            </button>
            <button className="btn primary" onClick={() => setAdding('email')}>
              <Icon name="plus" /> {t('sources.addEmail')}
            </button>
          </div>
        )}
      </header>
      {adding === 'email' && <AddEmail onDone={() => { setAdding(null); void load(); }} />}
      {adding === 'whatsapp' && <AddWhatsApp onDone={() => { setAdding(null); void load(); }} />}
      <div className="cards">
        {sources.filter((s) => s.status !== 'pairing').map((s) => (
          <article key={s.id} className={`card ${s.status === 'error' ? 'tone-danger' : 'tone-ok'}`}>
            <div className="card-top">
              <span className="chip">
                {s.kind === 'whatsapp' ? (
                  <>
                    <Icon name="chat" size={14} /> {t('sources.whatsapp')}
                  </>
                ) : (
                  <>
                    <Icon name="mail" size={14} /> {t('sources.email')}
                  </>
                )}
              </span>
              <span className={s.status === 'error' ? 'status s-failed' : 'status s-succeeded'}>{s.status === 'error' ? t('sources.error') : t('sources.active')}</span>
            </div>
            <h3>{s.displayName}</h3>
            <p className="muted small">
              {s.kind === 'whatsapp' ? (s.config.phone ? `+${s.config.phone}` : t('sources.whatsapp')) : `${s.config.user} · ${s.config.host}`} ·{' '}
              {t('sources.lastCheck', { when: timeAgo(s.lastSyncAt) })}
            </p>
            {s.lastError && (
              <div className="error small" role="alert">
                <Icon name="alert" size={16} /> {s.lastError}
              </div>
            )}
            <div className="actions">
              <span className="field-label small">{t('autonomy.here')}</span>
              <LevelSelect
                label={t('autonomy.forConvo', { name: s.displayName })}
                value={levels[`source:${s.id}`] ?? null}
                effective={levels[`source:${s.id}`] ? undefined : defaultLevel}
                onChange={async (level) => {
                  await rpc.call('autonomy.set', { scope: `source:${s.id}`, level });
                  void loadLevels();
                }}
              />
              <span className="spacer" />
              <button
                className="btn quiet small-btn danger-text"
                onClick={async () => {
                  if (confirm(t('sources.confirmRemove', { name: s.displayName }))) {
                    await rpc.call('sources.remove', { id: s.id });
                    void load();
                  }
                }}
              >
                <Icon name="trash" size={16} /> {t('sources.remove')}
              </button>
            </div>
          </article>
        ))}
        {sources.length === 0 && !adding && (
          <div className="empty">
            <div className="empty-mark">
              <Icon name="plug" size={24} />
            </div>
            <h3>{t('sources.emptyTitle')}</h3>
            <p>{t('sources.emptyLead')}</p>
            <div className="head-actions center">
              <button className="btn ghost" onClick={() => setAdding('whatsapp')}>
                <Icon name="chat" /> {t('sources.addWhatsApp')}
              </button>
              <button className="btn primary" onClick={() => setAdding('email')}>
                <Icon name="mail" /> {t('common.connectEmail')}
              </button>
            </div>
          </div>
        )}
      </div>
      <ProjectsSection />
      <p className="soon small">
        <Icon name="spark" size={16} /> {t('sources.soon')}
      </p>
    </div>
  );
}

function AddEmail({ onDone }: { onDone: () => void }) {
  const [preset, setPreset] = useState<keyof typeof PRESETS>('gmail');
  const [displayName, setDisplayName] = useState(() => t('sources.defaultName'));
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [host, setHost] = useState(PRESETS.gmail.host);
  const [port, setPort] = useState(993);
  const [initialDays, setInitialDays] = useState(14);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = (p: keyof typeof PRESETS) => {
    setPreset(p);
    setHost(PRESETS[p].host);
    setPort(PRESETS[p].port);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await rpc.call('sources.addEmail', {
        displayName,
        password,
        config: { host, port, secure: port === 993, user, mailbox: 'INBOX', initialDays },
      });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card form">
      <h3>{t('sources.connectTitle')}</h3>
      <div className="seg" role="group" aria-label={t('sources.provider')}>
        {Object.keys(PRESETS).map((p) => (
          <button
            key={p}
            className={p === preset ? 'seg-btn active' : 'seg-btn'}
            aria-pressed={p === preset}
            onClick={() => choose(p as keyof typeof PRESETS)}
          >
            {p === 'other' ? t('sources.other') : p[0].toUpperCase() + p.slice(1)}
          </button>
        ))}
      </div>
      <p className="muted small">
        {t(PRESETS[preset].hint)}{' '}
        {PRESETS[preset].link && (
          <a className="ext-link" href={PRESETS[preset].link!.url} target="_blank" rel="noreferrer">
            {t(PRESETS[preset].link!.label)} ↗
          </a>
        )}
      </p>
      <label>
        {t('sources.name')}
        <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      </label>
      <label>
        {t('sources.address')}
        <input type="email" autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} placeholder={t('sources.addressPlaceholder')} />
      </label>
      <label>
        {t('sources.password')}
        <input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {preset === 'other' && (
        <div className="row">
          <label>
            {t('sources.imapHost')}
            <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.firma.com" />
          </label>
          <label>
            {t('sources.port')}
            <input type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} />
          </label>
        </div>
      )}
      <label>
        {t('sources.initialDays')}
        <input type="number" min={1} max={90} value={initialDays} onChange={(e) => setInitialDays(Number(e.target.value))} />
      </label>
      <p className="privacy">
        <Icon name="lock" size={16} /> {t('sources.readOnly')}
      </p>
      {error && (
        <div className="error" role="alert">
          <Icon name="alert" size={16} />
          <span>
            <RichText text={error} />
          </span>
        </div>
      )}
      <div className="actions">
        <button className="btn primary" disabled={busy || !user || !password || !host} onClick={save} aria-busy={busy}>
          <Icon name="check" />
          {busy ? t('sources.connecting') : t('sources.connect')}
        </button>
        <button className="btn ghost" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}

/** Pair WhatsApp as a linked device by scanning a QR code with the phone. Read-only. */
function AddWhatsApp({ onDone }: { onDone: () => void }) {
  const [includeGroups, setIncludeGroups] = useState(false);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);

  useEffect(
    () =>
      rpc.onEvent((e) => {
        if (e.type === 'whatsapp.qr' && e.sourceId === idRef.current) setQr(e.qr);
        if (e.type === 'source.updated' && e.source.id === idRef.current && e.source.status === 'active') onDone();
        if (e.type === 'source.updated' && e.source.id === idRef.current && e.source.status === 'error') setError(e.source.lastError);
      }),
    [],
  );

  const start = async () => {
    setError(null);
    try {
      const s = await rpc.call('sources.addWhatsApp', { displayName: t('sources.waDefaultName'), includeGroups });
      idRef.current = s.id;
      setSourceId(s.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Leaving before the phone scanned the code removes the half-made source.
  const cancel = async () => {
    if (idRef.current) await rpc.call('sources.remove', { id: idRef.current }).catch(() => undefined);
    onDone();
  };

  return (
    <div className="card form">
      <h3>{t('sources.waTitle')}</h3>
      <p className="warn-note">
        <Icon name="alert" size={16} /> {t('sources.waWarning')}
      </p>
      {!sourceId && (
        <label className="check">
          <input type="checkbox" checked={includeGroups} onChange={(e) => setIncludeGroups(e.target.checked)} />
          {t('sources.waGroups')}
        </label>
      )}
      {sourceId && (
        <div className="qr-box">
          {qr ? <img src={qr} alt={t('sources.waScan')} width={240} height={240} /> : <div className="qr-wait">{t('sources.waWaiting')}</div>}
          <p>{t('sources.waScan')}</p>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          <Icon name="alert" size={16} /> {error}
        </div>
      )}
      <div className="actions">
        {!sourceId && (
          <button className="btn primary" onClick={start}>
            <Icon name="chat" /> {t('sources.waStart')}
          </button>
        )}
        <button className="btn ghost" onClick={cancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
