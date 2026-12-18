// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup, within } from '@testing-library/react';
import DashboardClient from '@/app/(app)/dashboard/DashboardClient';
import { LineCompare, Bars } from '@/components/analytics/charts';

/**
 * Refonte mobile du tableau de bord (phase 2 de la refonte BO) — deux
 * problèmes concrets observés en direct sur un téléphone (390px) :
 *
 * 1. Les libellés des tuiles KPI étaient tronqués ("Chiffre d'...",
 *    "Ticket m...") : illisibles sans deviner. Le libellé doit pouvoir
 *    passer sur deux lignes au lieu d'être coupé.
 * 2. Les graphiques vides (aucune vente sur la période) affichaient un état
 *    vide qui chevauchait la légende sous le graphique : le SVG (ratio fixe
 *    3:1) rendait plus bas que l'espace nécessaire à l'icône + titre + texte
 *    de l'état vide une fois le texte passé sur deux lignes — visible
 *    uniquement à largeur de téléphone (le graphique desktop, plus large,
 *    est proportionnellement plus haut et n'a jamais ce problème).
 * 3. Les 3 tableaux (TVA, Top produits, Produits flop) débordaient /
 *    tronquaient à largeur de téléphone : convertis en liste de cartes sur
 *    mobile (`md:hidden`), le tableau d'origine restant inchangé dès `md`.
 */

const TVA = [{ rate: 20, base_ht: 741.92, tva: 148.38, ttc: 890.3 }];
const KPI_VIDE = {
  ca_ttc: 0, ca_ht: 0, ca_ht_real: 0, tva: 0, tickets: 0, customers: 0, marge: 0, avg_ttc: 0, avg_ht: 0,
};

function payload() {
  return {
    period: { from: '2026-01-01', to: '2026-08-12' },
    prevPeriod: { from: '2025-01-01', to: '2025-08-12' },
    periodLabel: '1 janv. 2026 - 12 août 2026',
    prevLabel: '1 janv. 2025 - 12 août 2025',
    summary: {
      current: {
        ca_ttc: 890.3, ca_ht: 741.92, ca_ht_real: 741.92, tva: 148.38, tickets: 11,
        customers: 1, marge: 741.92, avg_ttc: 80.94, avg_ht: 67.45,
      },
      prev: KPI_VIDE,
    },
    daily: {
      labels: ['jeu. 1'], ca_ttc: [890.3], ca_ht: [741.92],
      ticket_ttc: [80.94], ticket_ht: [67.45], marge: [741.92],
      prev_ca_ttc: [0], prev_ca_ht: [0],
      prev_ticket_ttc: [0], prev_ticket_ht: [0], prev_marge: [0],
    },
    hourly: [{ hour: 10, ca_ttc: 890.3, ca_ht: 741.92, prev_ca_ttc: 0, prev_ca_ht: 0 }],
    weekday: [{ dow: 3, label: 'Mercredi', ca_ttc: 890.3, ca_ht: 741.92, prev_ca_ttc: 0, prev_ca_ht: 0 }],
    payments: [{ method: 'card', label: 'Carte Bancaire', amount: 387.8 }],
    tva: TVA,
    products: [
      { label: 'Bouquet champêtre', qty: 2, ca_ttc: 120, ca_ht: 100 },
      { label: 'Rose simple', qty: 1, ca_ttc: 10, ca_ht: 8 },
    ],
    categories: [{ label: 'Fleurs coupées', ca_ttc: 120, ca_ht: 100 }],
  };
}

async function mount() {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload() } as unknown as Response)));
  render(<DashboardClient stores={[]} />);
  await act(async () => { await Promise.resolve(); });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Classes Tailwind exactes (jamais une sous-chaîne : "sm:truncate" contient
 *  "truncate" sans être la classe `truncate` non préfixée). */
function classes(el: HTMLElement): string[] {
  return el.className.split(/\s+/).filter(Boolean);
}

