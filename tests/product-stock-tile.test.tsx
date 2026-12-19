// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import ProductFormModal from '@/app/(app)/products/ProductFormModal';

/**
 * Fiche produit : demande explicite — une tuile de consultation du stock,
 * au-dessus de « Photo de l'article », sans avoir à ouvrir l'onglet Stock,
 * avec un bouton « Mouvement » qui bascule directement sur l'onglet
 * Mouvement de stock.
 */

const TAX_RATES = [{ id: 'tva20', code: 'TVA20', rate: 20, label: '20%', is_default: true }];
const PRODUCT = {
  id: 'p1', name: 'Bouquet', short_description: null, sku: null, barcode: null,
  sale_price_ttc: 24, price_is_free: false, purchase_price_ht: 10, transport_cost_ht: null,
  tax_rate_id: 'tva20', category_id: null, visible_in_pos: true, is_active: true,
  is_seasonal: false, is_customizable: false,
};

const LEVELS = [
  { store_id: 's1', store_name: 'Boutique A', quantity: '12', unit: null, min_stock: '5', max_stock: null },
  { store_id: 's2', store_name: 'Boutique B', quantity: '3', unit: null, min_stock: '5', max_stock: null },
];

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/stock/levels')) return { ok: true, json: async () => ({ levels: LEVELS }) } as unknown as Response;
    if (url.startsWith('/api/categories')) return { ok: true, json: async () => ({ categories: [] }) } as unknown as Response;
    if (url.startsWith('/api/suppliers')) return { ok: true, json: async () => ({ suppliers: [] }) } as unknown as Response;
    if (url.startsWith('/api/me')) return { ok: true, json: async () => ({ stores: [] }) } as unknown as Response;
    return { ok: true, json: async () => ({}) } as unknown as Response;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Fiche produit — tuile Stock (onglet Détails)', () => {
  it("affiche la quantité totale toutes boutiques confondues, au-dessus de la photo", async () => {
    render(
      <ProductFormModal
        product={PRODUCT}
        taxRates={TAX_RATES}
        categories={[]}
        onClose={() => {}}
        onSaved={() => {}}
        backOffice
      />,
    );
    // « Stock » est ambigu (aussi le libellé de l'onglet Stock) : on attend
    // directement la valeur chargée, unique dans le document.
    // 12 + 3 = 15, une des deux boutiques est sous son seuil mini (3 ≤ 5).
    const value = await waitFor(() => screen.getByText(/^15/));
    expect(value.className).toMatch(/text-danger/);

    // La tuile Stock précède bien la section Photo dans le document.
    const photoHeading = screen.getByText("Photo de l'article");
    expect(value.compareDocumentPosition(photoHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('le bouton « Mouvement » bascule sur l\'onglet Mouvement de stock', async () => {
    render(
      <ProductFormModal
        product={PRODUCT}
        taxRates={TAX_RATES}
        categories={[]}
        onClose={() => {}}
        onSaved={() => {}}
        backOffice
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mouvement' }));
    await waitFor(() => screen.getByText('+ / − Saisir un mouvement'));
  });

  it("n'affiche pas la tuile pour un produit pas encore créé (rien à montrer)", () => {
    render(
      <ProductFormModal
        product={null}
        taxRates={TAX_RATES}
        categories={[]}
        onClose={() => {}}
        onSaved={() => {}}
        backOffice
      />,
    );
    expect(screen.queryByRole('button', { name: 'Mouvement' })).toBeNull();
  });
});
