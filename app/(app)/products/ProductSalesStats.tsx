'use client';

import { useEffect, useState } from 'react';

interface Period { period_start: string; quantity: number }

function fmtWeekLabel(iso: string): string {
  const d = new Date(iso);
  return `Sem. du ${d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}`;
}
function fmtMonthLabel(iso: string): string {
  const d = new Date(iso);
  const s = d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function fmtQty(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/\.?0+$/, '');
}

/**
 * Bloc « Ventes » de la fiche produit (onglet Détails, sous la tuile Stock —
 * ProductStockTile.tsx, même style de carte) : quantité vendue par semaine (8
 * dernières) et par mois (6 derniers) — aide à anticiper le réassort.
 * Même source/isolation boutique que /api/products/[id]/history.
 */
export default function ProductSalesStats({ productId }: { productId: string }) {
  const [weekly, setWeekly] = useState<Period[]>([]);
  const [monthly, setMonthly] = useState<Period[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'week' | 'month'>('week');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/products/${productId}/sales-stats`)
      .then((r) => (r.ok ? r.json() : { weekly: [], monthly: [] }))
      .then((j) => {
        if (cancelled) return;
        setWeekly(j.weekly ?? []);
        setMonthly(j.monthly ?? []);
      })
      .catch(() => { if (!cancelled) { setWeekly([]); setMonthly([]); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [productId]);

  const rows = view === 'week' ? weekly : monthly;
  const max = Math.max(1, ...rows.map((r) => r.quantity));
  const empty = rows.every((r) => r.quantity === 0);

  return (
    <section className="rounded-xl border border-border bg-white p-3 sm:p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-ink">Ventes</h3>
        <div className="flex gap-1">
          {(['week', 'month'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                view === v ? 'bg-accent-soft text-accent-deep' : 'text-ink-soft hover:bg-gray-50'
              }`}
            >
              {v === 'week' ? 'Semaine' : 'Mois'}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <p className="mt-1 text-sm text-ink-soft">Chargement…</p>
      ) : empty ? (
        <p className="mt-1 text-sm text-ink-soft">
          Aucune vente sur {view === 'week' ? 'les 8 dernières semaines' : 'les 6 derniers mois'}.
        </p>
      ) : (
        <div className="mt-3 space-y-1.5">
          {rows.map((r) => (
            <div key={r.period_start} className="flex items-center gap-2 text-sm">
              <span className="w-28 shrink-0 text-ink-soft">
                {view === 'week' ? fmtWeekLabel(r.period_start) : fmtMonthLabel(r.period_start)}
              </span>
              <div className="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[color:var(--primary)]"
                  style={{ width: `${(r.quantity / max) * 100}%` }}
                />
              </div>
              <span className="w-10 shrink-0 text-right font-semibold tabular-nums">{fmtQty(r.quantity)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
