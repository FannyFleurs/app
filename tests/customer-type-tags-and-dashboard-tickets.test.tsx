// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import CustomersList from '@/app/(app)/customers/CustomersList';
import { CUSTOMER_TYPE_COLORS, customerTypeColor } from '@/lib/ui/customer-type-colors';

/**
 * Deux demandes du 03/12 : (1) une couleur par TYPE de client (Pro,
 * Particulier…) dans la liste des clients — jusque-là toujours neutre
 * (Badge tone="neutral") quel que soit le type, seul « Archivé » se
 * distinguait ; (2) un aperçu « Tickets (N) » sur l'onglet Dashboard de la
 * fiche, qui n'affichait jusque-là que des tuiles de chiffres, aucune liste.
 */
describe('lib/ui/customer-type-colors.ts — une couleur fixe par type', () => {
  it('les 4 types ont une couleur distincte', () => {
    const colors = Object.values(CUSTOMER_TYPE_COLORS);
    expect(new Set(colors).size).toBe(colors.length);
  });

  it('un type inconnu retombe sur une couleur neutre plutôt que de planter', () => {
    expect(customerTypeColor('inexistant')).toBe('#5A625E');
  });
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const CLIENTS = [
  { id: 'c1', type: 'professionnel', display_name: 'SISA', email: null,
    phone: null, company_name: 'SISA', siret: null, nb_sales: '8', last_visit: null,
    total_ttc: '400', loyalty_points: null },
];

const SALES = Array.from({ length: 8 }, (_, i) => ({
  id: `s${i}`, receipt_number: `T-2026-00${i}`,
  total_ttc: '50.00', validated_at: `2026-11-${(i + 1).toString().padStart(2, '0')}T10:00:00Z`,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Fiche client — liste : badge de type coloré', () => {
  it('le badge de type (non archivé) porte la couleur du type', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) } as unknown as Response)));
    render(<CustomersList customers={CLIENTS} total={1} stores={[]} canWrite />);
    // « Pro » apparaît aussi comme bouton de filtre (sans style inline) : le
    // badge de type est celui qui en porte un.
    const badge = screen.getAllByText('Pro').find((el) => el.style.color.length > 0);
    expect(badge).toBeTruthy();
    expect(badge!.style.backgroundColor.length).toBeGreaterThan(0);
  });
});

describe('Fiche client — Dashboard : aperçu des tickets', () => {
  it('affiche « Tickets (8) » avec un bouton « Voir tout » qui bascule sur l\'onglet Tickets', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('/api/customers/c1/balances')) {
        return { ok: true, json: async () => ({ account_balance: -700, gift_card_balance: 0, credit_notes_balance: 0 }) } as unknown as Response;
      }
      if (url.startsWith('/api/customers/c1')) {
        return {
          ok: true, json: async () => ({
            customer: {
              id: 'c1', type: 'professionnel', first_name: null, last_name: null, company_name: 'SISA',
              email: null, phone: null, siret: null, siren: null, vat_number: null,
              public_service_code: null, commitment_number: null, address: null,
              consent_email: false, consent_sms: false, internal_notes: null, loyalty_code: null,
              created_at: '2026-01-01T00:00:00Z',
            },
            sales: SALES, loyalty_points: 49.85, stores: [],
          }),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as unknown as Response;
    }));

    render(<CustomersList customers={CLIENTS} total={1} stores={[]} canWrite />);
    // « SISA » apparaît deux fois sur la ligne (nom + sous-ligne société) :
    // le premier est le nom, dans le bouton de sélection de la fiche.
    fireEvent.click(screen.getAllByText('SISA')[0]!);
    await waitFor(() => screen.getByText('Tickets (8)'));

    // Aperçu limité à 5 lignes sur le Dashboard (la liste complète, 8, reste
    // dans l'onglet Tickets) — sinon le Dashboard perd son intérêt.
    expect(screen.getAllByText(/T-2026-00\d/)).toHaveLength(5);

    fireEvent.click(screen.getByText('Voir tout →'));
    await waitFor(() => {
      const tab = screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true');
      expect(tab?.textContent).toBe('Tickets');
    });
    // L'onglet Tickets, lui, montre bien les 8.
    expect(screen.getAllByText(/T-2026-00\d/)).toHaveLength(8);
  });
});

describe('CustomersList.tsx — câblage des couleurs de type', () => {
  it('importe et utilise customerTypeColor pour le badge de la liste', () => {
    const src = readFileSync('app/(app)/customers/CustomersList.tsx', 'utf8');
    expect(src).toMatch(/import \{ customerTypeColor \} from '@\/lib\/ui\/customer-type-colors';/);
    expect(src).toMatch(/customerTypeColor\(c\.type\)/);
  });
});
