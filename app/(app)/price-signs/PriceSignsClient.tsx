'use client';

import { useEffect, useMemo, useState } from 'react';
import PageHeader from '@/components/PageHeader';
import EmptyState from '@/components/EmptyState';
import { formatEUR } from '@/lib/services/money';
import { PRICE_SIGN_FONTS, DEFAULT_PRICE_SIGN_FONT_KEY, findPriceSignFont, priceSignFontFaceCss } from '@/lib/price-signs/fonts';
import { PRICE_SIGN_PAPERS, paginateSigns, type PriceSignPaperSize } from '@/lib/price-signs/layout';

interface Store { id: string; name: string }
interface Category { id: string; name: string }
interface Product { id: string; name: string; sale_price_ttc: number; category_id: string | null }

/**
 * Affiches prix (back-office) : choisir une catégorie, cocher les articles à
 * imprimer, choisir la police et le format papier (A4/A5), avec un aperçu
 * EXACTEMENT ce qui s'imprime (même DOM affiché à l'écran et à l'impression —
 * voir fiscal/attestation pour la même technique), pas un rendu séparé qui
 * pourrait diverger.
 */
export default function PriceSignsClient({ stores }: { stores: Store[] }) {
  const [storeId, setStoreId] = useState<string>(stores[0]?.id ?? '');
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [categoryId, setCategoryId] = useState<string>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [fontKey, setFontKey] = useState<string>(DEFAULT_PRICE_SIGN_FONT_KEY);
  const [paper, setPaper] = useState<PriceSignPaperSize>('A4');

  useEffect(() => {
    if (!storeId) return;
    setLoading(true);
    void (async () => {
      const [catsRes, prodRes] = await Promise.all([
        fetch(`/api/categories?store_id=${encodeURIComponent(storeId)}`),
        fetch(`/api/products?store_id=${encodeURIComponent(storeId)}`),
      ]);
      if (catsRes.ok) setCategories((await catsRes.json()).categories ?? []);
      if (prodRes.ok) {
        const j = await prodRes.json();
        setProducts((j.products as Array<Record<string, unknown>>).map((p) => ({
          id: String(p.id), name: String(p.name),
          sale_price_ttc: Number(p.sale_price_ttc),
          category_id: (p.category_id as string) ?? null,
        })));
      }
      setLoading(false);
    })();
  }, [storeId]);

  const filteredProducts = useMemo(
    () => (categoryId === 'all' ? products : products.filter((p) => p.category_id === categoryId)),
    [products, categoryId],
  );

  function toggleSelect(id: string) {
    setSelectedIds((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function selectAllFiltered() {
    setSelectedIds((cur) => {
      const next = new Set(cur);
      for (const p of filteredProducts) next.add(p.id);
      return next;
    });
  }
  function deselectAllFiltered() {
    setSelectedIds((cur) => {
      const next = new Set(cur);
      for (const p of filteredProducts) next.delete(p.id);
      return next;
    });
  }

  // Ordre catalogue (déjà trié par nom côté API) : stable, pas l'ordre de clic.
  const selectedProducts = useMemo(
    () => products.filter((p) => selectedIds.has(p.id)),
    [products, selectedIds],
  );
  const pages = useMemo(() => paginateSigns(selectedProducts, paper), [selectedProducts, paper]);
  const dims = PRICE_SIGN_PAPERS[paper];
  const font = findPriceSignFont(fontKey);

  return (
    <div className="p-6 md:p-8 space-y-5">
      {/* Polices auto-hébergées (public/fonts/price-signs) — chargées une fois
          pour la page entière, utilisées à la fois par le sélecteur (chaque
          option dans sa propre police) et par l'aperçu/impression. */}
      <style dangerouslySetInnerHTML={{ __html: priceSignFontFaceCss() }} />
      {/* Même technique que fiscal/attestation : on imprime le DOM affiché à
          l'écran, pas un rendu séparé — l'aperçu EST ce qui s'imprime. */}
      <style
        dangerouslySetInnerHTML={{
          __html: `
@media print {
  body * { visibility: hidden !important; }
  #price-signs-print, #price-signs-print * { visibility: visible !important; }
  #price-signs-print { position: absolute; left: 0; top: 0; }
  .no-print { display: none !important; }
  .sign-page { box-shadow: none !important; margin: 0 !important; }
  @page { size: ${dims.widthMm}mm ${dims.heightMm}mm; margin: 0; }
}
`,
        }}
      />

      <PageHeader
        title="Affiches prix"
        subtitle="Choisissez une catégorie, cochez les articles à afficher, puis imprimez une planche d'affiches (nom + prix)."
        actions={
          <button className="btn-primary no-print" disabled={selectedProducts.length === 0} onClick={() => window.print()}>
            🖨 Imprimer ({selectedProducts.length})
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-5 items-start">
        <div className="no-print space-y-4">
          {stores.length > 1 && (
            <div>
              <label className="text-sm font-medium text-ink-soft">Boutique</label>
              <select className="input mt-1" value={storeId} onChange={(e) => { setStoreId(e.target.value); setSelectedIds(new Set()); }}>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}

          <div>
            <label className="text-sm font-medium text-ink-soft">Format papier</label>
            <div className="mt-1 flex gap-1.5">
              {(['A4', 'A5'] as const).map((p) => (
                <button key={p} type="button" onClick={() => setPaper(p)}
                  className={`rounded-full px-3 py-1.5 text-sm border transition-colors ${
                    paper === p ? 'accent-bar text-white border-transparent' : 'bg-white border-border text-ink hover:bg-gray-50'
                  }`}>
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="text-sm font-medium text-ink-soft">Police</label>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {PRICE_SIGN_FONTS.map((f) => (
                <button key={f.key} type="button" onClick={() => setFontKey(f.key)}
                  style={{ fontFamily: f.family }}
                  className={`rounded-xl px-2.5 py-2 text-sm border text-left transition-colors truncate ${
                    fontKey === f.key ? 'border-ink bg-gray-50' : 'border-border bg-white hover:bg-gray-50'
                  }`}
                  title={f.label}>
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium text-ink-soft">Catégorie</label>
              <div className="flex gap-1 text-xs">
                <button type="button" className="text-accent-deep hover:underline" onClick={selectAllFiltered}>Tout cocher</button>
                <span className="text-ink-soft">·</span>
                <button type="button" className="text-accent-deep hover:underline" onClick={deselectAllFiltered}>Tout décocher</button>
              </div>
            </div>
            <select className="input mt-1" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="all">Toutes les catégories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>

          <div className="card max-h-[50vh] overflow-y-auto divide-y divide-border">
            {loading ? (
              <div className="p-4 text-sm text-ink-soft">Chargement…</div>
            ) : filteredProducts.length === 0 ? (
              <div className="p-4 text-sm text-ink-soft">Aucun article dans cette catégorie.</div>
            ) : (
              filteredProducts.map((p) => {
                const on = selectedIds.has(p.id);
                return (
                  <label key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50">
                    <span className="flex items-center gap-2 min-w-0">
                      <input type="checkbox" checked={on} onChange={() => toggleSelect(p.id)} />
                      <span className="truncate">{p.name}</span>
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">{formatEUR(p.sale_price_ttc)}</span>
                  </label>
                );
              })
            )}
          </div>
        </div>

        <div className="min-w-0">
          {selectedProducts.length === 0 ? (
            <div className="no-print">
              <EmptyState icon="▦" title="Aucun article sélectionné"
                          description="Cochez des articles dans la liste ci-contre pour voir l'aperçu des affiches." />
            </div>
          ) : (
            <>
              <p className="no-print mb-2 text-xs text-ink-soft">
                {pages.length} page{pages.length > 1 ? 's' : ''} — aperçu identique à l&apos;impression.
              </p>
              <div id="price-signs-print" className="space-y-6 overflow-x-auto">
                {pages.map((pageItems, pageIndex) => (
                  <div
                    key={pageIndex}
                    className="sign-page bg-white shadow-sm mx-auto lg:mx-0"
                    style={{
                      width: `${dims.widthMm}mm`,
                      height: `${dims.heightMm}mm`,
                      padding: `${dims.marginMm}mm`,
                      pageBreakAfter: pageIndex < pages.length - 1 ? 'always' : 'auto',
                    }}
                  >
                    <div
                      className="h-full w-full grid"
                      style={{
                        gridTemplateColumns: `repeat(${dims.cols}, 1fr)`,
                        gridTemplateRows: `repeat(${dims.rows}, 1fr)`,
                        gap: '4mm',
                      }}
                    >
                      {pageItems.map((p) => (
                        <div key={p.id} className="flex flex-col items-center justify-center text-center overflow-hidden"
                             style={{ border: '0.3mm dashed #999', fontFamily: font.family, padding: '3mm' }}>
                          <div style={{ fontSize: '5mm', lineHeight: 1.15 }} className="px-1">{p.name}</div>
                          <div style={{ fontSize: '11mm', fontWeight: font.boldFile ? 700 : 400, marginTop: '2mm' }} className="tabular-nums">
                            {formatEUR(p.sale_price_ttc)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
