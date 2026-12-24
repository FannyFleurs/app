'use client';

import { useEffect, useState } from 'react';

function fmtQty(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/\.?0+$/, '');
}

/**
 * Tuile « Ventes » de la fiche produit (onglet Détails, sous la tuile Stock —
 * ProductStockTile.tsx, même style de carte) : quantité vendue sur la
 * semaine et le mois EN COURS, plus le TOTAL (toutes dates) — aide à
 * anticiper le réassort. Même source/isolation boutique que
 * /api/products/[id]/history.
 */
export default function ProductSalesStats({ productId }: { productId: string }) {
  const [week, setWeek] = useState(0);
  const [month, setMonth] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/products/${productId}/sales-stats`)
      .then((r) => (r.ok ? r.json() : { week: 0, month: 0, total: 0 }))
      .then((j) => {
        if (cancelled) return;
        setWeek(j.week ?? 0);
        setMonth(j.month ?? 0);
        setTotal(j.total ?? 0);
      })
      .catch(() => { if (!cancelled) { setWeek(0); setMonth(0); setTotal(0); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [productId]);

  return (
    <section className="rounded-xl border border-border bg-white p-3 sm:p-4">
      <h3 className="font-semibold text-ink">Ventes</h3>
      {loading ? (
        <p className="mt-1 text-sm text-ink-soft">Chargement…</p>
      ) : (
        <div className="mt-2 grid grid-cols-3 gap-3">
          <div>
            <p className="text-xs text-ink-soft">Semaine en cours</p>
            <p className="text-2xl font-semibold tabular-nums">{fmtQty(week)}</p>
          </div>
          <div>
            <p className="text-xs text-ink-soft">Mois en cours</p>
            <p className="text-2xl font-semibold tabular-nums">{fmtQty(month)}</p>
          </div>
          <div>
            <p className="text-xs text-ink-soft">Total</p>
            <p className="text-2xl font-semibold tabular-nums">{fmtQty(total)}</p>
          </div>
        </div>
      )}
    </section>
  );
}
