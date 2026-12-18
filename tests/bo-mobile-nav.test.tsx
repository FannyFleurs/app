// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';

/**
 * Navigation mobile du back-office (barre basse + en-tête) — phase 1 de la
 * refonte mobile BO. Ces composants ne sont montés QUE quand `backOffice`
 * est vrai (voir AppShell.tsx) : ils ne doivent jamais apparaître côté
 * caisse, et ne doivent jamais toucher TopBar.tsx (partagé avec la caisse).
 */

let currentPath = '/dashboard';
vi.mock('next/navigation', () => ({
  usePathname: () => currentPath,
}));

beforeEach(() => {
  currentPath = '/dashboard';
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false }) as unknown as Response));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('BoMobileBottomNav', () => {
  it('affiche les 4 entrées fixes dans l\'ordre choisi, puis Plus, quand toutes les permissions sont là', async () => {
    const { default: BoMobileBottomNav } = await import('@/components/bo-mobile/BoMobileBottomNav');
    const perms = new Set(['settings.read', 'pos.use', 'customers.read'] as const);
    render(
      <BoMobileBottomNav
        hiddenPaths={[]}
        permissions={perms as Set<import('@/lib/auth/rbac').Permission>}
        moreOpen={false}
        onOpenMore={() => {}}
      />,
    );
    const labels = screen.getAllByRole('link').map((el) => el.textContent);
    expect(labels).toEqual(['Tableau de bord', 'Ventes', 'Clients', 'Facturation']);
    expect(screen.getByLabelText('Toutes les pages')).toBeTruthy();
  });

  it('masque une entrée dont la permission manque, sans casser les autres', async () => {
    const { default: BoMobileBottomNav } = await import('@/components/bo-mobile/BoMobileBottomNav');
    // Ni pos.use (Ventes) ni customers.read (Clients, Facturation).
    const perms = new Set(['settings.read'] as const);
    render(
      <BoMobileBottomNav
        hiddenPaths={[]}
        permissions={perms as Set<import('@/lib/auth/rbac').Permission>}
        moreOpen={false}
        onOpenMore={() => {}}
      />,
    );
    const labels = screen.getAllByRole('link').map((el) => el.textContent);
    expect(labels).toEqual(['Tableau de bord']);
  });

  it('masque une entrée désactivée via hiddenPaths', async () => {
    const { default: BoMobileBottomNav } = await import('@/components/bo-mobile/BoMobileBottomNav');
    const perms = new Set(['settings.read', 'pos.use', 'customers.read'] as const);
    render(
      <BoMobileBottomNav
        hiddenPaths={['/ventes']}
        permissions={perms as Set<import('@/lib/auth/rbac').Permission>}
        moreOpen={false}
        onOpenMore={() => {}}
      />,
    );
    const labels = screen.getAllByRole('link').map((el) => el.textContent);
    expect(labels).not.toContain('Ventes');
  });

  it("marque l'onglet courant actif (aria-current) selon le chemin", async () => {
    currentPath = '/customers/abc123';
    const { default: BoMobileBottomNav } = await import('@/components/bo-mobile/BoMobileBottomNav');
    const perms = new Set(['settings.read', 'pos.use', 'customers.read'] as const);
    render(
      <BoMobileBottomNav
        hiddenPaths={[]}
        permissions={perms as Set<import('@/lib/auth/rbac').Permission>}
        moreOpen={false}
        onOpenMore={() => {}}
      />,
    );
    expect(screen.getByText('Clients').closest('a')?.getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('Ventes').closest('a')?.getAttribute('aria-current')).toBeNull();
  });

  it("l'ouverture de « Plus » appelle onOpenMore et se marque active quand moreOpen", async () => {
    const { default: BoMobileBottomNav } = await import('@/components/bo-mobile/BoMobileBottomNav');
    const onOpenMore = vi.fn();
    const perms = new Set(['settings.read'] as const);
    const { rerender } = render(
      <BoMobileBottomNav
        hiddenPaths={[]}
        permissions={perms as Set<import('@/lib/auth/rbac').Permission>}
        moreOpen={false}
        onOpenMore={onOpenMore}
      />,
    );
    fireEvent.click(screen.getByLabelText('Toutes les pages'));
    expect(onOpenMore).toHaveBeenCalledTimes(1);

    rerender(
      <BoMobileBottomNav
        hiddenPaths={[]}
        permissions={perms as Set<import('@/lib/auth/rbac').Permission>}
        moreOpen
        onOpenMore={onOpenMore}
      />,
    );
    expect(screen.getByLabelText('Toutes les pages').getAttribute('aria-current')).toBe('page');
  });

  it('est masqué dès md (mobile uniquement) et ne monte qu\'en back-office, jamais côté caisse', () => {
    // Le composant lui-même porte la classe responsive...
    const src = readFileSync('components/bo-mobile/BoMobileBottomNav.tsx', 'utf8');
    expect(src).toMatch(/md:hidden fixed bottom-0/);
    // ...et AppShell ne le monte QUE dans la branche backOffice.
    const appShell = readFileSync('components/AppShell.tsx', 'utf8');
    expect(appShell).toMatch(/\{backOffice && \(\s*<BoMobileBottomNav/);
  });
});

describe('BoMobileHeader', () => {
  it('affiche le libellé de la section active (menu) par défaut', async () => {
    currentPath = '/billing';
    const { default: BoMobileHeader } = await import('@/components/bo-mobile/BoMobileHeader');
    render(<BoMobileHeader />);
    expect(screen.getByRole('heading', { name: 'Facturation' })).toBeTruthy();
  });

  it('une page peut surcharger le titre via useBoMobileHeaderTitle', async () => {
    currentPath = '/customers/abc123';
    const { default: BoMobileHeader } = await import('@/components/bo-mobile/BoMobileHeader');
    const { BoMobileHeaderProvider, useBoMobileHeaderTitle } = await import('@/components/bo-mobile/BoMobileHeaderContext');

    function PageSettingTitle() {
      useBoMobileHeaderTitle('Camille Lefèvre');
      return null;
    }

    render(
      <BoMobileHeaderProvider>
        <BoMobileHeader />
        <PageSettingTitle />
      </BoMobileHeaderProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Camille Lefèvre' })).toBeTruthy();
  });
});

describe('AppShell — câblage de la nav mobile BO', () => {
  const appShell = readFileSync('components/AppShell.tsx', 'utf8');

  it('en back-office, le slot mobile rend BoMobileHeader — jamais TopBar', () => {
    const idx = appShell.indexOf('{backOffice ? (');
    expect(idx).toBeGreaterThan(-1);
    const block = appShell.slice(idx, idx + 400);
    expect(block).toMatch(/<BoMobileHeader \/>/);
  });

  it("côté caisse, TopBar reste rendu avec exactement le même comportement qu'avant (subscription null, backOffice false)", () => {
    expect(appShell).toMatch(/subscription=\{null\}/);
    expect(appShell).toMatch(/backOffice=\{false\}/);
  });

  it('la bottom nav et le padding de contenu associé sont réservés au back-office', () => {
    expect(appShell).toMatch(/\{backOffice && \(\s*<BoMobileBottomNav/);
    expect(appShell).toMatch(/backOffice \? 'pb-16 md:pb-0 md:rounded-2xl md:border md:border-border' : ''/);
  });

  it('enveloppe le contexte d\'en-tête BO uniquement en back-office', () => {
    expect(appShell).toMatch(/return backOffice \? <BoMobileHeaderProvider>\{shell\}<\/BoMobileHeaderProvider> : shell;/);
  });

  it('« Plus » referme l\'overlay d\'un second tap (toggle), au lieu de forcer l\'ouverture', () => {
    expect(appShell).toMatch(/onOpenMore=\{\(\) => setMenuOpen\(\(o\) => !o\)\}/);
  });
});

describe('AllPagesOverlay — reste au-dessus de la barre basse mobile BO (retour utilisateur)', () => {
  const overlay = readFileSync('components/AllPagesOverlay.tsx', 'utf8');

  it("en back-office sous md, l'overlay s'arrête avant la barre basse (ne la recouvre plus)", () => {
    expect(overlay).toMatch(/backOffice\s*\n?\s*\?\s*'bottom-\[calc\(3\.5rem\+env\(safe-area-inset-bottom\)\)\]\s+md:bottom-0/);
  });

  it('côté caisse (backOffice=false), le positionnement reste inchangé (bottom-0, pb-safe)', () => {
    expect(overlay).toMatch(/:\s*'bottom-0 pb-safe'/);
    // Toujours top-0 pl-safe pr-safe en commun aux deux cas, jamais de pb-safe
    // inconditionnel qui redonnerait à la caisse un calcul différent.
    expect(overlay).toMatch(/fixed top-0 right-0 left-0 z-\[60\]/);
  });
});
