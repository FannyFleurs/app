'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Sélecteur de période par un UNIQUE calendrier : clic sur la date de
 * début, puis sur la date de fin (la période se surligne entre les deux au
 * survol) — plutôt que deux champs <input type="date"> indépendants, dont
 * chacun ouvre son propre calendrier natif sans lien visuel entre eux.
 */

const WD_SHORT = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
const MONTHS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

function parseISO(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
}
function toISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function frDate(s: string): string {
  return parseISO(s).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export default function DateRangePicker({ from, to, onChange, max }: {
  /** Bornes actuelles, au format aaaa-mm-jj. */
  from: string; to: string;
  onChange: (from: string, to: string) => void;
  /** Dernier jour sélectionnable (aaaa-mm-jj), ex. aujourd'hui. */
  max?: string;
}) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => {
    const d = parseISO(to || from);
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  // Tant que seule la date de début a été cliquée, la sélection reste
  // provisoire ici — le from/to du parent n'est mis à jour qu'au 2e clic.
  const [draftStart, setDraftStart] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setDraftStart(null);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  function openPicker() {
    setDraftStart(null);
    const d = parseISO(to || from);
    setViewMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    setOpen(true);
  }

  function pick(dateIso: string) {
    if (max && dateIso > max) return;
    if (!draftStart) { setDraftStart(dateIso); return; }
    const a = draftStart < dateIso ? draftStart : dateIso;
    const b = draftStart < dateIso ? dateIso : draftStart;
    onChange(a, b);
    setDraftStart(null);
    setOpen(false);
  }

  const selStart = draftStart ?? from;
  const selEndPreview = draftStart ? (hover ?? draftStart) : to;
  const rangeLo = selStart < selEndPreview ? selStart : selEndPreview;
  const rangeHi = selStart < selEndPreview ? selEndPreview : selStart;

  const firstWeekday = (viewMonth.getDay() + 6) % 7; // 0 = lundi
  const daysInMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => toISO(new Date(viewMonth.getFullYear(), viewMonth.getMonth(), i + 1))),
  ];

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        className="input h-9 inline-flex items-center gap-2 text-sm"
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        <span className="tabular-nums">{frDate(from)}</span>
        <span className="text-ink-soft">→</span>
        <span className="tabular-nums">{frDate(to)}</span>
      </button>

      {open && (
        <div
          className="absolute z-50 mt-1 card p-3 w-[280px] shadow-lg"
          onMouseLeave={() => setHover(null)}
        >
          <div className="flex items-center justify-between mb-2">
            <button type="button" className="btn-soft h-7 w-7 grid place-items-center" aria-label="Mois précédent"
              onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))}>
              ‹
            </button>
            <span className="text-sm font-semibold capitalize">{MONTHS[viewMonth.getMonth()]} {viewMonth.getFullYear()}</span>
            <button type="button" className="btn-soft h-7 w-7 grid place-items-center" aria-label="Mois suivant"
              onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))}>
              ›
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] text-ink-soft mb-1">
            {WD_SHORT.map((w, i) => <div key={i}>{w}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {cells.map((d, i) => {
              if (!d) return <div key={i} />;
              const disabled = !!max && d > max;
              const inRange = d >= rangeLo && d <= rangeHi;
              const isEdge = d === selStart || d === selEndPreview;
              return (
                <button
                  key={d}
                  type="button"
                  disabled={disabled}
                  onMouseEnter={() => { if (draftStart) setHover(d); }}
                  onClick={() => pick(d)}
                  className={`h-8 rounded-md text-xs tabular-nums transition-colors ${
                    disabled ? 'text-ink-soft/30 cursor-not-allowed' : 'hover:bg-gray-100'
                  } ${inRange && !isEdge ? 'bg-accent-soft' : ''} ${isEdge && !disabled ? 'font-semibold text-white' : ''}`}
                  style={isEdge && !disabled ? { backgroundColor: 'var(--primary)' } : undefined}
                >
                  {Number(d.slice(8, 10))}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-ink-soft">
            {draftStart ? 'Choisissez la date de fin.' : 'Choisissez la date de début.'}
          </p>
        </div>
      )}
    </div>
  );
}
