import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Demande utilisateur : la ligne du client actuellement affiché (dans la
 * liste de gauche) doit être légèrement colorée — « comme pour la liste
 * clients dans la vue client » (CustomersList.tsx : isActive ? 'bg-accent-soft'
 * : ...), pas en jaune. Un essai précédent avec --brand-primary-soft (jaune
 * de la marque) a été refusé et remplacé par ce même bg-accent-soft, pour que
 * les deux listes maître/détail du BO restent cohérentes entre elles.
 */
describe('BillingManager.tsx — ligne du client sélectionné surlignée (comme CustomersList.tsx)', () => {
  const src = readFileSync('app/(app)/billing/BillingManager.tsx', 'utf8');

  it('surligne avec bg-accent-soft (pas --brand-primary-soft / jaune) quand ce client est sélectionné', () => {
    expect(src).toMatch(
      /selectedId === c\.id \? 'bg-accent-soft' : 'hover:bg-gray-50'/,
    );
    expect(src).not.toMatch(/--brand-primary-soft/);
  });
});
