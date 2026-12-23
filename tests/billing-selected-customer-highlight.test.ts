import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Demande utilisateur : la ligne du client actuellement affiché (dans la
 * liste de gauche) doit être légèrement colorée. Un surlignage existait déjà
 * (bg-accent-soft/40) mais --primary-soft est neutralisé en BO (palette
 * charcoal) — trop pâle pour vraiment se voir. Remplacé par
 * --brand-primary-soft (jamais neutralisé par le BO, voir app/globals.css),
 * cohérent avec le reste du BO (sidebar colorée, etc.).
 */
describe('BillingManager.tsx — ligne du client sélectionné surlignée (tons de marque)', () => {
  const src = readFileSync('app/(app)/billing/BillingManager.tsx', 'utf8');

  it("la ligne client n'utilise plus bg-accent-soft/40 (trop pâle en BO)", () => {
    const selectIdx = src.indexOf('onClick={() => select(c.id)}');
    const liEndIdx = src.indexOf('</button>', selectIdx);
    const block = src.slice(selectIdx, liEndIdx);
    expect(block).not.toMatch(/bg-accent-soft\/40/);
  });

  it('surligne avec --brand-primary-soft quand ce client est sélectionné', () => {
    expect(src).toMatch(
      /style=\{selectedId === c\.id \? \{ backgroundColor: 'var\(--brand-primary-soft\)' \} : undefined\}/,
    );
  });
});
