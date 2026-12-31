'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import TopBar from './TopBar';
import LeftRail from './LeftRail';
import AllPagesOverlay from './AllPagesOverlay';
import BoMobileHeader from './bo-mobile/BoMobileHeader';
import BoMobileBottomNav from './bo-mobile/BoMobileBottomNav';
import { BoMobileHeaderProvider } from './bo-mobile/BoMobileHeaderContext';
import WakeLockKeeper from './WakeLockKeeper';
import PaidOrderNotifier from './PaidOrderNotifier';
import SupportNotifier from './SupportNotifier';
import SchoolModeBanner from './SchoolModeBanner';
import SessionKeepAlive from './SessionKeepAlive';
import type { Role, Permission } from '@/lib/auth/rbac';
import { BRAND_THEME, type AutoLogoutMode } from '@/lib/settings/pos-ui';
import { readUiScale, UI_SCALE_KEY, UI_SCALE_EVENT, UI_SCALE_DEFAULT } from '@/lib/ui/ui-scale';

interface User { id: string; fullName: string; role: Role; email: string; color?: string | null }

export interface SubscriptionInfo {
  plan: string;
  status: string;
  period_end: string | null;
  cancel_at_period_end: boolean;
}

interface Props {
  user: User;
  hiddenPaths: string[];
  autoLogoutMode: AutoLogoutMode;
  autoLogoutMinutes: number;
  /** CA du jour sur la TopBar (icône œil), null si désactivé/non applicable
   *  (back-office, poste non appairé, ou réglage boutique désactivé) — voir
   *  ca-reveal-server.ts et app/(app)/layout.tsx. */
  caReveal: { storeId: string } | null;
  headerTabs: string[];
  subscription: SubscriptionInfo | null;
  permissions: Permission[];
  /**
   * Vue back-office (sous-domaine bo.) : sidebar en menu complet,
   * pas de bouton caisse, quelques pages supplementaires (Societe).
   */
  backOffice?: boolean;
  /**
   * Mode sombre — préférence PERSONNELLE de l'utilisateur, appliquée
   * UNIQUEMENT au back-office (jamais à la caisse, voir le commentaire plus
   * bas). Valeur initiale lue côté serveur (users.bo_dark_mode) ; le bouton
   * du rail la fait ensuite évoluer et la persiste via PATCH /api/me.
   */
  darkMode?: boolean;
  children: React.ReactNode;
}

