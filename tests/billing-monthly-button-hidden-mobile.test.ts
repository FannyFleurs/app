import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Retour utilisateur : le bouton « Générer les factures mensuelles », placé
 * juste sous le titre, trop présent et cliquable par erreur sur mobile — un
 * clic accidentel a réellement généré des factures à tort (aucune
 * confirmation sur cette action). Masqué sur mobile ; reste disponible sur
 * desktop, où il n'est pas sur un chemin de défilement aussi exposé.
 * Gros composant client, sans rendu complet en test (même choix que
 * CashRegister.tsx ailleurs dans ce projet) : vérification du câblage sur
 * la source.
 */
describe('BillingManager.tsx — bouton « Générer les factures mensuelles » masqué sur mobile', () => {
  const src = readFileSync('app/(app)/billing/BillingManager.tsx', 'utf8');

  it('porte hidden md:inline-flex (invisible < md, visible dès md)', () => {
    const btnIdx = src.indexOf('Générer les factures mensuelles');
    const classIdx = src.lastIndexOf('className=', btnIdx);
    const classBlock = src.slice(classIdx, btnIdx);
    expect(classBlock).toMatch(/hidden md:inline-flex/);
  });
});
