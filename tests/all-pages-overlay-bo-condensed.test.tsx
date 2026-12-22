// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import AllPagesOverlay from '@/components/AllPagesOverlay';
import type { Permission } from '@/lib/auth/rbac';

/**
 * Demande utilisateur : « revois aussi le menu sur mobile, il faut qu'il
 * soit plus condensé » — s'applique UNIQUEMENT au BO (la caisse garde
 * exactement ses tailles de lignes/icônes actuelles) : lignes et puces
 * d'icône plus compactes, pour qu'une vingtaine d'entrées groupées tienne
 * sans défilement excessif sur un téléphone.
 */
function perms(...list: Permission[]): Set<Permission> {
  return new Set(list);
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) }) as unknown as Response));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('AllPagesOverlay — menu mobile condensé (BO uniquement)', () => {
  it('BO : lignes et icônes plus compactes (px-3 py-2.5, icône h-8 w-8)', () => {
    render(
      <AllPagesOverlay
        role="owner" hiddenPaths={[]} permissions={perms('pos.use')} backOffice
        onClose={vi.fn()} onLogout={vi.fn()}
      />,
    );
    const link = screen.getAllByRole('link').find((a) => a.getAttribute('href') === '/caisse')!;
    expect(link.className).toMatch(/px-3 py-2\.5/);
    expect(link.className).not.toMatch(/px-3\.5 py-3\.5/);
    const iconChip = link.querySelector('span')!;
    expect(iconChip.className).toMatch(/h-8 w-8/);
  });

  it("caisse (hors BO) : tailles inchangées (px-3.5 py-3.5, icône h-9 w-9)", () => {
    render(
      <AllPagesOverlay
        role="vendeur" hiddenPaths={[]} permissions={perms('pos.use')}
        onClose={vi.fn()} onLogout={vi.fn()}
      />,
    );
    const link = screen.getAllByRole('link').find((a) => a.getAttribute('href') === '/caisse')!;
    expect(link.className).toMatch(/px-3\.5 py-3\.5/);
    const iconChip = link.querySelector('span')!;
    expect(iconChip.className).toMatch(/h-9 w-9/);
  });
});
