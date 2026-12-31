'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PageHeader from '@/components/PageHeader';
import DateRangePicker from '@/components/DateRangePicker';
import { formatEUR } from '@/lib/services/money';
import {
  promoLabelHtml,
  type PromoLabelProduct, type PromoLabelSettings,
} from '@/lib/services/promo-label-print';
import PromotionsHistory from './PromotionsHistory';

interface Store { id: string; name: string }
interface Category { id: string; name: string }

interface ApiItem {
  id: string; name: string; barcode: string | null;
  sale_price_ttc: number; tax_rate: number; purchase_price_ht: number | null; margin_pct: number | null;
  stock_qty: number | null;
  discount_type: 'percent' | 'amount' | null; discount_value: number | null;
  discount_starts_at: string | null; discount_ends_at: string | null;
  sales_month: number; sales_prev_month: number; sales_total: number;
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y!, m! - 1, d! + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}
function frDateShort(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
}
function marginTone(rate: number | null): { bg: string; fg: string } {
  if (rate == null) return { bg: '#F1EFE7', fg: '#6B6B63' };
  if (rate >= 30) return { bg: '#E6EFE8', fg: '#1E7A4C' };
  if (rate >= 15) return { bg: '#FBF0DC', fg: '#8A5A12' };
  return { bg: '#F7E3E1', fg: '#B3261E' };
}
function pct(n: number): string {
  return `${n.toFixed(1).replace('.', ',')} %`;
}

/**
 * Opérations commerciales (soldes, déstockage, promotion ponctuelle…) :
 * sélection par catégorie des articles en stock, remise réglée ligne par
 * ligne, puis impression en masse des étiquettes (une par unité en stock).
 * Maquette validée : https://claude.ai/artifact/NpYZPzfR7BgSvEWVi8jWKy
 */
