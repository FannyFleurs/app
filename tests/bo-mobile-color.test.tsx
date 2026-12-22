// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import BoMobileHeader from '@/components/bo-mobile/BoMobileHeader';
import BoMobileBottomNav from '@/components/bo-mobile/BoMobileBottomNav';

/**
 * Demande utilisateur : « comme pour le BO sur desktop, ajoutes de la
 * couleur a la version mobile » — l'en-tête et la barre basse mobile du BO
 * reprennent les mêmes tons que la sidebar desktop (--brand-primary-deep,
 * actif en --brand-primary-soft), au lieu du blanc.
 */
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('BoMobileHeader — couleur de marque', () => {
  it('fond --brand-primary-deep, titre blanc', () => {
    render(<BoMobileHeader />);
    const header = screen.getByRole('heading').closest('header')!;
    expect(header.getAttribute('style')).toContain('--brand-primary-deep');
    expect(header.className).not.toMatch(/bg-white/);
    expect(screen.getByRole('heading').className).toMatch(/text-white/);
  });
});

describe('BoMobileBottomNav — couleur de marque', () => {
  it('fond --brand-primary-deep, onglet actif en jaune de marque', () => {
    render(
      <BoMobileBottomNav
        hiddenPaths={[]}
        permissions={new Set()}
        moreOpen={false}
        onOpenMore={() => {}}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Navigation back-office' });
    expect(nav.getAttribute('style')).toContain('--brand-primary-deep');
    expect(nav.className).not.toMatch(/bg-white/);

    const plusBtn = screen.getByRole('button', { name: 'Toutes les pages' });
    expect(plusBtn.className).not.toMatch(/text-accent-deep/);
  });

  it("l'onglet « Plus » actif passe en --brand-primary-soft", () => {
    render(
      <BoMobileBottomNav
        hiddenPaths={[]}
        permissions={new Set()}
        moreOpen
        onOpenMore={() => {}}
      />,
    );
    const plusBtn = screen.getByRole('button', { name: 'Toutes les pages' });
    expect(plusBtn.getAttribute('style')).toContain('--brand-primary-soft');
  });
});
