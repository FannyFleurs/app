import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Page Facturation : bouton « Voir fiche client », à côté de « Solde en
 * compte », vers /customers?id=<id> — la vue liste+détail (CustomersList)
 * qui lit déjà ce paramètre pour sélectionner la fiche, et où « Modifier
 * client » est réellement fonctionnel (contrairement à /customers/[id],
 * en lecture seule — bouton Modifier désactivé, « Phase 2 »).
 */
describe('BillingManager.tsx — lien vers la fiche client', () => {
  const src = readFileSync('app/(app)/billing/BillingManager.tsx', 'utf8');

  it("importe Link et l'utilise vers /customers?id=", () => {
    expect(src).toMatch(/import Link from 'next\/link';/);
    expect(src).toMatch(/href=\{`\/customers\?id=\$\{detail\.customer\.id\}`\}/);
  });

  it("le bouton « Voir fiche client » est posé à côté de « Solde en compte »", () => {
    const soldeIdx = src.indexOf('Solde en compte');
    const linkIdx = src.indexOf('Voir fiche client');
    expect(soldeIdx).toBeGreaterThan(-1);
    expect(linkIdx).toBeGreaterThan(-1);
    expect(Math.abs(linkIdx - soldeIdx)).toBeLessThan(500);
  });
});