export default function PromotionsClient({ stores }: { stores: Store[] }) {
  const [tab, setTab] = useState<'prepare' | 'history'>('prepare');
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '');
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState<string>('all');
  const [inStockOnly, setInStockOnly] = useState(true);
  const [opName, setOpName] = useState('SOLDES');
  const [startsAt, setStartsAt] = useState(todayIso());
  const [endsAt, setEndsAt] = useState(addDaysIso(todayIso(), 30));
  const [codeKind, setCodeKind] = useState<'qr' | 'ean13'>('qr');
  // Dimensions réellement réglées (Réglages → Étiquettes) : l'aperçu doit
  // montrer le format qui imprimera réellement, pas un gabarit par défaut
  // arbitraire — l'impression se fait depuis la caisse, voir /labels.
  const [labelSize, setLabelSize] = useState({ width_mm: 50, height_mm: 30 });

  const [items, setItems] = useState<ApiItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [discountByProduct, setDiscountByProduct] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!storeId) return;
    void (async () => {
      const r = await fetch(`/api/categories?store_id=${encodeURIComponent(storeId)}`);
      if (r.ok) setCategories((await r.json()).categories ?? []);
    })();
  }, [storeId]);

  useEffect(() => {
    void (async () => {
      const r = await fetch('/api/settings/labels');
      if (r.ok) {
        const s = (await r.json()).settings as { width_mm: number; height_mm: number };
        setLabelSize({ width_mm: s.width_mm, height_mm: s.height_mm });
      }
    })();
  }, []);

  const loadItems = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    const qs = new URLSearchParams({ store_id: storeId, in_stock_only: inStockOnly ? '1' : '0' });
    if (categoryId !== 'all') qs.set('category_id', categoryId);
    const r = await fetch(`/api/products/promo?${qs.toString()}`, { cache: 'no-store' });
    if (r.ok) {
      const j = await r.json() as { items: ApiItem[] };
      setItems(j.items);
      // Pré-remplit le taux par ligne avec la remise en cours (si %), sinon 0 —
      // sans écraser une saisie déjà en cours sur cette boutique/catégorie.
      setDiscountByProduct((cur) => {
        const next = { ...cur };
        for (const it of j.items) {
          if (next[it.id] === undefined) {
            next[it.id] = it.discount_type === 'percent' ? (it.discount_value ?? 0) : 0;
          }
        }
        return next;
      });
    }
    setLoading(false);
  }, [storeId, categoryId, inStockOnly]);

  useEffect(() => { void loadItems(); }, [loadItems]);

  const dateLabel = `Du ${frDateShort(startsAt)} au ${frDateShort(endsAt)}`;

  const rows = useMemo(() => items.map((it) => {
    const discountPct = discountByProduct[it.id] ?? 0;
    const solde = Math.round(Math.max(0, it.sale_price_ttc * (1 - discountPct / 100)) * 100) / 100;
    const soldeHt = solde / (1 + it.tax_rate / 100);
    const marginAfter = it.purchase_price_ht != null && it.purchase_price_ht > 0 && soldeHt > 0
      ? ((soldeHt - it.purchase_price_ht) / soldeHt) * 100
      : it.margin_pct;
    return { ...it, discountPct, solde, marginAfter };
  }), [items, discountByProduct]);

  const selectedRows = useMemo(() => rows.filter((r) => checked.has(r.id)), [rows, checked]);

  function toggle(id: string) {
    setChecked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function selectAll() {
    setChecked(new Set(rows.map((r) => r.id)));
  }
  function deselectAll() {
    setChecked(new Set());
  }
  function setDiscount(id: string, v: number) {
    setDiscountByProduct((cur) => ({ ...cur, [id]: Math.max(0, Math.min(95, v)) }));
  }

  // Aperçu des étiquettes (même moteur que l'impression — pas un rendu séparé
  // qui pourrait diverger). Débouncé : la génération du QR est asynchrone.
  const [previewHtml, setPreviewHtml] = useState<Record<string, string>>({});
  const previewSeq = useRef(0);
  useEffect(() => {
    const seq = ++previewSeq.current;
    const t = setTimeout(() => {
      void (async () => {
        const settings: PromoLabelSettings = {
          widthMm: labelSize.width_mm, heightMm: labelSize.height_mm, opName, dateLabel, codeKind,
        };
        const entries = await Promise.all(selectedRows.map(async (r) => {
          const product: PromoLabelProduct = {
            name: r.name, barcode: r.barcode, sale_price_ttc: r.sale_price_ttc, discountPct: r.discountPct,
          };
          return [r.id, await promoLabelHtml(product, settings)] as const;
        }));
        if (seq !== previewSeq.current) return;
        setPreviewHtml(Object.fromEntries(entries));
      })();
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRows, opName, dateLabel, codeKind, labelSize]);

  // N'imprime JAMAIS depuis ce poste : l'imprimante d'étiquettes est reliée
  // à la caisse, pas à l'ordinateur de back-office (même principe que la
  // page Étiquettes classique). On enregistre seulement la remise et un lot
  // à reprendre depuis la caisse de LA boutique concernée.
  async function save() {
    if (selectedRows.length === 0) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch('/api/products/promo', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_id: storeId,
          op_name: opName,
          starts_at: startsAt,
          ends_at: endsAt,
          items: selectedRows.map((r) => ({ product_id: r.id, discount_pct: r.discountPct })),
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error === 'DATE_RANGE_INVALID' ? 'La date de fin doit être après la date de début.' : 'Échec de l\'enregistrement.');
        return;
      }
      const storeName = stores.find((s) => s.id === storeId)?.name ?? 'la boutique';
      setToast(`Remise enregistrée. Reprenez l'impression des étiquettes depuis la caisse de ${storeName} (page Étiquettes).`);
      setTimeout(() => setToast(null), 6000);
      await loadItems();
    } finally {
      setBusy(false);
    }
  }

  const totalLabelsToPrint = selectedRows.reduce((s, r) => s + Math.max(1, Math.round(r.stock_qty ?? 1)), 0);

  return (
    <div className="p-6 md:p-8 space-y-5">
      <PageHeader
        title="Opérations commerciales"
        subtitle="Soldes, déstockage, promotion ponctuelle… Sélectionnez par catégorie les articles en stock, réglez la remise ligne par ligne, puis enregistrez : l'impression des étiquettes (une par unité en stock) se reprend ensuite depuis la caisse de la boutique, page Étiquettes."
        actions={
          tab === 'prepare' ? (
            <button
              className="btn-primary disabled:opacity-50"
              disabled={busy || selectedRows.length === 0}
              onClick={() => void save()}
            >
              {busy ? 'Enregistrement…' : `Enregistrer (${selectedRows.length} article${selectedRows.length > 1 ? 's' : ''}, ${totalLabelsToPrint} étiquette${totalLabelsToPrint > 1 ? 's' : ''})`}
            </button>
          ) : undefined
        }
      />

      <div className="flex gap-1 rounded-xl bg-muted p-1 w-fit">
        <button
          className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${tab === 'prepare' ? 'bg-white shadow-sm text-ink' : 'text-ink-soft'}`}
          onClick={() => setTab('prepare')}
        >
          Préparer
        </button>
        <button
          className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${tab === 'history' ? 'bg-white shadow-sm text-ink' : 'text-ink-soft'}`}
          onClick={() => setTab('history')}
        >
          Historique
        </button>
      </div>

      {tab === 'history' && <PromotionsHistory stores={stores} />}

      {tab === 'prepare' && (
      <>
      {toast && <div className="rounded-xl bg-success/10 px-3 py-2 text-sm text-success">{toast}</div>}
      {error && <div className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</div>}

      <div className="flex flex-wrap items-center gap-2">
        {stores.length > 1 && (
          <select className="input h-9" value={storeId} onChange={(e) => { setStoreId(e.target.value); setChecked(new Set()); setDiscountByProduct({}); }}>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        <select className="input h-9" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="all">Toutes les catégories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm text-ink ml-1">
          <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} />
          En stock uniquement
        </label>
        <label className="flex items-center gap-2 text-sm text-ink-soft ml-2">
          <span>Nom de l&apos;opération</span>
          <input
            className="input h-9 w-32 uppercase font-semibold text-danger"
            value={opName}
            onChange={(e) => setOpName(e.target.value)}
            maxLength={16}
          />
        </label>
        <div className="flex items-center gap-2 text-sm text-ink-soft ml-2">
          <span>Période</span>
          <DateRangePicker from={startsAt} to={endsAt} onChange={(f, t) => { setStartsAt(f); setEndsAt(t); }} />
        </div>
        <div className="flex items-center gap-1 text-xs ml-auto">
          <button type="button" className="text-accent-deep hover:underline" onClick={selectAll}>Tout cocher</button>
          <span className="text-ink-soft">·</span>
          <button type="button" className="text-accent-deep hover:underline" onClick={deselectAll}>Tout décocher</button>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 pt-4 pb-2 text-[11px] uppercase tracking-widest text-ink-soft font-semibold">
          Articles {categoryId !== 'all' ? `— ${categories.find((c) => c.id === categoryId)?.name ?? ''}` : ''}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-[10px] uppercase tracking-wider text-ink-soft bg-gray-50">
                <Th w="4%"></Th>
                <Th w="22%">Article</Th>
                <Th w="6%">Stock</Th>
                <Th w="8%">Ce mois</Th>
                <Th w="7%">M-1</Th>
                <Th w="7%">Total</Th>
                <Th w="8%">Prix TTC</Th>
                <Th w="9%">Marge</Th>
                <Th w="9%">Remise</Th>
                <Th w="9%">Prix soldé</Th>
                <Th w="10%">Marge après</Th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={11} className="px-4 py-8 text-center text-ink-soft">Chargement…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={11} className="px-4 py-8 text-center text-ink-soft">Aucun article.</td></tr>
              ) : rows.map((r) => {
                const toneNow = marginTone(r.margin_pct);
                const toneAfter = marginTone(r.marginAfter);
                return (
                  <tr key={r.id} className="border-t border-border/60">
                    <Td><input type="checkbox" checked={checked.has(r.id)} onChange={() => toggle(r.id)} /></Td>
                    <Td><span className="block max-w-[260px] truncate">{r.name}</span></Td>
                    <Td right>{r.stock_qty ?? '—'}</Td>
                    <Td right>{r.sales_month}</Td>
                    <Td right>{r.sales_prev_month}</Td>
                    <Td right>{r.sales_total}</Td>
                    <Td right>{formatEUR(r.sale_price_ttc)}</Td>
                    <Td right>
                      <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: toneNow.bg, color: toneNow.fg }}>
                        {r.margin_pct != null ? pct(r.margin_pct) : '—'}
                      </span>
                    </Td>
                    <Td right>
                      <span className="inline-flex items-center gap-1 justify-end">
                        <input
                          type="number" min={0} max={95}
                          className="input h-7 w-14 text-right px-1.5"
                          value={r.discountPct}
                          onChange={(e) => setDiscount(r.id, Number(e.target.value))}
                        />
                        <span className="text-ink-soft text-xs">%</span>
                      </span>
                    </Td>
                    <Td right><span className="font-semibold">{formatEUR(r.solde)}</span></Td>
                    <Td right>
                      <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: toneAfter.bg, color: toneAfter.fg }}>
                        {r.marginAfter != null ? pct(r.marginAfter) : '—'}
                      </span>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card p-5">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-[11px] uppercase tracking-widest text-ink-soft font-semibold">Aperçu de l&apos;impression</h2>
          <div className="flex items-center gap-3">
            <span className="text-xs text-ink-soft">{selectedRows.length} article{selectedRows.length > 1 ? 's' : ''} sélectionné{selectedRows.length > 1 ? 's' : ''}</span>
            <div className="flex gap-1 text-xs">
              {(['qr', 'ean13'] as const).map((k) => (
                <button key={k} type="button" onClick={() => setCodeKind(k)}
                  className={`rounded-full px-2.5 py-1 border ${codeKind === k ? 'accent-bar text-white border-transparent' : 'bg-white border-border text-ink'}`}>
                  {k === 'qr' ? 'QR code' : 'EAN-13'}
                </button>
              ))}
            </div>
          </div>
        </div>
        {selectedRows.length === 0 ? (
          <p className="mt-3 text-sm text-ink-soft">Cochez des articles dans le tableau pour voir l&apos;aperçu des étiquettes.</p>
        ) : (
          <div className="mt-4 flex gap-3 overflow-x-auto pb-1">
            {selectedRows.map((r) => (
              <div
                key={r.id}
                className="shrink-0 rounded border border-border bg-white"
                style={{ width: '21mm', height: '12.6mm', overflow: 'hidden' }}
              >
                {previewHtml[r.id] ? (
                  <div
                    style={{ transform: 'scale(0.42)', transformOrigin: 'top left' }}
                    dangerouslySetInnerHTML={{ __html: previewHtml[r.id]! }}
                  />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}

function Th({ children, w }: { children?: React.ReactNode; w: string }) {
  return <th style={{ width: w }} className="text-left px-2.5 py-2 font-semibold whitespace-nowrap">{children}</th>;
}
function Td({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <td className={`px-2.5 py-1.5 ${right ? 'text-right tabular-nums' : ''}`}>{children}</td>;
}
