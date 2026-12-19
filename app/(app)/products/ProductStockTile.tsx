'use client';

import { useEffect, useState } from 'react';

interface Level {
  store_id: string; store_name: string; quantity: string; unit: string | null;
  min_stock: string | null; max_stock: string | null;
}

/**
 * Tuile compacte de stock sur la fiche produit (onglet Détails, au-dessus de
 * la photo) : la quantité en stock sans avoir à ouvrir l'onglet Stock, et un
 * accès direct à l'onglet Mouvement de stock pour la corriger.
 *
 * Même source que l'onglet Stock (ProductStock.tsx) : /api/stock/levels.
 */
export default function ProductStockTile({ productId, storeId, onOpenMovement }: {
  productId: string;
  storeId?: string;
  onOpenMovement: () => void;
}) {
  const [levels, setLevels] = useState<Level[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const qs = new URLSearchParams({ product_id: productId });
    if (storeId) qs.set('store_id', storeId);
    fetch(`/api/stock/levels?${qs.toString()}`)
      .then((r) => (r.ok ? r.json() : { levels: [] }))
      .then((j) => { if (!cancelled) setLevels(j.levels ?? []); })
      .catch(() => { if (!cancelled) setLevels([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [productId, storeId]);

  const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/\.?0+$/, ''));
  const total = levels.reduce((s, l) => s + Number(l.quantity), 0);
  const unit = levels[0]?.unit ?? null;
  // Badge : vert pâle dès que du stock est disponible, rouge à 0 ou en
  // négatif — un repère immédiat, sans avoir à lire le chiffre.
  const hasStock = levels.length > 0;
  const positive = hasStock && total > 0;

  return (
    <section className={`rounded-xl border p-3 sm:p-4 ${
      !hasStock ? 'border-border bg-white'
      : positive ? 'border-success/20 bg-success/10'
      : 'border-danger/20 bg-danger/10'
    }`}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold text-ink">Stock</h3>
          {loading ? (
            <p className="mt-1 text-sm text-ink-soft">Chargement…</p>
          ) : levels.length === 0 ? (
            <p className="mt-1 text-sm text-ink-soft">
              Aucun stock enregistré{storeId ? ' dans cette boutique' : ''}.
            </p>
          ) : (
            <p className={`mt-1 text-2xl font-semibold tabular-nums ${
              positive ? 'text-success' : 'text-danger'
            }`}>
              {fmt(total)}{unit ? ` ${unit}` : ''}
              {!storeId && levels.length > 1 && (
                <span className="ml-2 text-xs font-normal text-ink-soft">
                  ({levels.length} boutiques)
                </span>
              )}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onOpenMovement}
          className="btn-soft h-10 px-3 text-sm shrink-0"
          title="Voir et corriger le stock (réception, casse, inventaire…)"
        >
          Mouvement
        </button>
      </div>
    </section>
  );
}
