// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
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

const LEVELS_POSITIVE = [
  { store_id: 's1', store_name: 'Boutique A', quantity: '12', unit: null, min_stock: '5', max_stock: null },
  { store_id: 's2', store_name: 'Boutique B', quantity: '3', unit: null, min_stock: '5', max_stock: null },
];
const LEVELS_ZERO = [
  { store_id: 's1', store_name: 'Boutique A', quantity: '0', unit: null, min_stock: null, max_stock: null },
];
const LEVELS_NEGATIVE = [
  { store_id: 's1', store_name: 'Boutique A', quantity: '-2', unit: null, min_stock: null, max_stock: null },
];

function mockFetch(levels: unknown[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/stock/levels')) return { ok: true, json: async () => ({ levels }) } as unknown as Response;
    if (url.startsWith('/api/categories')) return { ok: true, json: async () => ({ categories: [] }) } as unknown as Response;
    if (url.startsWith('/api/suppliers')) return { ok: true, json: async () => ({ suppliers: [] }) } as unknown as Response;
    if (url.startsWith('/api/me')) return { ok: true, json: async () => ({ stores: [] }) } as unknown as Response;
    return { ok: true, json: async () => ({}) } as unknown as Response;
  }));
}

beforeEach(() => { mockFetch(LEVELS_POSITIVE); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Fiche produit — tuile Stock (onglet Détails)', () => {
  it("affiche la quantité totale toutes boutiques confondues, au-dessus de la photo, en vert pâle quand le stock est positif", async () => {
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
    // 12 + 3 = 15, positif.
    const value = await waitFor(() => screen.getByText(/^15/));
    expect(value.className).toMatch(/text-success/);
    const tile = value.closest('section')!;
    expect(tile.className).toMatch(/bg-success\/10/);

    // La tuile Stock précède bien la section Photo dans le document.
    const photoHeading = screen.getByText("Photo de l'article");
    expect(value.compareDocumentPosition(photoHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('passe en rouge (fond et texte) quand le stock total est à 0', async () => {
    mockFetch(LEVELS_ZERO);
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
    // « 0 » seul est ambigu depuis l'ajout de la tuile Ventes (juste en
    // dessous, semaine/mois en cours à 0 par défaut dans ce mock) : on
    // repart du TITRE de tuile « Stock » (un heading, contrairement à
    // l'onglet « Stock », un bouton) pour cibler la bonne tuile.
    const heading = await waitFor(() => screen.getByRole('heading', { name: 'Stock' }));
    const stockTile = heading.closest('section')!;
    const value = within(stockTile).getByText(/^0/);
    expect(value.className).toMatch(/text-danger/);
    expect(stockTile.className).toMatch(/bg-danger\/10/);
  });

  it('reste en rouge quand le stock total est négatif', async () => {
    mockFetch(LEVELS_NEGATIVE);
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
    const value = await waitFor(() => screen.getByText(/^-2/));
    expect(value.className).toMatch(/text-danger/);
    expect(value.closest('section')!.className).toMatch(/bg-danger\/10/);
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
