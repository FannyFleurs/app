import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Retour utilisateur (capture d'écran, app « Conçue pour iPad » sur Mac) :
 * la zone de sécurité (encoche / barre de titre macOS) au-dessus de la
 * sidebar et du contenu affichait le fond ivoire (bg-bg) de l'app-shell-root
 * — une bande claire disjointe de la sidebar BO colorée juste en dessous.
 * Colore ce fond dans les mêmes tons que la sidebar (--brand-primary-deep)
 * UNIQUEMENT en BO (AppShell.tsx est partagé avec la caisse, qui doit
 * garder bg-bg inchangé).
 */
describe('AppShell — fond de la zone de sécurité (haut de fenêtre) aux tons du BO', () => {
  const src = readFileSync('components/AppShell.tsx', 'utf8');

  it("app-shell-root n'a plus bg-bg inconditionnel", () => {
    expect(src).not.toMatch(/app-shell-root h-app overflow-hidden flex flex-col bg-bg pt-safe/);
  });

  it('bg-bg reste appliqué côté caisse (backOffice=false)', () => {
    expect(src).toMatch(/\$\{backOffice \? '' : 'bg-bg'\}/);
  });

  it('le BO colore ce fond avec --brand-primary-deep (jamais neutralisé par data-bo)', () => {
    expect(src).toMatch(/backOffice \? \{ backgroundColor: 'var\(--brand-primary-deep\)' \} : undefined/);
  });
});
