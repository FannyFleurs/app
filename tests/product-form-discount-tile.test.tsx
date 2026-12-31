// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import ProductFormModal from '@/app/(app)/products/ProductFormModal';

/**
 * Tuile "Remise et promotion" de la fiche produit : repliable (comme les
 * autres sections secondaires), placée APRÈS "5. Références et
 * codes-barres" (pas avant), bouton "Supprimer la remise" explicite, et
 * remise liée à une opération commerciale (réimpression de l'étiquette à
 * bandeau). Retour utilisateur direct sur ces quatre points.
 */
const TAX_RATES = [{ id: 'tva20', code: 'TVA20', rate: 20, label: '20%', is_default: true }];

const PRODUCT_NO_DISCOUNT = {
  id: 'prod-1', name: 'Bougie', short_description: null, sku: null, barcode: '3700000000001',
  sale_price_ttc: 22, price_is_free: false, tax_rate_id: 'tva20', category_id: null,
  discount_type: null, discount_value: null, visible_in_pos: true, is_active: true,
  is_seasonal: false, is_customizable: false, store_ids: [],
};

// La colonne discount_value est numeric(12,4) : pg la renvoie en CHAÎNE
// ("30.0000"), malgré un type TS qui prétend `number` — c'est exactement ce
// cas réel qui provoquait un Math.round(NaN) une fois round2() appliqué
// directement dessus sans passer par Number(...) d'abord.
const PRODUCT_WITH_DISCOUNT = {
  ...PRODUCT_NO_DISCOUNT,
  discount_type: 'percent' as const,
  discount_value: '30.0000' as unknown as number,
};

function mockFetch(opts: {
  history?: { batches: unknown[] };
  promoPrinter?: { label: string } | null;
  printOk?: boolean;
} = {}) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.startsWith('/api/categories')) return { ok: true, json: async () => ({ categories: [] }) } as unknown as Response;
    if (url.startsWith('/api/suppliers')) return { ok: true, json: async () => ({ suppliers: [] }) } as unknown as Response;
    if (url.startsWith('/api/me')) return { ok: true, json: async () => ({ stores: [] }) } as unknown as Response;
    if (url.startsWith('/api/settings/labels')) {
      return { ok: true, json: async () => ({ settings: { width_mm: 50, height_mm: 30, show_name: true, show_barcode: true, show_price: true, show_discount: true, show_sku: false, layout: {}, print_offset_y_mm: 0 } }) } as unknown as Response;
    }
    if (url.startsWith('/api/products/promo/history/')) {
      // PATCH d'un lot précis (réimpression/mise à jour du taux).
      return { ok: true, json: async () => ({ ok: true }) } as unknown as Response;
    }
    if (url.startsWith('/api/products/promo/history')) {
      return { ok: true, json: async () => (opts.history ?? { batches: [] }) } as unknown as Response;
    }
    if (url.startsWith('/api/cloudprnt/printers/label')) {
      return { ok: true, json: async () => ({ printer: opts.promoPrinter ?? null }) } as unknown as Response;
    }
    if (url.startsWith('/api/cloudprnt/print-promo-labels')) {
      return (opts.printOk ?? true)
        ? ({ ok: true, json: async () => ({ ok: true, job_id: 'job-1', printer: opts.promoPrinter?.label, count: 1 }) } as unknown as Response)
        : ({ ok: false, json: async () => ({ error: 'NO_PRINTER' }) } as unknown as Response);
    }
    return { ok: true, json: async () => ({}) } as unknown as Response;
  }));
  return calls;
}