export default function AppShell({
  user, hiddenPaths, autoLogoutMode, autoLogoutMinutes, caReveal, headerTabs,
  subscription, permissions, backOffice = false, darkMode = false, children,
}: Props) {
  const permSet = new Set(permissions);
  const [menuOpen, setMenuOpen] = useState(false);
  const router = useRouter();
  const pathname = usePathname();

  // Couleur d'accent effective : celle choisie AU POSTE (localStorage) prime
  // sur celle de l'organisation. Se met à jour en direct quand le poste change
  // sa couleur (événement) ou depuis un autre onglet (storage).
  /**
   * Un seul habillage : celui de la marque, en clair.
   *
   * La couleur d'accent et le mode sombre étaient réglables par poste. Deux
   * caisses côte à côte pouvaient afficher deux verts différents, et chaque
   * écran ajouté devait être vérifié dans quatre combinaisons. HelloPos a
   * maintenant une identité, elle ne se négocie plus poste par poste.
   *
   * Il n'y a plus de `data-mode` : l'attribut ne valait plus que « light » et
   * plus une seule règle CSS ne le lisait. Le mode clair est celui de `:root`.
   */
  const appliedTheme = BRAND_THEME;

  // Mode sombre — préférence personnelle, BACK-OFFICE UNIQUEMENT.
  //
  // Un mode sombre réglable par poste a existé, puis a été retiré (#187) :
  // deux caisses côte à côte pouvaient afficher des habillages différents
  // aux yeux des clients, et chaque écran devait être vérifié dans quatre
  // combinaisons. La caisse garde donc un habillage unique, imposé.
  //
  // Le back-office n'a pas ce problème (vu par une seule personne, sur son
  // propre écran) : posé via `data-bo-dark` (jamais `data-mode`, qui ne
  // doit plus réapparaître), lu seulement quand `data-bo="1"` est aussi
  // présent — donc sans aucun effet sur la caisse même si l'attribut était
  // posé par erreur.
  const [dark, setDark] = useState(darkMode);
  useEffect(() => setDark(darkMode), [darkMode]);
  useEffect(() => {
    document.body.setAttribute('data-theme', appliedTheme);
    // Back-office : palette neutre (charcoal/gris) via data-bo. La caisse garde
    // l'identité verte. Retiré au démontage / hors BO.
    if (backOffice) {
      document.body.setAttribute('data-bo', '1');
      if (dark) document.body.setAttribute('data-bo-dark', '1');
      else document.body.removeAttribute('data-bo-dark');
    } else {
      document.body.removeAttribute('data-bo');
      document.body.removeAttribute('data-bo-dark');
    }
    return () => {
      document.body.removeAttribute('data-bo');
      document.body.removeAttribute('data-bo-dark');
    };
  }, [appliedTheme, backOffice, dark]);

  function toggleDarkMode() {
    const next = !dark;
    setDark(next);
    void fetch('/api/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bo_dark_mode: next }),
    });
  }

  // Échelle de l'interface, réglée par appareil (cet écran). On démarre à 1
  // (identique au rendu serveur, pas de désync d'hydratation) puis on lit la
  // valeur locale après montage, et on réagit en direct au changement fait
  // depuis la page de réglages (événement) ou depuis un autre onglet (storage).
  const [uiScale, setUiScale] = useState<number>(UI_SCALE_DEFAULT);
  useEffect(() => {
    setUiScale(readUiScale());
    const onScale = (e: Event) => {
      const detail = (e as CustomEvent<number>).detail;
      setUiScale(typeof detail === 'number' ? detail : readUiScale());
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === UI_SCALE_KEY) setUiScale(readUiScale());
    };
    window.addEventListener(UI_SCALE_EVENT, onScale);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(UI_SCALE_EVENT, onScale);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // App native iOS : au retour d'arrière-plan, le WebView conserve parfois une
  // mise en page à l'échelle calculée sur un viewport périmé — l'affichage
  // apparaît « cassé » jusqu'à un relancement complet de l'app. À chaque
  // reprise (onglet redevenu visible / rotation), on ré-applique l'échelle EN
  // DEUX TEMPS — retour à 100 % puis valeur enregistrée à l'image suivante —
  // ce qui force le moteur à recalculer la mise en page, comme le ferait un
  // relancement. Sans effet si aucune échelle n'est réglée.
  useEffect(() => {
    function reapply() {
      if (readUiScale() === UI_SCALE_DEFAULT) return;
      setUiScale(UI_SCALE_DEFAULT);
      requestAnimationFrame(() => setUiScale(readUiScale()));
    }
    function onVis() { if (document.visibilityState === 'visible') reapply(); }
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pageshow', reapply);
    window.addEventListener('orientationchange', reapply);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pageshow', reapply);
      window.removeEventListener('orientationchange', reapply);
    };
  }, []);

  // Le rail gauche reste visible sous l'overlay « Toutes les pages ». Si
  // l'utilisateur clique un item du rail, la route change : on referme alors
  // l'overlay pour révéler la page demandée.
  useEffect(() => { setMenuOpen(false); }, [pathname]);

  // Couleur de la barre système iOS/Android (`theme-color`) : BLANC, pour se
  // fondre avec l'en-tête blanc de l'app sur mobile.
  //
  // Avant, on la forçait au vert de marque. Mais l'en-tête mobile est blanc :
  // iOS peignait donc une bande verte au-dessus d'un en-tête blanc — un
  // « halo » détaché, visible ou non selon la position de la barre d'adresse
  // de Safari (en haut / en bas) propre à chaque iPhone. En blanc, la barre
  // système prolonge l'en-tête sans rupture.
  //
  // Mode sombre (back-office uniquement) : même fond que la page ET la
  // sidebar (--bg — voir globals.css, déjà la source commune des deux
  // depuis les précédents correctifs), pour que la barre système suive
  // elle aussi. Lue en CSS calculé plutôt que dupliquée en dur ici : elle
  // reste exacte même si --bg change un jour, sans synchronisation manuelle
  // à refaire à deux endroits. La caisse n'est jamais concernée (`dark` ne
  // peut être vrai que si `backOffice` l'est aussi, voir plus haut) — cet
  // effet s'exécute après celui qui pose `data-bo-dark` (déclaré avant,
  // donc appliqué en premier dans le même rendu), --bg y est donc déjà à
  // jour au moment de la lecture.
  //
  // La dépendance à `pathname` reste : Next.js ré-applique la `themeColor` du
  // viewport racine à chaque navigation ; on ré-affirme donc la couleur après
  // chaque changement de route (sans quoi une valeur héritée pourrait revenir).
  useEffect(() => {
    let meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    const bg = getComputedStyle(document.body).getPropertyValue('--bg').trim();
    meta.content = (backOffice && dark && bg) ? bg : '#FFFFFF';
  }, [pathname, backOffice, dark]);

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  }

  // Auto-logout par inactivité (mode 'timer').
  // Fonctionnalité de sécurité pour la CAISSE (poste partagé) : on ne l'applique
  // PAS au back-office, où une déconnexion en pleine saisie n'a pas de sens.
  useEffect(() => {
    if (backOffice) return;
    if (autoLogoutMode !== 'timer' || autoLogoutMinutes <= 0) return;
    let lastActivity = Date.now();
    const events = ['mousedown', 'keydown', 'touchstart'];
    function tick() { lastActivity = Date.now(); }
    events.forEach((e) => window.addEventListener(e, tick));
    const interval = window.setInterval(() => {
      if (Date.now() - lastActivity > autoLogoutMinutes * 60_000) {
        void logout();
      }
    }, 30_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, tick));
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLogoutMode, autoLogoutMinutes]);

  // Auto-logout après chaque vente (caisse uniquement, jamais en back-office)
  useEffect(() => {
    if (backOffice) return;
    if (autoLogoutMode !== 'after_sale') return;
    function onSale() { void logout(); }
    window.addEventListener('webpos:sale_validated', onSale);
    return () => window.removeEventListener('webpos:sale_validated', onSale);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLogoutMode]);

  // Déconnexion rapide au clavier : Espace + Entrée (l'une tenue, l'autre
  // pressée, peu importe l'ordre) — se déconnecter sans toucher l'écran,
  // dans le même esprit que la détection de PIN au clavier (PinLogin.tsx).
  // Jamais pendant une saisie de texte (champ focalisé), pour ne pas
  // interférer avec une utilisation normale du clavier.
  //
  // CAPTURE sur window (donc AVANT le scanner de code-barres de la caisse,
  // qui écoute en capture sur document et avale — preventDefault +
  // stopPropagation — chaque caractère seul tapé hors d'un champ) : window
  // précède document dans la phase de capture, donc ce listener voit
  // l'événement en premier, qu'il soit ensuite avalé ou non — plus besoin
  // que la touche choisie échappe elle-même au scanner.
  //
  // RAPPEL IMPORTANT : la touche choisie ici doit être une touche que le
  // scanner de code-barres ne peut JAMAIS produire (voir l'ensemble de
  // caractères accepté par le scanner, CashRegister.tsx : chiffres, lettres,
  // -._/). Un chiffre (ex. « 0 », essayé puis abandonné le 31/10) se
  // retrouve dans la quasi-totalité des codes-barres numériques (EAN/UPC) :
  // si son relâchement (keyup) n'a pas encore été traité quand le scanner
  // envoie l'Entrée de fin de scan, le raccourci se déclenche à tort et
  // déconnecte silencieusement l'utilisateur EN PLEIN SCAN — l'article
  // scanné semble alors ne jamais s'ajouter au panier, sans aucune erreur
  // visible. Espace, lui, n'apparaît jamais dans l'ensemble accepté par le
  // scanner : aucun risque de collision, quel que soit le contenu scanné.
  useEffect(() => {
    const held = new Set<string>();
    let fired = false;
    function inField(e: KeyboardEvent): boolean {
      const t = e.target as HTMLElement | null;
      return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (inField(e)) return;
      if (e.key !== ' ' && e.key !== 'Enter') return;
      const other = e.key === ' ' ? 'Enter' : ' ';
      if (held.has(other) && !fired) {
        fired = true;
        e.preventDefault();
        void logout();
      }
      held.add(e.key);
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      held.delete(e.key);
      if (held.size === 0) fired = false;
    }
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Zones de sécurité (encoche, barre de titre macOS de l'app « Conçue pour
  // iPad »…) : posées sur CE conteneur racine, donc hors de la rangée
  // sidebar+contenu. En BO, son fond (bg-bg, ivoire) créait une bande claire
  // au-dessus de la sidebar colorée, disjointe d'elle. On colore ce fond dans
  // les mêmes tons que la sidebar (--brand-primary-deep) UNIQUEMENT en BO :
  // la carte de contenu (blanche, posée plus bas) n'est pas concernée ; côté
  // caisse, bg-bg reste inchangé.
  const shell = (
    <div
      className={`app-shell-root h-app overflow-hidden flex flex-col pt-safe pl-safe pr-safe pb-safe ${backOffice ? '' : 'bg-bg'} ${uiScale !== UI_SCALE_DEFAULT ? 'ui-scaled' : ''}`}
      style={{
        ...(backOffice ? { backgroundColor: 'var(--brand-primary-deep)' } : undefined),
        ...(uiScale !== UI_SCALE_DEFAULT ? ({ ['--ui-scale' as string]: String(uiScale) } as React.CSSProperties) : undefined),
      }}
    >
      <SessionKeepAlive />
      <SchoolModeBanner />
      <div className="flex-1 flex flex-row overflow-hidden min-h-0">
        {/* Sidebar verticale (desktop / tablette) — BACK-OFFICE uniquement.
            Côté caisse (hors BO), la navigation est en barre HORIZONTALE
            (TopBar) à toutes les tailles d'écran, y compris desktop : voir
            plus bas, la TopBar n'est alors plus limitée au mobile. */}
        {backOffice && (
          <LeftRail
            user={{ fullName: user.fullName, role: user.role }}
            hiddenPaths={hiddenPaths}
            headerTabs={headerTabs}
            permissions={permSet}
            onOpenMenu={() => setMenuOpen(true)}
            onLogout={() => void logout()}
            backOffice={backOffice}
            darkMode={dark}
            onToggleDarkMode={toggleDarkMode}
          />
        )}

        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          {/* En-tête mobile : TopBar côté caisse (à TOUTES les tailles, y
              compris desktop — c'est elle qui remplace le rail vertical dans
              cette vue) ; en back-office, le rail vertical prend le relais
              dès md, et c'est `BoMobileHeader` (dédié BO, voir
              components/bo-mobile/) qui occupe ce slot en mobile — jamais
              TopBar, pour ne rien changer au composant partagé avec la
              caisse. */}
          {backOffice ? (
            <div className="md:hidden">
              <BoMobileHeader />
            </div>
          ) : (
            <TopBar
              user={{ fullName: user.fullName, role: user.role, color: user.color }}
              hiddenPaths={hiddenPaths}
              headerTabs={headerTabs}
              subscription={null}
              caReveal={caReveal}
              permissions={permSet}
              onOpenMenu={() => setMenuOpen(true)}
              onLogout={() => void logout()}
              backOffice={false}
            />
          )}

          {/* Le cadre blanc (marge + coins arrondis + bordure) est posé ICI,
              une seule fois, et non page par page — mais UNIQUEMENT en
              back-office. Côté caisse, le contenu est affleurant (pas de
              marge/cadre) ; la seule séparation avec la TopBar vient de sa
              propre bordure basse (déjà posée dans TopBar).
              Le défilement appartient au cadre : les pages à mise en page fixe
              (caisse, liste-détail) le remplissent avec leur propre h-full.
              `pb-16` (BO mobile uniquement) laisse la place à la barre de
              navigation basse fixe, posée hors de ce conteneur défilant. */}
          <main className={`flex-1 min-h-0 overflow-hidden bg-bg relative ${backOffice ? 'md:p-3' : ''}`}>
            <div className={`h-full overflow-y-auto overflow-x-hidden bg-surface ${
              backOffice ? 'pb-16 md:pb-0 md:rounded-2xl md:border md:border-border' : ''
            }`}>
              {children}
            </div>
          </main>
        </div>
      </div>

      {backOffice && (
        <BoMobileBottomNav
          hiddenPaths={hiddenPaths}
          permissions={permSet}
          moreOpen={menuOpen}
          onOpenMore={() => setMenuOpen((o) => !o)}
        />
      )}

      {menuOpen && (
        <AllPagesOverlay
          role={user.role}
          hiddenPaths={hiddenPaths}
          permissions={permSet}
          backOffice={backOffice}
          onClose={() => setMenuOpen(false)}
          onLogout={() => void logout()}
        />
      )}

      {/* Maintient l'écran allumé tant que l'app est ouverte (iPad PWA) */}
      <WakeLockKeeper />

      {/* Notifications temps réel : paiement Stripe validé */}
      <PaidOrderNotifier />

      {/* Réponse à une demande d'assistance : la fenêtre s'ouvre en priorité
          sur l'écran d'où la demande est partie. */}
      <SupportNotifier />
    </div>
  );

  // Le contexte d'en-tête mobile BO n'a de sens qu'en back-office — inutile
  // (et un wrapper en moins) côté caisse.
  return backOffice ? <BoMobileHeaderProvider>{shell}</BoMobileHeaderProvider> : shell;
}
