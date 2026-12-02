import { useEffect, useRef, useState } from 'react';
import type { AutonomyLevel, EntityDetail, EntityView } from '@nabu/shared';
import { rpc } from '../rpc';
import { timeAgo } from '../util';
import { Icon } from '../Icon';
import { t } from '../i18n';
import type { MessageKey } from '../i18n/locales/en';
import { GoalCard } from './Goals';

export const LEVELS: AutonomyLevel[] = ['observer', 'advisor', 'assistant', 'autonomous'];

/** A compact level picker; "inherit" clears the override so the source's or the default applies. */
export function LevelSelect({
  value,
  effective,
  onChange,
  label,
}: {
  value: AutonomyLevel | null;
  effective?: AutonomyLevel;
  onChange: (l: AutonomyLevel | null) => void;
  label: string;
}) {
  return (
    <select className={`level-select lv-${value ?? effective ?? 'advisor'}`} aria-label={label} value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as AutonomyLevel | null)}>
      <option value="">{effective ? t('autonomy.inheritAs', { level: t(`autonomy.${effective}` as MessageKey) }) : t('autonomy.inherit')}</option>
      {LEVELS.map((l) => (
        <option key={l} value={l}>
          {t(`autonomy.${l}` as MessageKey)}
        </option>
      ))}
    </select>
  );
}

/** Bildiklerim: the people, firms and groups Nabu knows, what happened with them, and how much it may do there. */
export function WorldPage() {
  const [items, setItems] = useState<EntityView[]>([]);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void rpc.call('world.list', { query: q, all }).then(setItems).catch(() => undefined), 200);
    return () => clearTimeout(timer.current);
  }, [q, all]);

  const load = (id: string) => rpc.call('world.get', { id }).then(setDetail);
  useEffect(() => {
    if (selected) void load(selected);
    else setDetail(null);
  }, [selected]);

  return (
    <div className="page works">
      <header className="page-head">
        <div>
          <h1>{t('nav.world')}</h1>
          <p className="muted">{t('world.lead')}</p>
        </div>
      </header>
      <div className={selected ? 'works-body has-detail' : 'works-body'}>
        <nav className="works-list" aria-label={t('nav.world')}>
          <div className="world-search">
            <input type="search" placeholder={t('world.search')} aria-label={t('world.search')} value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="check">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {t('world.showAll')}
            </label>
          </div>
          <ul>
            {items.map((e) => (
              <li key={e.id}>
                <button className={e.id === selected ? 'work-item active' : 'work-item'} aria-current={e.id === selected ? 'true' : undefined} onClick={() => setSelected(e.id)}>
                  <span className={`avatar k-${e.kind}`} aria-hidden>
                    <Icon name={e.kind === 'group' ? 'chat' : 'people'} size={12} />
                  </span>
                  <span className="work-title">{e.name}</span>
                  <span className="work-meta">
                    {e.kind === 'group' ? t('world.group') : t('world.contact')} · {t('world.inConvos', { n: e.conversations })} · {timeAgo(e.lastSeen)}
                  </span>
                </button>
              </li>
            ))}
            {items.length === 0 && <li className="muted small pad">{t('world.empty')}</li>}
          </ul>
        </nav>
        <article className="work-detail">
          {!detail && (
            <div className="empty">
              <div className="empty-mark">
                <Icon name="people" size={24} />
              </div>
              <p>{t('world.pick')}</p>
            </div>
          )}
          {detail && <EntityPanel key={detail.id} d={detail} onBack={() => setSelected(null)} reload={() => load(detail.id)} />}
        </article>
      </div>
    </div>
  );
}

function EntityPanel({ d, onBack, reload }: { d: EntityDetail; onBack: () => void; reload: () => void }) {
  const [notes, setNotes] = useState(d.notes);
  const [saved, setSaved] = useState(false);
  const saveNotes = async () => {
    await rpc.call('world.note', { id: d.id, notes });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };
  return (
    <>
      <button className="btn ghost small-btn mobile-only mobile-back" onClick={onBack}>
        <Icon name="arrowRight" size={14} className="flip-back" /> {t('nav.world')}
      </button>
      <header className="work-head">
        <div className="work-head-meta">
          <span className="chip">
            <Icon name={d.kind === 'group' ? 'chat' : 'people'} size={14} /> {d.kind === 'group' ? t('world.group') : t('world.contact')}
          </span>
          <span className="muted small">
            {t('world.inConvos', { n: d.conversations })} · {t('works.messages', { n: d.mentions })} · {timeAgo(d.lastSeen)}
          </span>
        </div>
        <h2 className="work-name">{d.name}</h2>
        {d.emails.length > 0 && <p className="muted small mono">{d.emails.join(', ')}</p>}
      </header>

      <section className="world-block">
        <h3 className="block-title">
          <Icon name="file" size={16} /> {t('world.notes')}
        </h3>
        <textarea rows={3} value={notes} placeholder={t('world.notesPlaceholder')} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== d.notes && void saveNotes()} />
        <p className="muted small">{saved ? t('settings.saved') : t('world.notesHint')}</p>
      </section>

      <section className="world-block">
        <h3 className="block-title">
          <Icon name="chat" size={16} /> {t('world.conversations')}
        </h3>
        <p className="muted small">{t('world.levelHint')}</p>
        <ul className="convo-list">
          {d.conversationsList.map((c) => (
            <li key={`${c.sourceId}|${c.threadKey}`}>
              <Icon name={c.sourceKind === 'whatsapp' ? 'chat' : 'mail'} size={15} />
              <span className="convo-name">{c.name}</span>
              <span className="muted small">
                {t('works.messages', { n: c.messages })} · {timeAgo(c.lastAt)}
              </span>
              <LevelSelect
                label={t('autonomy.forConvo', { name: c.name })}
                value={c.level}
                effective={c.level ? undefined : c.effective}
                onChange={async (level) => {
                  await rpc.call('autonomy.set', { scope: `thread:${c.sourceId}|${c.threadKey}`, level });
                  reload();
                }}
              />
            </li>
          ))}
        </ul>
      </section>

      {d.goals.length > 0 && (
        <section className="world-block">
          <h3 className="block-title">
            <Icon name="check" size={16} /> {t('goals.title')}
          </h3>
          <div className="goals">
            {d.goals.map((g) => (
              <GoalCard key={g.id} g={g} />
            ))}
          </div>
        </section>
      )}

      {d.facts.length > 0 && (
        <section className="world-block">
          <h3 className="block-title">
            <Icon name="pulse" size={16} /> {t('world.facts')}
          </h3>
          <ul className="fact-list">
            {d.facts.map((f, i) => (
              <li key={i} className={f.importance >= 0.7 ? 'hi' : ''}>
                <span>{f.summary}</span>
                <span className="muted small">
                  {f.where} · {timeAgo(f.at)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
