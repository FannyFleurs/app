// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import VentesAdmin from '@/app/(app)/ventes/VentesAdmin';

/**
 * Refonte mobile de la page Ventes (phase 2.2 — BO uniquement, cette page est
 * gated `x-webpos-bo`, jamais rendue côté caisse). La table à 4 colonnes
 * (ticket, vente, vendeur, total) tronquait à largeur de téléphone :
 * convertie en liste de cartes sous `md` — ticket/badges en haut, montant à
 * droite, client puis vendeur en dessous — le tableau d'origine restant
 * inchangé dès `md` (`hidden md:block`).
 *
 * `SaleDetailModal` (ouverte au clic) est VOLONTAIREMENT laissée hors de
 * cette refonte : elle est partagée avec l'app CA (`app/ca/CADashboard.tsx`,
 * côté caisse), donc hors périmètre back-office strict.
 */

const SALES = [
  {
    id: 's1', receipt_number: 'TCK-0001', total_ttc: '45.90', ca_ttc: '45.90',
    total_discount: '0', validated_at: '2026-12-18T14:32:10Z', status: 'validated',
    cashier: 'Camille Dupont', customer: 'Jean Martin', account_created_at_sale: false,
    refunded_total: '0',
  },
  {
    id: 's2', receipt_number: 'TCK-0002', total_ttc: '12.00', ca_ttc: '12.00',
    total_discount: '0', validated_at: '2026-12-18T15:10:00Z', status: 'validated',
    cashier: 'Camille Dupont', customer: null, account_created_at_sale: false,
    refunded_total: '0',
  },
];

function mockFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/sales/today')) {
      return { ok: true, json: async () => ({ sales: SALES, returns_total: 0 }) } as unknown as Response;
    }
    // /api/sales/:id (détail, ouvert par SaleDetailModal au clic) : non
    // simulé ici (modale hors périmètre de cette refonte) — la requête
    // échoue proprement, la modale reste en « Chargement du détail… ».
    return { ok: false, json: async () => ({}) } as unknown as Response;
  }));
}

/** Les deux rendus (carte mobile + ligne de tableau desktop) coexistent dans
 *  le DOM sous jsdom (pas de media query) : on scope systématiquement à la
 *  liste mobile, reconnue par ses classes exactes. */
function mobileList(container: HTMLElement): HTMLElement {
  const el = container.querySelector('.md\\:hidden.card');
  if (!el) throw new Error('Liste mobile introuvable');
  return el as HTMLElement;
}
function desktopTable(container: HTMLElement): HTMLElement {
  const el = container.querySelector('.hidden.md\\:block');
  if (!el) throw new Error('Tableau desktop introuvable');
  return el as HTMLElement;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Ventes — liste mobile (md:hidden) vs tableau desktop (hidden md:block)', () => {
  it('affiche une carte par vente sur mobile, avec ticket, client, vendeur et montant', async () => {
    mockFetch();
    const { container } = render(<VentesAdmin stores={[]} />);
    await waitFor(() => within(mobileList(container)).getByText('TCK-0001'));

    const list = mobileList(container);
    expect(within(list).getByText('Jean Martin')).toBeTruthy();
    expect(within(list).getAllByText('Camille Dupont').length).toBe(2);
    expect(within(list).getByText('45,90 €')).toBeTruthy();
  });

  it("une vente sans client affiche un tiret, pas une carte vide", async () => {
    mockFetch();
    const { container } = render(<VentesAdmin stores={[]} />);
    await waitFor(() => within(mobileList(container)).getByText('TCK-0002'));
    const row = within(mobileList(container)).getByText('TCK-0002').closest('div')!.parentElement!.parentElement!;
    expect(row.textContent).toContain('—');
  });

  it('le tableau desktop existe toujours, avec les mêmes données, et reste caché sous md', async () => {
    mockFetch();
    const { container } = render(<VentesAdmin stores={[]} />);
    await waitFor(() => within(mobileList(container)).getByText('TCK-0001'));
    const table = desktopTable(container);
    expect(table.querySelector('table')).toBeTruthy();
    expect(within(table).getByText('TCK-0002')).toBeTruthy();
  });

  it("le bloc de navigation par jour (‹, date, ›, Aujourd'hui) peut passer à la ligne sous `sm` plutôt que de déborder hors écran à largeur de téléphone, SANS changer le rendu dès `sm` (desktop/tablette)", () => {
    mockFetch();
    render(<VentesAdmin stores={[]} />);
    const prevBtn = screen.getByLabelText('Jour précédent');
    const row = prevBtn.parentElement as HTMLElement;
    const tokens = row.className.split(/\s+/);
    expect(tokens).toContain('max-sm:flex-wrap');
    // Jamais de `flex-wrap` non borné : ça changeait aussi, de façon
    // inattendue, le rendu desktop (constaté en direct).
    expect(tokens).not.toContain('flex-wrap');
  });

  it('cliquer une carte mobile ouvre le détail de la vente (même action que cliquer la ligne du tableau)', async () => {
    mockFetch();
    const { container } = render(<VentesAdmin stores={[]} />);
    await waitFor(() => within(mobileList(container)).getByText('TCK-0001'));
    fireEvent.click(within(mobileList(container)).getByText('TCK-0001'));
    await waitFor(() => expect(screen.getByText('Fermer')).toBeTruthy());
  });
});
