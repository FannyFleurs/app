import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Bug remonté en production : le champ « Taux de TVA » restait vide et
 * inutilisable sans aucun message — un échec du chargement (ex. 500
 * transitoire de /api/tax-rates) laissait `taxRates` à [] pour toujours,
 * sans jamais le signaler ni permettre de réessayer. Reproduit et vérifié
 * contre un vrai build de production (page.route forçant un 500 sur le
 * premier appel) : le bouton « Réessayer » apparaît bien, et un second essai
 * réussi repeuple normalement le champ.
 *
 * Gros composant client, sans rendu complet en test (même choix que
 * CashRegister.tsx ailleurs dans ce projet) : on vérifie le câblage exact
 * sur la source.
 */
describe('RemoteCheckoutForm.tsx — échec du chargement des taux de TVA', () => {
  const src = readFileSync('app/(app)/remote-checkout/RemoteCheckoutForm.tsx', 'utf8');

  it('une réponse non-ok est traitée comme une erreur (pas silencieusement ignorée)', () => {
    expect(src).toMatch(/if \(!r\.ok\) throw new Error\(`HTTP \$\{r\.status\}`\);/);
  });

  it('le flag de chargement retombe TOUJOURS à false (try/finally), même en cas d\'échec', () => {
    const idx = src.indexOf("fetch('/api/tax-rates')");
    expect(idx).toBeGreaterThan(-1);
    const block = src.slice(idx - 300, idx + 700);
    expect(block).toMatch(/try \{/);
    expect(block).toMatch(/\} catch \{/);
    expect(block).toMatch(/\} finally \{/);
    expect(block).toMatch(/setLoadingOptions\(false\)/);
  });

  it('un échec affiche un message et un bouton « Réessayer » qui relance le chargement', () => {
    expect(src).toMatch(/taxRatesError/);
    expect(src).toMatch(/Échec du chargement/);
    expect(src).toMatch(/Réessayer/);
    expect(src).toMatch(/setTaxRatesReloadKey\(\(k\) => k \+ 1\)/);
  });
});
