'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SIDEBAR_ITEMS } from '../Sidebar';
import { activeNavHref } from '@/lib/nav/active';
import { useBrand } from '../BrandMark';
import { useBoMobileHeaderTitleState } from './BoMobileHeaderContext';

/**
 * En-tête mobile du back-office (remplace la `TopBar` partagée avec la
 * caisse — voir `AppShell.tsx`). Phase 1 : titre de la section courante
 * uniquement (dérivé du menu, ou surchargé via `useBoMobileHeaderTitle`
 * par une page future) ; recherche/filtres/actions par page viendront avec
 * la refonte de chaque page concernée.
 */
export default function BoMobileHeader() {
  const path = usePathname();
  const brand = useBrand();
  const overrideTitle = useBoMobileHeaderTitleState();

  const activeHref = activeNavHref(path, SIDEBAR_ITEMS.map((i) => i.href));
  const defaultTitle = SIDEBAR_ITEMS.find((i) => i.href === activeHref)?.label ?? 'Back-office';
  const title = overrideTitle ?? defaultTitle;

  return (
    // Mêmes tons que la sidebar BO desktop (--brand-primary-deep, jamais
    // neutralisé par le mode BO contrairement à --primary*) — évite le ton
    // sur ton d'un en-tête blanc.
    <header
      className="sticky top-0 z-40 shrink-0 flex items-center gap-2.5 h-14 px-3 text-white"
      style={{ backgroundColor: 'var(--brand-primary-deep)' }}
    >
      <Link href="/dashboard" className="shrink-0" title="Back-office">
        {(brand.bo_logo_url || brand.logo_url) && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={brand.bo_logo_url || brand.logo_url}
            alt={brand.brand_name || 'Back-office'}
            className="h-8 w-8 rounded-lg object-contain"
          />
        )}
      </Link>
      <h1 className="flex-1 min-w-0 truncate text-base font-semibold text-white">{title}</h1>
    </header>
  );
}