beforeEach(() => { /* chaque test stub son propre fetch */ });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Fiche produit — tuile Remise et promotion', () => {
  it('est repliable, comme "5. Références et codes-barres"', () => {
    mockFetch();
    render(
      <ProductFormModal product={PRODUCT_NO_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    const summary = screen.getByText('6. Remise et promotion').closest('summary')!;
    const details = summary.closest('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
  });

  it('apparaît APRÈS "5. Références et codes-barres" dans le document (pas avant)', () => {
    mockFetch();
    const { container } = render(
      <ProductFormModal product={PRODUCT_NO_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    const html = container.innerHTML;
    const idx5 = html.indexOf('5. Références et codes-barres');
    const idx6 = html.indexOf('6. Remise et promotion');
    expect(idx5).toBeGreaterThan(-1);
    expect(idx6).toBeGreaterThan(idx5);
  });

  it('une remise à 30,0000 % (chaîne pg) s\'affiche "30", pas "NaN"', () => {
    mockFetch();
    render(
      <ProductFormModal product={PRODUCT_WITH_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('6. Remise et promotion').closest('summary')!);
    const valueInput = screen.getByPlaceholderText('20') as HTMLInputElement;
    expect(valueInput.value).toBe('30');
    expect(valueInput.value).not.toContain('NaN');
  });

  it('badge "−30 %" visible même repliée quand une remise est active', () => {
    mockFetch();
    render(
      <ProductFormModal product={PRODUCT_WITH_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    const summary = screen.getByText('6. Remise et promotion').closest('summary')!;
    expect(within(summary).getByText(/−30/)).toBeTruthy();
  });

  it('"Supprimer la remise" efface type, valeur et dates en un clic', () => {
    mockFetch();
    render(
      <ProductFormModal product={PRODUCT_WITH_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('6. Remise et promotion').closest('summary')!);
    expect(screen.getByPlaceholderText('20')).toBeTruthy();
    fireEvent.click(screen.getByText('Supprimer la remise'));
    expect(screen.queryByPlaceholderText('20')).toBeNull();
    expect((screen.getByDisplayValue('Aucune remise') as HTMLSelectElement).value).toBe('');
  });

  it('remise liée à une opération commerciale : affiche le nom et permet de réimprimer', async () => {
    mockFetch({
      history: {
        batches: [{
          id: 'batch-1', op_name: 'SOLDES', starts_at: '2026-01-01', ends_at: '2026-01-31', store_id: 'store-1',
          items: [{ product_id: 'prod-1', printed: true }],
        }],
      },
    });
    render(
      <ProductFormModal product={PRODUCT_WITH_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('6. Remise et promotion').closest('summary')!);
    await waitFor(() => expect(screen.getByText(/Liée à l'opération « SOLDES »/)).toBeTruthy());
    expect(screen.getByText(/déjà imprimée/)).toBeTruthy();
    expect(screen.getByText(/Réimprimer l'étiquette/)).toBeTruthy();
  });

  it('aucune imprimante CloudPRNT connue pour la boutique : repli — repasse en attente, invite à imprimer depuis la caisse', async () => {
    mockFetch({
      history: {
        batches: [{
          id: 'batch-1', op_name: 'SOLDES', starts_at: '2026-01-01', ends_at: '2026-01-31', store_id: 'store-1',
          items: [{ product_id: 'prod-1', printed: true }],
        }],
      },
      promoPrinter: null,
    });
    render(
      <ProductFormModal product={PRODUCT_WITH_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('6. Remise et promotion').closest('summary')!);
    await waitFor(() => expect(screen.getByText(/Réimprimer l'étiquette/)).toBeTruthy());
    fireEvent.click(screen.getByText(/Réimprimer l'étiquette/));
    await waitFor(() => expect(screen.getByText(/repassée en attente d'impression/)).toBeTruthy());
    expect(screen.getByText(/depuis la caisse, page Étiquettes/)).toBeTruthy();
  });

  it('imprimante CloudPRNT connue pour la boutique de l\'opération : imprime DIRECTEMENT, sans passer par la page Étiquettes', async () => {
    const calls = mockFetch({
      history: {
        batches: [{
          id: 'batch-1', op_name: 'SOLDES', starts_at: '2026-01-01', ends_at: '2026-01-31', store_id: 'store-1',
          items: [{ product_id: 'prod-1', printed: false }],
        }],
      },
      promoPrinter: { label: 'Comptoir' },
    });
    render(
      <ProductFormModal product={PRODUCT_WITH_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('6. Remise et promotion').closest('summary')!);
    await waitFor(() => expect(screen.getByText(/Réimprimer l'étiquette/)).toBeTruthy());
    fireEvent.click(screen.getByText(/Réimprimer l'étiquette/));

    await waitFor(() => expect(screen.getByText(/imprimée directement sur « Comptoir »/)).toBeTruthy());

    const printCall = calls.find((c) => c.url.startsWith('/api/cloudprnt/print-promo-labels'))!;
    expect(printCall).toBeTruthy();
    const body = printCall.body as { entries: { product: { discountPct: number } }[]; store_id: string; settings: { opName: string } };
    expect(body.store_id).toBe('store-1');
    expect(body.entries[0]!.product.discountPct).toBe(30);
    expect(body.settings.opName).toBe('SOLDES');

    // La mise à jour historique suit, avec mark_printed:true (pas de
    // repassage en attente puisqu'elle vient d'être imprimée directement).
    const markCall = calls.find((c) => c.url === '/api/products/promo/history/batch-1' && c.method === 'PATCH')!;
    expect(markCall).toBeTruthy();
    expect((markCall.body as { mark_printed?: boolean }).mark_printed).toBe(true);
  });

  it('sans remise active, pas de section "liée à une opération" même si un lot existe', async () => {
    mockFetch({
      history: {
        batches: [{
          id: 'batch-1', op_name: 'SOLDES', starts_at: '2026-01-01', ends_at: '2026-01-31', store_id: 'store-1',
          items: [{ product_id: 'prod-1', printed: true }],
        }],
      },
    });
    render(
      <ProductFormModal product={PRODUCT_NO_DISCOUNT} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('6. Remise et promotion').closest('summary')!);
    // Laisse l'effet de récupération de l'historique se résoudre.
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/products/promo/history')));
    // Pas de remise => pas de bouton de réimpression, quel que soit l'historique.
    expect(screen.queryByText(/Réimprimer l'étiquette/)).toBeNull();
  });
});

describe('Fiche produit — "Imprimer étiquette" (classique), résolution de l\'imprimante en back-office', () => {
  it('un article rattaché à UNE SEULE boutique : la boutique de l\'article résout l\'imprimante, même sans poste apparié', async () => {
    mockFetch();
    const product = { ...PRODUCT_NO_DISCOUNT, store_ids: ['store-unique'] };
    render(
      <ProductFormModal product={product} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('Imprimer étiquette'));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/cloudprnt/printers/label?store_id=store-unique')));
  });

  it('un article rattaché à PLUSIEURS boutiques : aucune boutique choisie au hasard (ambiguïté assumée)', async () => {
    mockFetch();
    const product = { ...PRODUCT_NO_DISCOUNT, store_ids: ['store-a', 'store-b'] };
    render(
      <ProductFormModal product={product} taxRates={TAX_RATES} categories={[]} onClose={() => {}} onSaved={() => {}} backOffice />,
    );
    fireEvent.click(screen.getByText('Imprimer étiquette'));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/cloudprnt/printers/label'));
  });
});