describe('Tuiles KPI — libellé non tronqué sur mobile, inchangé dès sm (desktop/tablette)', () => {
  it("sous `sm`, ni le libellé ni la valeur ne portent la classe `truncate` (peuvent passer sur plusieurs lignes) ; dès `sm`, `sm:truncate` restaure EXACTEMENT le rendu d'origine", async () => {
    await mount();
    // Le libellé apparaît aussi comme titre de la carte graphique (un <h2>) :
    // seule la tuile KPI (un <div>) nous intéresse ici.
    const label = screen.getAllByText("Chiffre d'affaires TTC").find((el) => el.tagName === 'DIV');
    expect(label).toBeTruthy();
    expect(classes(label!)).not.toContain('truncate');
    expect(classes(label!)).toContain('sm:truncate');

    const tuile = label!.closest('.card') as HTMLElement;
    // Même montant affiché sur la carte graphique correspondante (hors
    // tuile) : on reste scopé à la tuile pour ne lire que sa propre valeur.
    const value = within(tuile).getByText('890,30 €');
    expect(classes(value)).not.toContain('truncate');
    expect(classes(value)).toContain('sm:truncate');
  });

  it("la tuile s'empile verticalement sous `sm` (icône au-dessus), et redevient horizontale dès `sm` (comme avant)", async () => {
    await mount();
    const label = screen.getAllByText("Chiffre d'affaires TTC").find((el) => el.tagName === 'DIV')!;
    const tuile = label.closest('.card') as HTMLElement;
    expect(classes(tuile)).toContain('flex-col');
    expect(classes(tuile)).toContain('sm:flex-row');
  });
});

describe('LineCompare / Bars — état vide sans chevauchement de la légende', () => {
  it("LineCompare réserve un plancher de hauteur (min-h) autour du SVG pour l'état vide", () => {
    const { container } = render(
      <LineCompare labels={['L']} current={[0]} prev={[0]} currentLabel="Courant" prevLabel="Précédent" />,
    );
    const wrapper = container.querySelector('svg')!.parentElement!;
    expect(wrapper.className).toContain('min-h-[150px]');
    expect(wrapper.className).toMatch(/\brelative\b/);
  });

  it('Bars réserve le même plancher de hauteur', () => {
    const { container } = render(<Bars labels={['L']} values={[0]} />);
    const wrapper = container.querySelector('svg')!.parentElement!;
    expect(wrapper.className).toContain('min-h-[150px]');
  });

  it("la légende de LineCompare n'est plus dans le conteneur absolument positionné de l'état vide (ne peut plus être recouverte)", () => {
    const { container } = render(
      <LineCompare labels={['L']} current={[0]} prev={[0]} currentLabel="Courant" prevLabel="Précédent" />,
    );
    const svgWrapper = container.querySelector('svg')!.parentElement!;
    const legendText = screen.getByText('Courant');
    expect(svgWrapper.contains(legendText)).toBe(false);
  });
});

describe('Tableaux du tableau de bord — liste de cartes sur mobile (md:hidden)', () => {
  it('TVA : une liste de cartes md:hidden + le tableau original hidden md:table', async () => {
    await mount();
    const tables = screen.getAllByRole('table');
    const tvaTable = tables.find((t) => within(t).queryByText('20 %'));
    expect(tvaTable).toBeTruthy();
    expect(tvaTable!.className).toMatch(/\bhidden md:table\b/);
    // La liste mobile équivalente existe aussi, avec le même contenu.
    const cards = screen.getAllByText('20 %').filter((el) => el.tagName !== 'TD');
    expect(cards.length).toBeGreaterThan(0);
  });

  it('Top produits : liste mobile affiche rang + nom + CA + quantité', async () => {
    await mount();
    const topProduitsTitle = screen.getByRole('heading', { name: 'Top produits' });
    const card = topProduitsTitle.closest('.card') as HTMLElement;
    // Présent à la fois dans la liste mobile (<div>) et le tableau desktop
    // (<td>, caché via `hidden md:table` mais toujours dans le DOM sous
    // jsdom) : seule la version mobile nous intéresse ici.
    const mobileMatch = within(card).getAllByText('Bouquet champêtre').find((el) => el.tagName !== 'TD');
    expect(mobileMatch).toBeTruthy();
    const row = mobileMatch!.closest('div')!;
    expect(row.textContent).toContain('Qté 2');
  });
});
