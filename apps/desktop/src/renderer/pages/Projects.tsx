import { useEffect, useState } from 'react';
import type { ProjectView } from '@nabu/shared';
import { rpc } from '../rpc';
import { Icon } from '../Icon';
import { t } from '../i18n';

/** The user's projects, kept fresh across pages. */
export function useProjects(): ProjectView[] {
  const [items, setItems] = useState<ProjectView[]>([]);
  useEffect(() => {
    void rpc.call('projects.list').then(setItems).catch(() => undefined);
  }, []);
  return items;
}

/** "Do it in a project": a small menu of the user's projects. Hidden when there are none. */
export function ProjectMenu({ projects, onPick, disabled, label }: { projects: ProjectView[]; onPick: (p: ProjectView) => void; disabled?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  if (!projects.length) return null;
  return (
    <div className="later" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button className="btn ghost" disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="list" size={16} /> {label ?? t('projects.doIn')}
      </button>
      {open && (
        <div className="later-menu project-menu" role="menu">
          {projects.map((p) => (
            <button
              key={p.id}
              role="menuitem"
              title={p.description}
              onClick={() => {
                setOpen(false);
                onPick(p);
              }}
            >
              <b>{p.name}</b>
              <span className="muted small">{p.isRepo ? t('projects.repo') : t('projects.folder')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Kaynaklar → Projeler: the folders and repos Nabu may work in, each with what it is. */
export function ProjectsSection() {
  const [items, setItems] = useState<ProjectView[]>([]);
  const [adding, setAdding] = useState(false);
  const load = () => rpc.call('projects.list').then(setItems);
  useEffect(() => {
    void load();
  }, []);
  return (
    <section className="projects" aria-label={t('projects.title')}>
      <div className="section-head">
        <div>
          <h2 className="section-title">
            {t('projects.title')} <span className="count">· {items.length}</span>
          </h2>
          <p className="muted small">{t('projects.lead')}</p>
        </div>
        {!adding && (
          <button className="btn ghost" onClick={() => setAdding(true)}>
            <Icon name="plus" /> {t('projects.add')}
          </button>
        )}
      </div>
      {adding && (
        <AddProject
          onDone={() => {
            setAdding(false);
            void load();
          }}
        />
      )}
      <div className="cards">
        {items.map((p) => (
          <article key={p.id} className="card tone-ok project">
            <div className="card-top">
              <span className="chip">
                <Icon name={p.isRepo ? 'list' : 'file'} size={14} /> {p.isRepo ? t('projects.repo') : t('projects.folder')}
              </span>
            </div>
            <h3>{p.name}</h3>
            <p className="muted small mono" title={p.path}>
              {p.path}
            </p>
            {p.description && <p>{p.description}</p>}
            <div className="actions">
              <span className="spacer" />
              <button
                className="btn quiet small-btn danger-text"
                onClick={async () => {
                  if (confirm(t('projects.confirmRemove', { name: p.name }))) {
                    await rpc.call('projects.delete', { id: p.id });
                    void load();
                  }
                }}
              >
                <Icon name="trash" size={16} /> {t('sources.remove')}
              </button>
            </div>
          </article>
        ))}
        {items.length === 0 && !adding && <p className="muted small">{t('projects.empty')}</p>}
      </div>
    </section>
  );
}

function AddProject({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const native = typeof window.nabu?.pickFolder === 'function';
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await rpc.call('projects.create', { name, path, description });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card add-project"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        <span>{t('projects.name')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('projects.namePlaceholder')} required />
      </label>
      <label>
        <span>{t('projects.path')}</span>
        <div className="picker-row">
          <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\\Users\\…\\crm" required />
          {native && (
            <button
              type="button"
              className="btn ghost small-btn"
              onClick={async () => {
                const p = await window.nabu.pickFolder!();
                if (p) setPath(p);
              }}
            >
              <Icon name="file" size={14} /> {t('projects.pick')}
            </button>
          )}
        </div>
      </label>
      <label>
        <span>{t('projects.description')}</span>
        <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('projects.descriptionPlaceholder')} />
        <small className="muted">{t('projects.descriptionHint')}</small>
      </label>
      {error && (
        <div className="error" role="alert">
          <Icon name="alert" /> {error}
        </div>
      )}
      <div className="actions">
        <button className="btn primary" type="submit" disabled={busy || !name.trim() || !path.trim()}>
          <Icon name="check" /> {t('projects.save')}
        </button>
        <button className="btn ghost" type="button" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
