import { useEffect, useState } from 'react';
import { t } from './i18n';

// Nabu's own window chrome: a draggable bar with custom window controls.
// On macOS the native traffic lights sit inset on the left, so we only draw the bar.

export function TitleBar({ connected, subtitle }: { connected: boolean; subtitle: string }) {
  const mac = window.nabu.platform === 'darwin';
  const [max, setMax] = useState(false);

  useEffect(() => {
    void window.nabu.window.isMaximized().then(setMax);
    window.nabu.window.onMaximized(setMax);
  }, []);

  return (
    <header className={mac ? 'titlebar mac' : 'titlebar'} onDoubleClick={() => window.nabu.window.toggleMaximize()}>
      <div className="tb-brand">
        <span className={connected ? 'tb-pulse on' : 'tb-pulse'} aria-hidden />
        <span className="tb-name">Nabu</span>
        <span className="tb-sep" aria-hidden>
          ·
        </span>
        <span className="tb-sub">{subtitle}</span>
      </div>
      {!mac && (
        <div className="tb-controls" onDoubleClick={(e) => e.stopPropagation()}>
          <button className="tb-btn" aria-label={t('win.minimize')} title={t('win.minimize')} onClick={() => window.nabu.window.minimize()}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <path d="M2 6.5h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
          <button
            className="tb-btn"
            aria-label={max ? t('win.restore') : t('win.maximize')}
            title={max ? t('win.restore') : t('win.maximize')}
            onClick={() => window.nabu.window.toggleMaximize()}
          >
            {max ? (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <rect x="2" y="4" width="6" height="6" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
                <path d="M4.5 2.5h4a1.5 1.5 0 0 1 1.5 1.5v4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <rect x="2" y="2" width="8" height="8" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            )}
          </button>
          <button className="tb-btn close" aria-label={t('win.closeHint')} title={t('win.closeHint')} onClick={() => window.nabu.window.close()}>
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
              <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}
    </header>
  );
}
