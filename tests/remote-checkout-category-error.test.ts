import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Bug remonté en production sur le champ qui était alors « Taux de TVA » :
 * un échec du chargement (ex. 500 transitoire côté serveur) le laissait
 * vide et inutilisable sans aucun message, sans jamais le signaler ni
 * permettre de réessayer. Le champ a depuis été remplacé par « Catégorie »
 * (la TVA se résout désormais à partir de la catégorie choisie — voir
 * lib/services/remote-checkout.ts), qui porte exactement le même risque
 * pour /api/categories : même traitement d'erreur, à vérifier à l'identique.
 *
 * Gros composant client, sans rendu complet en test (même choix que
 * CashRegister.tsx ailleurs dans ce projet) : on vérifie le câblage exact
 * sur la source.
 */
describe('RemoteCheckoutForm.tsx — échec du chargement des catégories', () => {
  const src = readFileSync('app/(app)/remote-checkout/RemoteCheckoutForm.tsx', 'utf8');

  it('une réponse non-ok est traitée comme une erreur (pas silencieusement ignorée)', () => {
    const idx = src.indexOf('/api/categories?store_id=');
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx, idx + 300);
    expect(block).toMatch(/if \(!r\.ok\) throw new Error\(`HTTP \$\{r\.status\}`\);/);
  });

  it('le flag de chargement retombe TOUJOURS à false (try/finally), même en cas d\'échec', () => {
    const idx = src.indexOf('/api/categories?store_id=');
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx - 300, idx + 700);
    expect(block).toMatch(/try \{/);
    expect(block).toMatch(/\} catch \{/);
    expect(block).toMatch(/\} finally \{/);
    expect(block).toMatch(/setLoadingCategories\(false\)/);
  });

  it('un échec affiche un message et un bouton « Réessayer » qui relance le chargement', () => {
    expect(src).toMatch(/categoriesError/);
    expect(src).toMatch(/Échec du chargement/);
    expect(src).toMatch(/Réessayer/);
    expect(src).toMatch(/setCategoriesReloadKey\(\(k\) => k \+ 1\)/);
  });

  it('le champ « Taux de TVA » a bien été remplacé par « Catégorie »', () => {
    expect(src).not.toMatch(/Taux de TVA/);
    expect(src).toMatch(/<span className="text-ink-soft">Catégorie<\/span>/);
  });
});
