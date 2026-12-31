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

function mockFetch(opts: { history?: { batches: unknown[] } } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/categories')) return { ok: true, json: async () => ({ categories: [] }) } as unknown as Response;
    if (url.startsWith('/api/suppliers')) return { ok: true, json: async () => ({ suppliers: [] }) } as unknown as Response;
    if (url.startsWith('/api/me')) return { ok: true, json: async () => ({ stores: [] }) } as unknown as Response;
    if (url.startsWith('/api/products/promo/history')) {
      return { ok: true, json: async () => (opts.history ?? { batches: [] }) } as unknown as Response;
    }
    return { ok: true, json: async () => ({}) } as unknown as Response;
  }));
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
          id: 'batch-1', op_name: 'SOLDES', starts_at: '2026-01-01', ends_at: '2026-01-31',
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

  it('sans remise active, pas de section "liée à une opération" même si un lot existe', async () => {
    mockFetch({
      history: {
        batches: [{
          id: 'batch-1', op_name: 'SOLDES', starts_at: '2026-01-01', ends_at: '2026-01-31',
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
