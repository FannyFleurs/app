import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Retour utilisateur : la tuile "Nombre de clients" (comptage des clients
 * IDENTIFIÉS sur la période) est peu utile pour un commerce où la plupart
 * des ventes sont anonymes (walk-in) — elle affichait souvent un chiffre
 * proche de zéro malgré de nombreux tickets, sans rapport avec l'activité
 * réelle. Retirée plutôt que remplacée par le nombre de tickets (déjà sa
 * propre tuile juste à côté, qui ferait sinon doublon).
 */
describe('DashboardClient.tsx — tuile "Nombre de clients" retirée', () => {
  const src = readFileSync('app/(app)/dashboard/DashboardClient.tsx', 'utf8');

  it('ne rend plus la tuile "Nombre de clients"', () => {
    expect(src).not.toMatch(/label="Nombre de clients"/);
  });

  it('la grille des tuiles passe de 6 à 5 colonnes', () => {
    expect(src).toMatch(/grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3/);
  });

  it('"Nombre de tickets" reste bien présent', () => {
    expect(src).toMatch(/label="Nombre de tickets"/);
  });
});
