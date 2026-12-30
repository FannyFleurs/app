'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { Role } from '@/lib/auth/rbac';
import { hasPermission, type Permission } from '@/lib/auth/rbac';
import Icon, { type IconName } from './Icon';
import { activeNavHref } from '@/lib/nav/active';

export interface SidebarItem {
  href: string;
  label: string;
  perm?: Permission;
  icon: IconName;
  group: string;
  /** Si true, l'utilisateur ne peut pas désactiver l'item via gestion d'accès. */
  required?: boolean;
  /** Si true, l'item n'apparaît que dans le back-office (sous-domaine bo.). */
  boOnly?: boolean;
  /** Si true, l'item n'apparaît QUE dans l'application (caisse), pas au BO. */
  appOnly?: boolean;
}

/**
 * Toute entrée porte une permission. Une entrée sans permission est visible de
 * TOUS les rôles — ce qui passait inaperçu tant qu'aucun rôle n'était vraiment
 * restreint, et faisait apparaître Stock ou Factures au comptable externe.
 */
export const SIDEBAR_ITEMS: SidebarItem[] = [
  // Vente — Caisse en premier
  { href: '/caisse',       label: 'Caisse',               icon: 'pos',          group: 'Vente',    perm: 'pos.use', required: true },
  // « Ma journée » suit une caisse ouverte sur un poste : à distance, il n'y a
  // pas de journée à tenir, c'est le tableau de bord qui répond.
  { href: '/ma-journee',   label: 'Ma journée',           icon: 'my-day',       group: 'Vente',    perm: 'pos.use', appOnly: true },
  // Consultation des ventes au back-office (l'équivalent « à distance » de la
  // liste des ventes de Ma journée) : par jour, filtrable par boutique.
  { href: '/ventes',       label: 'Ventes',               icon: 'cart',         group: 'Vente',    perm: 'pos.use', boOnly: true },
  { href: '/orders',       label: 'Commandes',            icon: 'orders',       group: 'Vente',    perm: 'pos.use' },
  // Pas d'entrée « Écran atelier » : c'est une application à part, sur le
  // sous-domaine ecran., posée sur une tablette murale et rattachée à sa
  // boutique une fois pour toutes. On ne l'ouvre pas depuis une autre page.
  { href: '/invoices',     label: 'Factures',             icon: 'invoices',     group: 'Vente',    perm: 'customers.read' },
  { href: '/billing',      label: 'Facturation',          icon: 'invoices',     group: 'Vente',    perm: 'customers.read', boOnly: true },
  // Acompte/solde d'une prestation (ex. mariage) réglé par virement : la
  // caisse virtuelle de la boutique choisie encaisse sans poste physique,
  // donc sans intérêt depuis la caisse elle-même — back-office uniquement.
  { href: '/remote-checkout', label: 'Encaissement à distance', icon: 'transfer', group: 'Vente', perm: 'invoices.create', boOnly: true },
  { href: '/vouchers',     label: 'Avoirs & cartes cadeaux', icon: 'loyalty',    group: 'Vente',    perm: 'pos.use' },
  // Relation
  { href: '/customers',    label: 'Clients',              icon: 'customers',    group: 'Relation', perm: 'customers.read' },
  // Catalogue
  { href: '/products',     label: 'Produits',             icon: 'products',     group: 'Catalogue',perm: 'products.read' },
  { href: '/pricing',      label: 'Gestion de prix',      icon: 'products',     group: 'Catalogue',perm: 'products.write', boOnly: true },
  // Les étiquettes s'impriment depuis le poste, sur l'imprimante qui y est
  // reliée : la page n'a rien à faire dans un back-office à distance.
  { href: '/labels',       label: 'Étiquettes',           icon: 'print',        group: 'Catalogue',perm: 'products.read', appOnly: true },
  { href: '/categories',   label: 'Catégories',           icon: 'categories',   group: 'Catalogue',perm: 'products.read' },
  // Imprimée depuis un ordinateur relié à une imprimante classique (pas le
  // poste de caisse) : outil de back-office, pas un geste de caisse.
  { href: '/price-signs',  label: 'Affiches prix',        icon: 'print',        group: 'Catalogue',perm: 'products.read', boOnly: true },
  // Modifie le prix (remise) des articles : outil de back-office, pas un
  // geste de caisse — imprime ensuite les étiquettes depuis cet ordinateur.
  { href: '/promotions',   label: 'Opérations commerciales', icon: 'discount',   group: 'Catalogue',perm: 'products.write', boOnly: true },
  { href: '/suppliers',    label: 'Fournisseurs',         icon: 'truck',        group: 'Catalogue',perm: 'products.read' },
  { href: '/stock',        label: 'Stock',                icon: 'stock',        group: 'Catalogue',perm: 'products.read' },
  { href: '/stock/transfer', label: 'Transfert stock',    icon: 'transfer',     group: 'Catalogue',perm: 'stock.adjust' },
  { href: '/inventory',    label: 'Inventaire',           icon: 'closures',     group: 'Catalogue',perm: 'stock.adjust' },
  { href: '/receptions',   label: 'Réceptions',           icon: 'package',      group: 'Catalogue',perm: 'stock.adjust' },
  // Pilotage (en bas — pas en haut)
  { href: '/dashboard',    label: 'Tableau de bord',      icon: 'dashboard',    group: 'Pilotage', perm: 'settings.read' },
  { href: '/reports',      label: 'Rapports',             icon: 'exports',      group: 'Pilotage', perm: 'settings.read', boOnly: true },
  { href: '/reports/objectifs', label: 'Objectifs',       icon: 'star',         group: 'Pilotage', perm: 'settings.read' },
  { href: '/remises',      label: 'Remises',              icon: 'discount',     group: 'Pilotage', perm: 'settings.read', boOnly: true },
  { href: '/commandes-rejetees', label: 'Commandes rejetées', icon: 'warning', group: 'Pilotage', perm: 'settings.read', boOnly: true },
  // Journal des espèces et des gestes sensibles. Sous `closures.daily` : c'est
  // le registre de qui ouvre le tiroir et annule une vente — il regarde le
  // travail de l'équipe, il ne s'adresse pas à elle.
  { href: '/historiques',  label: 'Historiques',          icon: 'fiscal',       group: 'Pilotage', perm: 'closures.daily' },
  // Entrées du comptable externe. Elles doivent exister ICI : n'ayant plus
  // `settings.read`, il ne voit plus l'entrée « Paramètres » et n'aurait aucun
  // chemin vers la comptabilité depuis le back-office.
  { href: '/exports',      label: 'Exports comptables',   icon: 'exports',      group: 'Pilotage', perm: 'fiscal.export',   boOnly: true },
  // Système
  { href: '/settings/users', label: 'Utilisateurs',       icon: 'users',        group: 'Système',  perm: 'users.read' },
  { href: '/settings',     label: 'Paramètres',           icon: 'settings',     group: 'Système',  perm: 'settings.read', required: true },
  // Assistance — sa propre section, pas un réglage rangé sous « Système ».
  // Ouverte à tous les rôles et non masquable : une boutique qui aurait caché
  // cette entrée n'aurait plus de chemin pour signaler la panne. Elle a par
  // ailleurs son bouton permanent dans le rail et la barre du haut : signaler
  // une caisse à l'arrêt ne doit pas commencer par ouvrir un menu.
  { href: '/support',      label: 'Assistance',           icon: 'comment',      group: 'Assistance', perm: 'support.request', required: true },
];

