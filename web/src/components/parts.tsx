import type { ReactNode } from 'react';
import type { Route } from '../lib/hooks';
import { starPct, verdictName } from '../lib/derive';
import type { Verdict } from '../lib/types';

export function Header({ top, bottom }: { top: string; bottom: string }) {
  return (
    <header className="hdr">
      <div className="brand">
        <img src="/icon-192.png" alt="" width={32} height={32} />
        <span>Snostradamus</span>
      </div>
      <div className="upd">
        {top}
        <br />
        {bottom}
      </div>
    </header>
  );
}

/** Stars with partial fill: a gradient clipped to the glyphs. */
export function Stars({ value, color, size = 16 }: { value: number; color: string; size?: number }) {
  const pct = starPct(value);
  return (
    <span
      role="img"
      aria-label={`${value.toFixed(1)} out of 5`}
      className="stars"
      style={{ fontSize: size, letterSpacing: size >= 20 ? 3 : 2, backgroundImage: `linear-gradient(90deg, ${color} ${pct}%, var(--tan2) ${pct}%)` }}
    >
      ★★★★★
    </span>
  );
}

export const POWDER = 'var(--red)';
export const GROOMER = 'var(--blue)';

export function Chip({ verdict }: { verdict: Verdict }) {
  return <span className={`chip ${verdict}`}>{verdictName(verdict)}</span>;
}

export function Meter({ level }: { level: number }) {
  return (
    <span className="meter" aria-hidden="true">
      {[1, 2, 3, 4].map((i) => (
        <i key={i} className={i <= level ? 'on' : ''} />
      ))}
    </span>
  );
}

const icons: Record<Route, ReactNode> = {
  today: (
    <>
      <circle cx="12" cy="12" r="4.5" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
    </>
  ),
  outlook: (
    <>
      <rect x="4" y="5" width="16" height="15" />
      <path d="M4 10h16M8 3v4M16 3v4" />
    </>
  ),
  journal: (
    <>
      <path d="M5 4h11l3 3v13H5z" />
      <path d="M8.5 10h7M8.5 14h7M8.5 17h4" />
    </>
  ),
  trends: (
    <>
      <path d="M4 17l5-6 4 3 7-8" />
      <path d="M4 20h16" />
    </>
  ),
};

const LABELS: Record<Route, string> = { today: 'Today', outlook: 'Outlook', journal: 'Journal', trends: 'Trends' };

export function TabBar({ route }: { route: Route }) {
  return (
    <nav className="tabs" aria-label="Main">
      {(Object.keys(icons) as Route[]).map((r) => (
        <a key={r} href={`#/${r === 'today' ? '' : r}`} className={r === route ? 'on' : ''} aria-current={r === route ? 'page' : undefined}>
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            {icons[r]}
          </svg>
          {LABELS[r]}
        </a>
      ))}
    </nav>
  );
}

/** Red sun, navy ridge and a gondola hanging from its cable. */
export function Illustration() {
  return (
    <svg className="illus" aria-hidden="true" viewBox="0 0 390 250">
      <rect width="390" height="250" fill="#E9DEC8" />
      <line x1="0" y1="64" x2="270" y2="0" stroke="#25498A" strokeWidth="1.6" />
      <line x1="104" y1="39" x2="104" y2="54" stroke="#25498A" strokeWidth="1.6" />
      <rect x="94" y="54" width="20" height="15" fill="#CC2418" />
      <rect x="98" y="58" width="12" height="5" fill="#F7F2E8" />
      <circle cx="276" cy="112" r="76" fill="#CC2418" />
      <path d="M0 178 L52 138 L96 160 L158 104 L214 158 L270 128 L390 190 L390 250 L0 250Z" fill="#8199C0" />
      <path d="M70 250 L186 112 L224 156 L246 138 L330 250Z" fill="#14233B" />
      <path d="M186 112 L212 144 L192 154 L172 134Z" fill="#F7F2E8" />
      <path d="M246 138 L262 160 L248 166 L236 150Z" fill="#F7F2E8" />
      <path d="M0 204 L390 238 L390 250 L0 250Z" fill="#F7F2E8" />
    </svg>
  );
}

export function Loading() {
  return (
    <div className="state" role="status" aria-live="polite">
      <div className="label">One moment</div>
      <div className="skel" style={{ width: '60%' }} />
      <div className="skel" style={{ width: '85%' }} />
      <div className="skel" style={{ width: '40%' }} />
    </div>
  );
}

export function Empty({ title, children, onRetry }: { title: string; children: ReactNode; onRetry?: () => void }) {
  return (
    <div className="state">
      <div className="h1">{title}</div>
      <p>{children}</p>
      {onRetry && (
        <button type="button" className="btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
