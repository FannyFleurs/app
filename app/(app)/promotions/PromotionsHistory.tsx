'use client';

import { useEffect, useState } from 'react';
import { confirmThemed } from '@/lib/ui/dialog';
import { formatEUR } from '@/lib/services/money';

interface Store { id: string; name: string }

interface HistoryItem {
  id: string; product_id: string; name: string; barcode: string | null;
  sale_price_ttc: number; discount_pct: number | null; printed: boolean;
  current_discount_type: 'percent' | 'amount' | null; current_discount_value: number | null;
}

interface HistoryBatch {
  id: string; op_name: string; starts_at: string; ends_at: string; status: 'pending' | 'printed';
  created_at: string; printed_at: string | null; store_id: string; store_name: string;
  items: HistoryItem[];
}

function frDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function statusBadge(status: 'pending' | 'printed') {
  return status === 'printed'
    ? <span className="chip bg-success/10 text-success">Imprimé</span>
    : <span className="chip bg-warning/10 text-warning">En attente</span>;
}

/**
 * Historique des opérations commerciales — TOUS les lots (en attente ou déjà
 * imprimés), avec le taux RÉELLEMENT appliqué à chaque article (instantané
 * figé, migration 0115 — pas la remise actuelle du produit, qui a pu
 * changer). Permet de supprimer un lot, ou de corriger le taux d'un article
 * et de le repasser en attente d'impression (reprend à la caisse, jamais
 * imprimé directement d'ici — voir /labels).
 */
export default function PromotionsHistory({ stores }: { stores: Store[] }) {
  const [storeId, setStoreId] = useState<string>('all');
  const [batches, setBatches] = useState<HistoryBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ batchId: string; productId: string; value: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    const qs = storeId !== 'all' ? `?store_id=${encodeURIComponent(storeId)}` : '';
    const r = await fetch(`/api/products/promo/history${qs}`, { cache: 'no-store' });
    if (r.ok) setBatches((await r.json()).batches ?? []);
    setLoading(false);
  }
  useEffect(() => { void load(); }, [storeId]);

  async function removeBatch(b: HistoryBatch) {
    const ok = await confirmThemed({
      title: 'Supprimer cette série d\'étiquettes ?',
      message: `« ${b.op_name} » — ${b.items.length} article${b.items.length > 1 ? 's' : ''}, ${frDate(b.starts_at)} au ${frDate(b.ends_at)}. Les remises déjà appliquées sur les articles ne sont PAS annulées : seule la trace de ce lot disparaît.`,
      confirmLabel: 'Supprimer', danger: true,
    });
    if (!ok) return;
    setBusyId(b.id);
    const r = await fetch(`/api/products/promo/history/${b.id}`, { method: 'DELETE' });
    if (r.ok) { setBatches((prev) => prev.filter((x) => x.id !== b.id)); setMsg('Lot supprimé.'); }
    else setMsg('Échec de la suppression.');
    setBusyId(null);
    setTimeout(() => setMsg(null), 4000);
  }

  async function saveEdit() {
    if (!editing) return;
    const pct = Number(editing.value.replace(',', '.'));
    if (!Number.isFinite(pct) || pct <= 0 || pct > 95) { setMsg('Taux invalide (1 à 95 %).'); return; }
    setBusyId(editing.productId);
    const r = await fetch(`/api/products/promo/history/${editing.batchId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: editing.productId, discount_pct: pct }),
    });
    if (r.ok) {
      setMsg('Remise modifiée. Reprenez l\'impression de cette étiquette depuis la caisse (page Étiquettes).');
      setEditing(null);
      await load();
    } else {
      setMsg('Échec de la modification.');
    }
    setBusyId(null);
    setTimeout(() => setMsg(null), 7000);
  }

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {stores.length > 1 && (
          <select className="input h-9" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="all">Toutes les boutiques</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </div>

      {msg && <div className="rounded-xl bg-accent-soft px-3 py-2 text-sm">{msg}</div>}

      {loading ? (
        <div className="text-sm text-ink-soft">Chargement…</div>
      ) : batches.length === 0 ? (
        <div className="rounded-xl border border-border bg-white px-4 py-6 text-sm text-ink-soft">
          Aucune opération commerciale enregistrée pour le moment.
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-white divide-y divide-border">
          {batches.map((b) => {
            const isOpen = open.has(b.id);
            const printedCount = b.items.filter((i) => i.printed).length;
            return (
              <div key={b.id}>
                <div className="flex items-center gap-3 px-3 py-2.5">
                  <button className="flex-1 min-w-0 flex items-center gap-2 text-left" onClick={() => toggle(b.id)}>
                    <span className="font-medium text-sm uppercase text-danger">{b.op_name}</span>
                    {statusBadge(b.status)}
                    <span className="text-xs text-ink-soft truncate">
                      {b.store_name} · Du {frDate(b.starts_at)} au {frDate(b.ends_at)} · {b.items.length} article{b.items.length > 1 ? 's' : ''}
                      {printedCount > 0 && printedCount < b.items.length ? ` (${printedCount} imprimé${printedCount > 1 ? 's' : ''})` : ''}
                    </span>
                  </button>
                  <button
                    className="btn-ghost text-xs text-danger disabled:opacity-50"
                    disabled={busyId === b.id}
                    onClick={() => void removeBatch(b)}
                  >
                    Supprimer
                  </button>
                </div>

                {isOpen && (
                  <div className="px-3 pb-3 space-y-1.5">
                    {b.items.map((it) => {
                      const isEditing = editing?.batchId === b.id && editing.productId === it.product_id;
                      const discounted = it.discount_pct != null
                        ? it.sale_price_ttc * (1 - it.discount_pct / 100)
                        : null;
                      return (
                        <div key={it.id} className="flex items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5 text-sm">
                          <span className="flex-1 min-w-0 truncate">{it.name}</span>
                          <span className="text-xs text-ink-soft">{formatEUR(it.sale_price_ttc)}</span>
                          {isEditing ? (
                            <>
                              <input
                                type="text" inputMode="decimal" className="input h-8 w-16 text-sm"
                                value={editing.value}
                                onChange={(e) => setEditing({ ...editing, value: e.target.value.replace(/[^0-9.,]/g, '') })}
                                autoFocus
                              />
                              <span className="text-xs text-ink-soft">%</span>
                              <button className="btn-primary h-8 px-2 text-xs" disabled={busyId === it.product_id} onClick={() => void saveEdit()}>
                                {busyId === it.product_id ? '…' : 'Valider et réimprimer'}
                              </button>
                              <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setEditing(null)}>Annuler</button>
                            </>
                          ) : (
                            <>
                              <span className="font-medium text-success">−{it.discount_pct ?? 0}%</span>
                              {discounted != null && <span className="font-semibold">{formatEUR(discounted)}</span>}
                              {it.printed ? (
                                <span className="chip bg-success/10 text-success">Imprimée</span>
                              ) : (
                                <span className="chip bg-warning/10 text-warning">Pas imprimée</span>
                              )}
                              <button
                                className="btn-ghost h-8 px-2 text-xs"
                                onClick={() => setEditing({ batchId: b.id, productId: it.product_id, value: String(it.discount_pct ?? '') })}
                              >
                                Modifier le taux
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
