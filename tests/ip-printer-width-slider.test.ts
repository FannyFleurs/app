import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Retour utilisateur : avant de soumettre le build natif contenant
 * l'impression ticket IP par boutique, remplacer le choix figé entre 3
 * largeurs (576/512/384) par un CURSEUR libre, pour s'adapter à la largeur
 * réelle de n'importe quelle imprimante IP (pas seulement 3 préréglages).
 * Le natif (HelloPosPrinterPlugin, bytesPerRow = (widthDots+7)/8) accepte
 * déjà n'importe quel entier — aucun changement natif nécessaire.
 */
describe('IpPrinterSection.tsx — curseur de largeur papier (pas un menu à 3 choix)', () => {
  const src = readFileSync('app/(app)/settings/receipt-printer/IpPrinterSection.tsx', 'utf8');

  it("utilise un <input type=\"range\"> borné par WIDTH_DOTS_MIN/MAX, pas un <select>", () => {
    expect(src).toMatch(/import \{ WIDTH_DOTS_MIN, WIDTH_DOTS_MAX \} from '@\/lib\/settings\/ip-printer';/);
    expect(src).toMatch(/type="range"/);
    expect(src).toMatch(/min=\{WIDTH_DOTS_MIN\}/);
    expect(src).toMatch(/max=\{WIDTH_DOTS_MAX\}/);
    // Plus de <select> à 3 options figées pour la largeur.
    expect(src).not.toMatch(/<option value=\{576\}>80 mm standard/);
  });

  it('affiche la valeur courante en points et une approximation en mm', () => {
    expect(src).toMatch(/\{width\} points \(≈ \{Math\.round\(width \/ 8\)\} mm\)/);
  });
});

describe('/api/settings/ip-printer — accepte toute largeur dans la plage, pas 3 valeurs figées', () => {
  const src = readFileSync('app/api/settings/ip-printer/route.ts', 'utf8');

  it("le schéma n'utilise plus z.union([z.literal(384), z.literal(512), z.literal(576)])", () => {
    expect(src).not.toMatch(/z\.union\(\[z\.literal\(384\), z\.literal\(512\), z\.literal\(576\)\]\)/);
  });

  it('width_dots est un entier borné par WIDTH_DOTS_MIN/MAX', () => {
    expect(src).toMatch(/width_dots: z\.number\(\)\.int\(\)\.min\(WIDTH_DOTS_MIN\)\.max\(WIDTH_DOTS_MAX\)\.optional\(\)/);
  });
});