const GROUP_ORDER = ['Vente', 'Relation', 'Catalogue', 'Pilotage', 'Système', 'Assistance'];

export default function Sidebar({
  role, hiddenPaths = [], onItemClick,
}: { role: Role; hiddenPaths?: string[]; onItemClick?: () => void }) {
  const path = usePathname();
  const visible = SIDEBAR_ITEMS.filter((i) => !i.perm || hasPermission(role, i.perm))
    .filter((i) => i.required || !hiddenPaths.includes(i.href));
  const activeHref = activeNavHref(path, visible.map((i) => i.href));

  return (
    <nav className="px-2 pt-2 pb-6 space-y-3">
      {GROUP_ORDER.map((g) => {
        const items = visible.filter((i) => i.group === g);
        if (items.length === 0) return null;
        return (
          <div key={g}>
            <div className="px-3 mb-1 text-[10px] uppercase tracking-widest text-ink-soft/60 font-semibold">
              {g}
            </div>
            <div className="space-y-0.5">
              {items.map((i) => {
                const active = i.href === activeHref;
                return (
                  <Link
                    key={i.href}
                    href={i.href}
                    onClick={onItemClick}
                    className={`nav-link py-2 ${active ? 'nav-link-active' : ''}`}
                  >
                    <span className="shrink-0 text-accent-deep">
                      <Icon name={i.icon} size={22} />
                    </span>
                    <span className="truncate">{i.label}</span>
                  </Link>
                );
              })}
            </div>
            <div className="h-px bg-border/60 mx-3 mt-2" />
          </div>
        );
      })}
    </nav>
  );
}
