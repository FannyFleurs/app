'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SIDEBAR_ITEMS, type SidebarItem } from '../Sidebar';
import type { Permission } from '@/lib/auth/rbac';
import { activeNavHref } from '@/lib/nav/active';
import Icon from '../Icon';

/** Entrées fixes de la barre basse mobile back-office, dans l'ordre choisi
 *  avec l'utilisateur (Tableau de bord / Ventes / Clients / Facturation).
 *  Résolues depuis SIDEBAR_ITEMS (jamais redéfinies en dur) pour hériter
 *  automatiquement icône, libellé et permission requise. */
const BO_BOTTOM_NAV_HREFS = ['/dashboard', '/ventes', '/customers', '/billing'];

interface Props {
  hiddenPaths: string[];
  permissions: Set<Permission>;
  moreOpen: boolean;
  onOpenMore: () => void;
}

/**
 * Barre de navigation basse du back-office mobile (`<md`), remplace l'usage
 * de `TopBar` dans ce slot — voir `AppShell.tsx`. Ne rend jamais rien côté
 * caisse : ce composant n'est monté que dans la branche `backOffice`.
 */
export default function BoMobileBottomNav({ hiddenPaths, permissions, moreOpen, onOpenMore }: Props) {
  const path = usePathname();

  const tabs = BO_BOTTOM_NAV_HREFS
    .map((href) => SIDEBAR_ITEMS.find((i) => i.href === href))
    .filter((i): i is SidebarItem => !!i)
    .filter((i) => !i.perm || permissions.has(i.perm))
    .filter((i) => i.required || !hiddenPaths.includes(i.href));

  const activeHref = moreOpen ? null : activeNavHref(path, tabs.map((t) => t.href));

  return (
    // Mêmes tons que la sidebar BO desktop : fond --brand-primary-deep,
    // actif en jaune de marque (--brand-primary-soft) — même langage que
    // le reste de l'app (« le jaune signale ce qui est actif »).
    <nav
      className="md:hidden fixed bottom-0 inset-x-0 z-40 flex items-stretch pb-safe"
      style={{ backgroundColor: 'var(--brand-primary-deep)' }}
      aria-label="Navigation back-office"
    >
      {tabs.map((t) => {
        const active = t.href === activeHref;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? 'page' : undefined}
            className="flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[56px] py-1.5"
            style={active ? { color: 'var(--brand-primary-soft)' } : undefined}
          >
            <span className={active ? '' : 'text-white/70'}>
              <Icon name={t.icon} size={22} />
            </span>
            <span className={`text-[11px] leading-tight truncate max-w-full ${active ? 'font-semibold' : 'text-white/70'}`}>
              {t.label}
            </span>
          </Link>
        );
      })}
      <button
        onClick={onOpenMore}
        aria-label="Toutes les pages"
        aria-current={moreOpen ? 'page' : undefined}
        className="flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[56px] py-1.5"
        style={moreOpen ? { color: 'var(--brand-primary-soft)' } : undefined}
      >
        <span className={moreOpen ? '' : 'text-white/70'}>
          <Icon name="menu" size={22} />
        </span>
        <span className={`text-[11px] leading-tight truncate max-w-full ${moreOpen ? 'font-semibold' : 'text-white/70'}`}>
          Plus
        </span>
      </button>
    </nav>
  );
}
