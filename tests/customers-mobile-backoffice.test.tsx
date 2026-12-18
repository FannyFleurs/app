// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import CustomersList from '@/app/(app)/customers/CustomersList';

/**
 * Refonte mobile de la fiche client (phase 2.3 — Clients, 3ᵉ page du menu
 * BO mobile). `/customers` n'est PAS gated `x-webpos-bo` (contrairement à
 * Ventes/Facturation) : elle est accessible depuis la caisse comme le
 * back-office. Les tableaux (achats, avoirs, tickets, cartes cadeaux
 * fidélité) ne passent en liste de cartes sur mobile QUE si `backOffice`
 * est vrai — jamais côté caisse, où le rendu doit rester STRICTEMENT
 * identique à avant (aucune classe `md:hidden`/`hidden md:table` nouvelle).
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const CLIENTS = [
  { id: 'c1', type: 'particulier', display_name: 'Jean Martin', email: 'jean@ex.fr',
    phone: null, company_name: null, siret: null, nb_sales: '2', last_visit: null,
    total_ttc: '80', loyalty_points: null },
];

const SALES = [
  { id: 's1', receipt_number: 'TCK-0001', total_ttc: '45.90', validated_at: '2026-12-18T14:32:10Z' },
  { id: 's2', receipt_number: 'TCK-0002', total_ttc: '34.10', validated_at: '2026-12-17T10:00:00Z' },
];

const DETAIL = {
  customer: {
    id: 'c1', type: 'particulier', first_name: 'Jean', last_name: 'Martin', company_name: null,
    email: 'jean@ex.fr', phone: null, siret: null, siren: null, vat_number: null,
    public_service_code: null, commitment_number: null, address: null,
    consent_email: true, consent_sms: false, internal_notes: null, loyalty_code: null,
    created_at: '2026-01-01T00:00:00Z',
  },
  sales: SALES, loyalty_points: 12, stores: [],
};

const PURCHASES = [
  { product_id: 'p1', label: 'Bouquet champêtre', total_quantity: '3', total_ttc: '90.00', receipt_count: '2', last_purchase_at: '2026-12-18T00:00:00Z' },
];

const CREDIT_NOTES = [
  { id: 'cn1', number: 'AV-0001', created_at: '2026-12-10T00:00:00Z', amount: 20, used_amount: 0, remaining: 20, status: 'open', reason: null, receipt_number: 'TCK-0001' },
];

const GIFT_CARDS = [
  { id: 'gc1', code: 'BON-1234', balance: '15.00', initial_amount: '20.00', status: 'active', kind: 'voucher', expires_at: null },
];

function mockFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/customers/c1/balances')) {
      return { ok: true, json: async () => ({ account_balance: 0, gift_card_balance: 15, credit_notes_balance: 20, loyalty_balance: 12, gift_cards: GIFT_CARDS }) } as unknown as Response;
    }
    if (url.startsWith('/api/customers/c1/purchases')) {
      return { ok: true, json: async () => ({ purchases: PURCHASES }) } as unknown as Response;
    }
    if (url.startsWith('/api/customers/c1/credit-notes')) {
      return { ok: true, json: async () => ({ credit_notes: CREDIT_NOTES }) } as unknown as Response;
    }
    if (url.startsWith('/api/customers/c1')) {
      return { ok: true, json: async () => DETAIL } as unknown as Response;
    }
    return { ok: true, json: async () => ({}) } as unknown as Response;
  }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openCustomerAndTab(backOffice: boolean, tabLabel: string) {
  mockFetch();
  render(<CustomersList customers={CLIENTS} total={1} stores={[]} canWrite backOffice={backOffice} />);
  fireEvent.click(screen.getAllByText('Jean Martin')[0]!);
  // Match exact (un nom de recherche en chaîne, `exact` par défaut) : « Achats »
  // en regex correspondait aussi à l'onglet « Bons d'achats ».
  await waitFor(() => screen.getByRole('tab', { name: tabLabel }));
  fireEvent.click(screen.getByRole('tab', { name: tabLabel }));
}

describe('Achats (PurchasedItemsTable) — carte mobile en back-office uniquement', () => {
  it('backOffice=true : liste de cartes (md:hidden) + tableau caché (hidden md:table)', async () => {
    await openCustomerAndTab(true, 'Achats');
    // Le nom du produit est présent DEUX fois sous jsdom (carte mobile +
    // tableau desktop, tous deux dans le DOM — seules des classes CSS,
    // ignorées par jsdom, les distinguent) : on prend celle de la carte.
    await waitFor(() => expect(screen.getAllByText('Bouquet champêtre').length).toBeGreaterThan(0));
    const card = screen.getAllByText('Bouquet champêtre').find((el) => el.closest('.md\\:hidden.divide-y'))!.closest('.md\\:hidden.divide-y');
    expect(card).toBeTruthy();
    expect(within(card as HTMLElement).getByText('90,00 €')).toBeTruthy();
    const table = document.querySelector('table.hidden.md\\:table');
    expect(table).toBeTruthy();
  });

  it("backOffice=false (caisse) : AUCUNE classe md:hidden/hidden md:table — rendu strictement original", async () => {
    await openCustomerAndTab(false, 'Achats');
    await waitFor(() => screen.getByText('Bouquet champêtre'));
    // `.md\:hidden` seul matcherait aussi le bouton « Retour à la liste »,
    // préexistant et sans rapport : on cherche la liste de cartes par sa
    // signature exacte (`md:hidden divide-y divide-border`).
    expect(document.querySelector('.md\\:hidden.divide-y')).toBeNull();
    const table = document.querySelector('table');
    expect(table!.className).toBe('w-full text-sm');
  });
});

describe('Avoirs (CreditNotesTable) — carte mobile en back-office uniquement', () => {
  it('backOffice=true : liste de cartes avec montant, reste et statut', async () => {
    await openCustomerAndTab(true, 'Avoirs');
    await waitFor(() => expect(screen.getAllByText('AV-0001').length).toBeGreaterThan(0));
    const card = screen.getAllByText('AV-0001').find((el) => el.closest('.md\\:hidden.divide-y'))!.closest('.md\\:hidden.divide-y');
    expect(card).toBeTruthy();
    expect(within(card as HTMLElement).getByText(/Reste/)).toBeTruthy();
  });

  it('backOffice=false (caisse) : rendu original, aucune carte mobile', async () => {
    await openCustomerAndTab(false, 'Avoirs');
    await waitFor(() => screen.getByText('AV-0001'));
    expect(document.querySelector('.md\\:hidden.divide-y')).toBeNull();
  });
});

describe('Tickets (TicketsTable) — carte mobile en back-office uniquement', () => {
  it('backOffice=true : liste de cartes avec ticket, date et montant', async () => {
    await openCustomerAndTab(true, 'Tickets');
    await waitFor(() => within(document.querySelector('.md\\:hidden.divide-y') as HTMLElement).getByText('TCK-0001'));
    const card = screen.getAllByText('TCK-0001').find((el) => el.closest('.md\\:hidden.divide-y'))!.closest('.md\\:hidden.divide-y');
    expect(within(card as HTMLElement).getByText('45,90 €')).toBeTruthy();
  });

  it('backOffice=false (caisse) : rendu original, aucune carte mobile', async () => {
    await openCustomerAndTab(false, 'Tickets');
    await waitFor(() => screen.getByText('TCK-0001'));
    expect(document.querySelector('.md\\:hidden.divide-y')).toBeNull();
  });
});

describe('Fidélité (LoyaltyPanel) — carte mobile en back-office uniquement', () => {
  it('backOffice=true : liste de cartes pour les cartes cadeaux/bons rattachés', async () => {
    await openCustomerAndTab(true, 'Fidélité');
    await waitFor(() => expect(screen.getAllByText('BON-1234').length).toBeGreaterThan(0));
    const card = screen.getAllByText('BON-1234').find((el) => el.closest('.md\\:hidden.divide-y'))!.closest('.md\\:hidden.divide-y');
    expect(card).toBeTruthy();
  });

  it('backOffice=false (caisse) : rendu original, aucune carte mobile', async () => {
    await openCustomerAndTab(false, 'Fidélité');
    await waitFor(() => screen.getByText('BON-1234'));
    expect(document.querySelector('.md\\:hidden.divide-y')).toBeNull();
  });
});
