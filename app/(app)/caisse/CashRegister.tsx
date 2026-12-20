'use client';

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { formatEUR, round2 } from '@/lib/services/money';
import { getOrCreateDeviceId } from '@/lib/device';
import OfflineBanner from '@/components/OfflineBanner';
import { enqueueSale } from '@/lib/offline/queue';
import { offlinePosEnabled } from '@/lib/offline/sync';
import RegisterPicker from './RegisterPicker';
import { type PickedCustomer } from './CustomerPickerModal';
import { type OnboardingStatus } from './WelcomeOnboarding';
import dynamic from 'next/dynamic';
import Icon from '@/components/Icon';
import CategoryIcon, { categoryIconDef } from '@/lib/category-icons';
import { useSchoolMode, isSchoolCustomerId } from '@/lib/school-mode';
import { tileMetrics, type PosUiSettings, type PosTileSize } from '@/lib/settings/pos-ui';
import { type DiscountReasonsSettings } from '@/lib/settings/discount-reasons';
import { confirmThemed } from '@/lib/ui/dialog';
import { readRoamingChoice, writeRoamingChoice, clearRoamingChoice } from '@/lib/caisse/roaming';
import { submitSaleValidation, type CheckoutMethod, type CheckoutPayment } from '@/lib/pos/sale-checkout';
import { splitPaymentsForAccountSettlement } from '@/lib/pos/split-combined-payment';

// Modales chargées à la demande : aucune ne s'affiche au premier rendu, donc
// on les sort du bundle initial de la caisse (temps d'affichage plus court).
const BarcodeScannerModal = dynamic(() => import('./BarcodeScannerModal'), { ssr: false });
const PaymentModal = dynamic(() => import('./PaymentModal'), { ssr: false });
const ReceiptPreviewModal = dynamic(() => import('./ReceiptPreviewModal'), { ssr: false });
const HoldListModal = dynamic(() => import('./HoldListModal'), { ssr: false });
const OpenSessionModal = dynamic(() => import('./OpenSessionModal'), { ssr: false });
const WelcomeOnboarding = dynamic(() => import('./WelcomeOnboarding'), { ssr: false });
const FreePriceModal = dynamic(() => import('./FreePriceModal'), { ssr: false });
const CustomerPickerModal = dynamic(() => import('./CustomerPickerModal'), { ssr: false });
const LineDiscountModal = dynamic(() => import('./LineDiscountModal'), { ssr: false });
const JustificationModal = dynamic(() => import('./JustificationModal'), { ssr: false });
const CartActionsModal = dynamic(() => import('./CartActionsModal'), { ssr: false });
const OrderModal = dynamic(() => import('./OrderModal'), { ssr: false });

export interface PosProduct {
  id: string;
  name: string;
  sale_price_ttc: number;
  price_is_free: boolean;
  tax_rate: number;
  tax_rate_id: string;
  tax_rate_code: string;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  barcode: string | null;
  extra_barcodes?: string[] | null;
  sku: string | null;
  image_url: string | null;
  short_description: string | null;
  is_customizable: boolean;
  is_top_product: boolean;
  /** Pack d'articles : à la vente, éclate en ses composants (chacun décompté du stock). */
  is_pack?: boolean;
  /** Si true, AUCUNE remise (client ou globale) n'est appliquée. Cartes cadeaux. */
  no_discount?: boolean;
  /** Remise propre à l'article (fiche produit) — appliquée au scan/à l'ajout. */
  discount_type?: 'percent' | 'amount' | null;
  discount_value?: number | null;
  /** Remise automatique de la catégorie, active aujourd'hui pour cette
   *  boutique (page Catégories) — cumulable avec les remises ci-dessus. */
  category_discount_type?: 'percent' | 'amount' | null;
  category_discount_value?: number | null;
  /** Couleur de fond #RRGGBB pour la tuile caisse (migration 0018). */
  color?: string | null;
  tags: string[];
  /** Suivi de stock activé sur la fiche article. */
  track_stock?: boolean;
  /** Stock de la boutique courante (toutes variantes), null si non calculé. */
  stock_qty?: number | null;
}

export interface Category {
  id: string;
  name: string;
  color: string | null;
  /** Clé d'icône (cf. lib/category-icons). Null = tuile en aplat de couleur. */
  icon: string | null;
  image_url: string | null;
  visible_in_pos?: boolean;
}

export interface CartLine {
  key: string;
  product_id: string | null;
  variant_id: string | null;
  label: string;
  unit_price_ttc: number;
  quantity: number;
  discount_amount: number;
  tax_rate: number;
  tax_rate_code: string;
  metadata: Record<string, unknown>;
  /**
   * Catégorie résolue pour une ligne SANS produit (commande web/OGF — voir
   * order-intake.ts/resolveCategoryId). Portée ici uniquement pour que
   * syncLines() la retransmette à chaque resynchro — sinon elle était
   * effacée en silence dès le premier rappel du ticket (setLines remplace
   * toutes les lignes de la vente à chaque appel).
   */
  category_id?: string | null;
}

export interface TaxRate { id: string; code: string; rate: number; is_default: boolean; }

interface Props {
  stores: { id: string; code: string; name: string }[];
  registers: {
    id: string; store_id: string; code: string; name: string;
    device_id: string | null; device_name: string | null;
  }[];
  taxRates: TaxRate[];
  /** Taux TVA par défaut spécifique à chaque boutique (code), sinon défaut org. */
  storeTaxDefaults?: Record<string, string>;
  /** Taille des tuiles produit par boutique (voir tile-size-server.ts),
   *  sinon défaut organisation (posUi.tile_size). */
  storeTileSizes?: Record<string, PosTileSize>;
  /** Affichage de la bulle de stock par boutique (voir show-stock-server.ts),
   *  sinon défaut organisation (posUi.show_stock). */
  storeShowStock?: Record<string, boolean>;
  currentUser: { id: string; name: string; role: string };
  posUi: PosUiSettings;
  /** Motifs de remise (ligne/panier) et obligation de justification — voir
   *  Paramètres → Motifs de remise. Ne concerne pas le retrait d'un article,
   *  qui garde sa propre liste fixe (JustificationModal, kind "remove"). */
  discountReasons: DiscountReasonsSettings;
  /** Si false, le bouton "Commande differee (retrait a date)" est masque. */
  deferredOrdersEnabled: boolean;
  /** Droit `pos.roaming_device` (Paramètres → Permissions par rôle) : ce
   *  compte peut choisir sa caisse SANS lier l'appareil en permanence
   *  (poste itinérant — plusieurs boutiques depuis un même appareil
   *  personnel, sans intervention d'un admin pour libérer un poste à
   *  chaque changement). Calculé côté serveur, jamais fait confiance au
   *  client seul. */
  canRoam?: boolean;
  /** État initial résolu côté serveur (poste appairé + session ouverte) pour
   *  un 1er rendu sans « Chargement caisse… ». Null si non appairé. */
  initial?: { deviceId: string; storeId: string; registerId: string; sessionId: string | null } | null;
}

type View = { kind: 'categories' } | { kind: 'products'; categoryId: string | 'uncategorized' };

const FREE_PRICE_TAX_CODE_DEFAULT = 'TVA20';

/**
 * Cache catalogue (produits + catégories) par boutique — « stale-while-revalidate ».
 * En mémoire (survit aux navigations SPA) + sessionStorage (survit à un reload).
 * Permet à la caisse de peindre le catalogue INSTANTANÉMENT au retour, pendant
 * qu'une actualisation se fait en fond. On ne montre plus une grille vide le
 * temps du round-trip réseau.
 */
const _catalogMem = new Map<string, { products: PosProduct[]; categories: Category[] }>();
function readCatalogCache(storeId: string): { products: PosProduct[]; categories: Category[] } | null {
  const mem = _catalogMem.get(storeId);
  if (mem) return mem;
  try {
    const raw = sessionStorage.getItem(`webpos_catalog:${storeId}`);
    if (raw) {
      const v = JSON.parse(raw) as { products: PosProduct[]; categories: Category[] };
      _catalogMem.set(storeId, v);
      return v;
    }
  } catch { /* stockage indisponible / quota */ }
  return null;
}
function writeCatalogCache(storeId: string, v: { products: PosProduct[]; categories: Category[] }): void {
  _catalogMem.set(storeId, v);
  try { sessionStorage.setItem(`webpos_catalog:${storeId}`, JSON.stringify(v)); } catch { /* quota */ }
}

/**
 * Résout un article scanné par son code : code principal, SKU, ou l'un des
 * codes-barres supplémentaires (multi-EAN). Insensible à la casse.
 */
/**
 * Variantes EAN-13 / UPC-A d'un même code-barres : un UPC-A (12 chiffres)
 * est l'EAN-13 (13 chiffres) correspondant SANS son zéro de tête — deux
 * représentations du MÊME article. Scanner/caisse configurés différemment
 * (l'un envoie/stocke en UPC-A, l'autre en EAN-13) ne matchaient alors
 * jamais en égalité stricte alors qu'il s'agit bien du même code. Renvoie
 * le code lui-même, plus sa variante zéro-de-tête ajouté/retiré si
 * applicable (sinon juste [code]).
 */
function eanVariants(code: string): string[] {
  if (/^\d{12}$/.test(code)) return [code, '0' + code];
  if (/^0\d{12}$/.test(code)) return [code, code.slice(1)];
  return [code];
}

export function matchProductByCode(products: PosProduct[], code: string): PosProduct | undefined {
  const c = code.trim();
  if (!c) return undefined;
  const up = c.toUpperCase();
  const candidates = new Set([c, up, ...eanVariants(c), ...eanVariants(up)]);
  const exact = products.find((p) =>
    (p.barcode != null && candidates.has(p.barcode)) ||
    (p.sku != null && candidates.has(p.sku)) ||
    (p.extra_barcodes?.some((b) => candidates.has(b)) ?? false),
  );
  if (exact) return exact;
  // Repli « contient » (même comparaison que le filtre de recherche visible,
  // voir visibleProducts) — UNIQUEMENT si elle désigne un seul article sans
  // ambiguïté. Un code scanné qui ne correspond pas EXACTEMENT au
  // barcode/SKU enregistré (espace superflu, caractère invisible, variante
  // de format d'un même scanner/douchette...) échouait alors en silence au
  // scan direct, alors que la recherche manuelle (qui utilise cette même
  // comparaison « contient ») retrouvait toujours l'article — bug remonté
  // en production : l'utilisateur devait systématiquement passer par la
  // recherche et cliquer la tuile pour obtenir ce que le scan direct aurait
  // dû faire lui-même. Restreint au SKU/code-barres (pas au nom) : un code
  // scanné n'a pas de raison de se recouper avec un libellé produit.
  // Comparaison dans LES DEUX sens : le champ stocké contient le code
  // scanné (scan partiel — mêmes 5 derniers chiffres d'un EAN, comme la
  // recherche visible) OU le code scanné contient le champ stocké (le
  // scanner ajoute un caractère parasite en trop — espace, retour chariot
  // mal filtré — autour du vrai code).
  const lower = c.toLowerCase();
  const contains = (field: string | null | undefined): boolean => {
    if (!field) return false;
    const f = field.toLowerCase();
    return f.includes(lower) || lower.includes(f);
  };
  const loose = products.filter((p) =>
    contains(p.sku) || contains(p.barcode) ||
    (p.extra_barcodes?.some((b) => contains(b)) ?? false),
  );
  return loose.length === 1 ? loose[0] : undefined;
}

export default function CashRegister({
  stores, registers, taxRates, storeTaxDefaults, storeTileSizes, storeShowStock, currentUser, posUi, discountReasons, deferredOrdersEnabled, initial, canRoam,
}: Props) {
  // Mode école : quand actif, on ne fait AUCUN appel mutant côté serveur.
  // La caisse a une session fictive auto-ouverte, les lignes restent en
  // local, "encaisser" génère un faux ticket. Toutes les données sont
  // détruites au passage en mode normal.
  const schoolMode = useSchoolMode();

  // Liaison poste (device) <-> caisse : 1 poste = 1 caisse.
  // - deviceId : UUID cote client, stocke en localStorage.
  // - registerId/storeId : non renseignes tant que la caisse n'a pas
  //   ete choisie (premier accès sur ce poste). Un ecran de selection
  //   s'affiche pour que l'utilisateur pique une caisse libre.
  // Seed serveur (poste appairé) : la caisse s'affiche dès le 1er rendu.
  const [deviceId, setDeviceId] = useState<string | null>(initial?.deviceId ?? null);
  const [storeId, setStoreId] = useState<string>(initial?.storeId ?? '');
  const [registerId, setRegisterId] = useState<string>(initial?.registerId ?? '');
  const [pickerNeeded, setPickerNeeded] = useState(false);
  // true SEULEMENT quand cet appareil utilise un choix itinérant (pas de
  // liaison permanente) — jamais pour un compte qui a juste la permission
  // pos.roaming_device mais travaille sur un poste lié en permanence. Sert
  // uniquement au repère visuel "quelle boutique" (voir roamingStoreName).
  const [isRoamingSession, setIsRoamingSession] = useState(false);

  // Taille des tuiles : propre à CETTE boutique si réglée (voir
  // app/(app)/pos-settings — réglage par boutique), sinon défaut organisation.
  const effectiveTileSize: PosTileSize = storeTileSizes?.[storeId] ?? posUi.tile_size;
  const metrics = useMemo(() => tileMetrics(effectiveTileSize), [effectiveTileSize]);
  const effectiveShowStock: boolean = storeShowStock?.[storeId] ?? posUi.show_stock;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Identifiant durable (cookie + localStorage) : survit aux
    // redémarrages à froid de la PWA iOS, sinon le poste redemanderait sa
    // caisse à chaque réouverture.
    const id = getOrCreateDeviceId();
    setDeviceId(id);
    const bound = registers.find((r) => r.device_id === id);
    if (bound) {
      setStoreId(bound.store_id);
      setRegisterId(bound.id);
      setPickerNeeded(false);
      setIsRoamingSession(false);
      return;
    }
    // Pas de liaison permanente sur cet appareil : pour un compte itinérant
    // (pos.roaming_device), un choix précédent — jamais lié, mémorisé en
    // local uniquement — peut encore tenir (caisse toujours libre). Sinon,
    // écran de sélection comme pour un poste neuf.
    const roaming = canRoam ? readRoamingChoice() : null;
    const stillFree = roaming
      ? registers.find((r) => r.id === roaming.registerId && !r.device_id)
      : undefined;
    if (roaming && stillFree) {
      setStoreId(roaming.storeId);
      setRegisterId(roaming.registerId);
      setPickerNeeded(false);
      setIsRoamingSession(true);
    } else {
      if (roaming) clearRoamingChoice(); // caisse reprise par un poste fixe entre-temps
      setStoreId('');
      setRegisterId('');
      setPickerNeeded(true);
      setIsRoamingSession(false);
    }
  }, [registers, canRoam]);

  /** Choix "itinérant" (pos.roaming_device) : jamais une liaison permanente
   *  en base, jamais d'appel réseau — juste la mémoire locale de l'appareil. */
  const chooseRoaming = useCallback((sId: string, rId: string) => {
    writeRoamingChoice(sId, rId);
    setStoreId(sId);
    setRegisterId(rId);
    setPickerNeeded(false);
    setIsRoamingSession(true);
  }, []);

  /** Revient à l'écran de choix de boutique, sans toucher à une éventuelle
   *  liaison permanente d'un autre poste. */
  const changeStore = useCallback(() => {
    clearRoamingChoice();
    setIsRoamingSession(false);
    setStoreId('');
    setRegisterId('');
    setSessionId(null);
    sessionKnownRef.current = false;
    setPickerNeeded(true);
  }, []);

  const [sessionId, setSessionId] = useState<string | null>(initial?.sessionId ?? null);
  // Session déjà résolue côté serveur (poste appairé) → pas d'écran de
  // chargement au 1er rendu. La vérification client se fait ensuite en fond.
  const [sessionLoading, setSessionLoading] = useState(!initial);
  const sessionKnownRef = useRef<boolean>(!!initial);
  const [showOpenSession, setShowOpenSession] = useState(false);
  // Journée déjà fermée (Z scellé) pour cette boutique aujourd'hui : la caisse
  // reste fermée, seule une réouverture par un responsable est possible.
  const [sealedToday, setSealedToday] = useState(false);
  // Statut « journée fermée » résolu (fetch termine) : on n'auto-ouvre la
  // modale de fond de caisse qu'une fois connu, pour éviter qu'elle s'affiche
  // une fraction de seconde avant que « journée fermée » ne soit su.
  const [sealedResolved, setSealedResolved] = useState(false);
  // Réouverture d'une journée fermée : réservée aux responsables (closures.daily).
  const canReopen = ['super_admin', 'owner', 'manager'].includes(currentUser.role);
  // Accueil première connexion : statut des premières étapes (null = pas encore su).
  const [onboarding, setOnboarding] = useState<OnboardingStatus | null>(null);

  const [products, setProducts] = useState<PosProduct[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>({ kind: 'categories' });

  const [saleId, setSaleId] = useState<string | null>(null);
  const [lines, setLines] = useState<CartLine[]>([]);
  const [savingLines, setSavingLines] = useState(false);
  const [showPayment, setShowPayment] = useState(false);
  const [receipt, setReceipt] = useState<{
    id: string; number: string; saleId: string; customerId: string | null;
    loyalty: { earned: number; redeemed: number; new_balance: number } | null;
    change?: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Modes de règlement actifs de la boutique (ouverture du tiroir par mode,
  // voir lib/settings/payment-method-drawer.ts) — chargés une fois la
  // boutique résolue, réutilisés par le raccourci "CB" (quickPayCard) sans
  // requête supplémentaire à chaque tap.
  const [paymentMethods, setPaymentMethods] = useState<Array<{ kind: CheckoutMethod; opens_drawer?: boolean }>>([]);
  const [cbBusy, setCbBusy] = useState(false);
  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    void (async () => {
      const r = await fetch(`/api/payment-methods?store_id=${encodeURIComponent(storeId)}`);
      if (cancelled || !r.ok) return;
      const j = await r.json();
      setPaymentMethods((j.methods as Array<{ kind: CheckoutMethod; opens_drawer?: boolean }>) ?? []);
    })();
    return () => { cancelled = true; };
  }, [storeId]);
  const [showHeld, setShowHeld] = useState(false);
  const [showFreePrice, setShowFreePrice] = useState<{
    label?: string;
    /**
     * Renseigné UNIQUEMENT quand la saisie prix libre part d'un article du
     * catalogue marqué "prix libre" (addProduct ci-dessous) — jamais pour un
     * montant libre ad hoc (raccourci F2, sans article). La ligne garde
     * alors le lien vers l'article : sa famille, son taux de TVA de fiche
     * suivent, au lieu de retomber "Sans famille" comme une ligne anonyme.
     */
    productId?: string;
    taxRateCode?: string;
  } | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [showSettle, setShowSettle] = useState(false);
  // Combine la vente en cours et le solde dû du client en un seul règlement
  // (clic sur la pastille « En compte », visible uniquement quand le panier
  // n'est pas vide — voir accountSettlement sur PaymentModal). Réinitialisé
  // à chaque changement de client, avec customerBalances, et dès que le
  // panier se vide (plus rien à combiner).
  const [includeAccountDue, setIncludeAccountDue] = useState(false);
  useEffect(() => {
    if (lines.length === 0) setIncludeAccountDue(false);
  }, [lines.length]);
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [discountLineKey, setDiscountLineKey] = useState<string | null>(null);
  const [justifyAction, setJustifyAction] = useState<
    | { kind: 'remove'; key: string }
    | { kind: 'lineDiscount'; key: string; amount: number }
    | { kind: 'cartDiscount'; amount: number; mode: 'percent' | 'amount' }
    | null
  >(null);
  const [cartComment, setCartComment] = useState('');
  // Panneau « Remise » / « Commentaire » (ex-« Actions »), ou fermé.
  const [cartActions, setCartActions] = useState<'discount' | 'comment' | null>(null);
  // Ouverture tiroir : état d'envoi + éclair de confirmation discret.
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [drawerFlash, setDrawerFlash] = useState(false);
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [heldCount, setHeldCount] = useState(0);
  const [showScanner, setShowScanner] = useState(false);
  // Recherche repliée par défaut : ouverte via la loupe (près du panier
  // en attente) ou la touche « / ».
  const [searchOpen, setSearchOpen] = useState(false);
  // Panier glissé en mode mobile : ouvert via le bouton flottant OU via
  // un swipe horizontal (gauche = ouvrir, droite = fermer).
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  // Détection swipe horizontal sur mobile pour basculer entre catalogue
  // et panier. Seuil : ≥ 60 px horizontaux, vertical < 60 px.
  const swipeRef = useRef<{ x: number; y: number; t: number } | null>(null);
  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    if (!t) return;
    swipeRef.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  }
  function onTouchEnd(e: React.TouchEvent, intent: 'open' | 'close') {
    const start = swipeRef.current;
    swipeRef.current = null;
    const end = e.changedTouches[0];
    if (!start || !end) return;
    // Un appui sur un bouton/lien du ticket (ex. « Annuler », « Remise ») peut,
    // avec le pouce, dériver de >60 px et être pris pour un swipe de fermeture :
    // le ticket glissait alors hors écran et la popup de confirmation
    // apparaissait par-dessus le catalogue. On ignore donc les gestes qui se
    // terminent sur un contrôle interactif.
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea, [role="button"]')) return;
    const dx = end.clientX - start.x;
    const dy = end.clientY - start.y;
    if (Math.abs(dy) > 60) return;
    if (Date.now() - start.t > 600) return;
    if (intent === 'open' && dx < -60) setMobileCartOpen(true);
    else if (intent === 'close' && dx > 60) setMobileCartOpen(false);
  }

  // Retrait d'une ligne du panier en glissant son bloc vers la gauche — même
  // seuil (≥ 60 px horizontaux, < 60 px vertical, < 600 ms) que le swipe
  // catalogue/panier ci-dessus, sur une ref dédiée (un seul doigt à la fois
  // sur l'écran de toute façon, mais on évite de mélanger les deux gestes).
  const lineSwipeRef = useRef<{ x: number; y: number; t: number } | null>(null);
  function onLineTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    if (!t) return;
    lineSwipeRef.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  }
  function onLineTouchEnd(e: React.TouchEvent, key: string) {
    const start = lineSwipeRef.current;
    lineSwipeRef.current = null;
    const end = e.changedTouches[0];
    if (!start || !end) return;
    const dx = end.clientX - start.x;
    const dy = end.clientY - start.y;
    if (Math.abs(dy) > 60) return;
    if (Date.now() - start.t > 600) return;
    if (dx < -60) removeLine(key);
  }

  // Mac (app iOS « Conçue pour iPad » exécutée sur Mac) : on y agrandit
  // uniquement les éléments PÉRIPHÉRIQUES de la caisse (barre de recherche/
  // actions, panier ticket), jamais la zone centrale des tuiles. La détection
  // reste côté client (jamais `navigator` au rendu serveur) : l'état démarre à
  // false, identique au SSR, puis se met à jour après montage — pas de
  // désynchronisation d'hydratation.
  const [isMacApp, setIsMacApp] = useState(false);
  useEffect(() => {
    try {
      const nav = window.navigator;
      const apple = /Mac|iPad|iPhone/.test(nav.platform || '')
        || /Mac|iPad|iPhone/.test(nav.userAgent || '');
      const touchLike = (nav.maxTouchPoints ?? 0) > 0;
      const finePointerHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
      // iPad/iPhone réels : pointeur grossier, pas de hover -> exclus.
      // Mac en navigateur classique : aucun point tactile -> exclu.
      // App iPad sur Mac : plateforme Apple + tactile émulé + souris/trackpad.
      setIsMacApp(apple && touchLike && finePointerHover);
    } catch { /* pas de matchMedia : on reste en affichage standard */ }
  }, []);

  // Largeur du panier ticket (redimensionnable, persistée en localStorage)
  const DEFAULT_TICKET_WIDTH = 360; // 300 * 1.2
  // Sur Mac, un ticket un peu plus large accompagne l'agrandissement des
  // éléments périphériques sans empiéter sur la zone des tuiles.
  const MAC_TICKET_WIDTH = 450;
  const [ticketWidth, setTicketWidth] = useState<number>(DEFAULT_TICKET_WIDTH);
  const dragging = useRef(false);
  useEffect(() => {
    const raw = localStorage.getItem('webpos_ticket_width');
    const stored = Number(raw ?? '');
    if (raw != null && Number.isFinite(stored) && stored >= 280 && stored <= 600) {
      setTicketWidth(stored);          // choix explicite de l'utilisateur : prioritaire
    } else if (isMacApp) {
      setTicketWidth(MAC_TICKET_WIDTH); // défaut Mac, seulement sans réglage enregistré
    }
  }, [isMacApp]);
  useEffect(() => {
    function onMove(e: MouseEvent) {
      if (!dragging.current) return;
      const w = Math.max(280, Math.min(600, window.innerWidth - e.clientX));
      setTicketWidth(w);
    }
    function onUp() {
      if (dragging.current) {
        dragging.current = false;
        document.body.style.cursor = '';
        localStorage.setItem('webpos_ticket_width', String(ticketWidth));
      }
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, [ticketWidth]);
  const [loyalty, setLoyalty] = useState<{
    enabled: boolean;
    balance_euros: number;
    min_redeem: number;
    used: number;
  }>({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
  // Montant de fidélité à utiliser, saisi librement (par défaut le solde
  // entier). Remis à jour dès que le solde change (nouveau client, retrait).
  const [loyaltyAmountStr, setLoyaltyAmountStr] = useState('');
  useEffect(() => {
    setLoyaltyAmountStr(loyalty.balance_euros > 0 ? String(loyalty.balance_euros) : '');
  }, [loyalty.balance_euros, loyalty.enabled]);
  // Champ de saisie du montant de fidélité : masqué par défaut (bouton
  // simple « Utiliser le solde entier »), révélé au clic sur « Modifier ».
  const [editingLoyaltyAmount, setEditingLoyaltyAmount] = useState(false);

  // Soldes complémentaires du client (cartes cadeau, compte client, avoirs)
  // affichés dans la zone ticket. Rafraîchis quand un client est attaché.
  const [customerBalances, setCustomerBalances] = useState<{
    gift_card_balance: number;
    account_balance: number;
    credit_notes_balance: number;
  }>({ gift_card_balance: 0, account_balance: 0, credit_notes_balance: 0 });

  const searchRef = useRef<HTMLInputElement>(null);
  // Conteneur scrollable du catalogue : cible de la recomposition forcée iOS
  // (voir nudgeRepaint plus bas).
  const catalogScrollRef = useRef<HTMLDivElement>(null);

  // Écran & livraison : la valeur reçue du serveur est au niveau organisation
  // (le poste n'est pas encore lié côté serveur). On la réaffine par boutique
  // une fois le storeId connu — chaque boutique active/désactive la commande
  // différée indépendamment.
  const [deferredEnabled, setDeferredEnabled] = useState(deferredOrdersEnabled);
  // « Écran & Livraison » réellement RÉSOLU pour cette boutique ? Le poste
  // appairé est déjà seedé côté serveur à la valeur de SA boutique (donc
  // résolu) ; sinon on attend la confirmation avant d'afficher le bouton, pour
  // qu'il n'apparaisse JAMAIS puis disparaisse quand l'option est décochée.
  const [deferredResolved, setDeferredResolved] = useState<boolean>(!!initial);

  // Charge produits + catégories + réglage écran/livraison. Extrait en
  // fonction réutilisable : appelée au changement de boutique, mais aussi en
  // silence par la vérification automatique du catalogue plus bas (prix
  // modifié au BO pendant que la caisse reste ouverte).
  const loadCatalog = useCallback(async (sId: string) => {
    const [pRes, cRes, sdRes] = await Promise.all([
      fetch(`/api/products?pos=1&store_id=${encodeURIComponent(sId)}`),
      fetch(`/api/categories?pos=1&store_id=${encodeURIComponent(sId)}`),
      fetch(`/api/settings/screen-delivery?store_id=${encodeURIComponent(sId)}`),
    ]);
    let freshProducts: PosProduct[] | null = null;
    let freshCategories: Category[] | null = null;
    if (pRes.ok) {
      const j = await pRes.json();
      freshProducts = j.products.map((p: Record<string, unknown>) => ({
        ...p,
        sale_price_ttc: Number(p.sale_price_ttc),
        tax_rate: Number(p.tax_rate),
        discount_value: p.discount_value != null ? Number(p.discount_value) : null,
        category_discount_value: p.category_discount_value != null ? Number(p.category_discount_value) : null,
      })) as PosProduct[];
      setProducts(freshProducts);
    }
    if (cRes.ok) {
      freshCategories = (await cRes.json()).categories as Category[];
      setCategories(freshCategories);
    }
    if (sdRes.ok) setDeferredEnabled(Boolean((await sdRes.json()).settings?.enabled));
    // Valeur confirmée pour cette boutique : le bouton peut désormais refléter
    // l'état réel (affiché si activé, définitivement masqué sinon).
    setDeferredResolved(true);
    // Met le cache à jour avec les données fraîches.
    if (freshProducts && freshCategories) {
      writeCatalogCache(sId, { products: freshProducts, categories: freshCategories });
    }
  }, []);

  // Dernier horodatage catalogue connu (voir /api/products/catalog-version) —
  // sert de référence à la vérification automatique ci-dessous. null tant
  // qu'aucune référence n'a encore été posée (nouvelle boutique).
  const catalogVersionRef = useRef<string | null>(null);

  // Charge produits + catégories (re-fetch a chaque changement de boutique —
  // la portee par boutique peut varier). Pose aussi la référence de version
  // juste après, pour que les vérifications suivantes ne rechargent que si
  // quelque chose a RÉELLEMENT changé depuis ce chargement frais.
  useEffect(() => {
    if (!storeId) return;
    // Peinture instantanée depuis le cache (stale-while-revalidate) : le
    // catalogue précédent s'affiche tout de suite pendant l'actualisation.
    const cached = readCatalogCache(storeId);
    if (cached) {
      if (cached.products.length) setProducts(cached.products);
      if (cached.categories.length) setCategories(cached.categories);
    }
    catalogVersionRef.current = null;
    void (async () => {
      await loadCatalog(storeId);
      try {
        const vRes = await fetch('/api/products/catalog-version');
        if (vRes.ok) catalogVersionRef.current = ((await vRes.json()) as { version: string | null }).version;
      } catch { /* pas grave : posée au prochain cycle de vérification */ }
    })();
  }, [storeId, loadCatalog]);

  // Vérification automatique du catalogue : un prix modifié au back-office
  // pendant que la caisse reste ouverte (sans jamais être quittée des yeux)
  // ne se voyait auparavant qu'après un rechargement manuel de la page.
  // Interrogation légère (juste un horodatage, pas le catalogue entier) —
  // ne recharge les produits que si ce dernier a changé. Totalement
  // silencieux : aucun écran de chargement, le panier en cours n'est jamais
  // touché (les lignes du panier sont des instantanés indépendants, voir
  // CartLine — elles ne référencent pas les objets `products`).
  const checkCatalogVersion = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await fetch('/api/products/catalog-version');
      if (!res.ok) return;
      const { version } = await res.json() as { version: string | null };
      if (catalogVersionRef.current !== null && version !== catalogVersionRef.current) {
        catalogVersionRef.current = version;
        void loadCatalog(storeId);
        return;
      }
      catalogVersionRef.current = version;
    } catch { /* réseau indisponible : on retentera au prochain cycle */ }
  }, [storeId, loadCatalog]);

  useEffect(() => {
    if (!storeId) return;
    const t = setInterval(() => { void checkCatalogVersion(); }, 15000);
    return () => clearInterval(t);
  }, [storeId, checkCatalogVersion]);

  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') void checkCatalogVersion();
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [checkCatalogVersion]);

  // iOS en PWA « standalone » throttle la peinture après une navigation : les
  // mises à jour issues d'un fetch (le catalogue) ne sont composées qu'au
  // premier geste, si bien que les articles n'apparaissent qu'après un clic sur
  // l'écran. On force une recomposition imperceptible dès que le catalogue (ou
  // une étape de chargement) change, pour que l'affichage soit immédiat.
  const nudgeRepaint = useCallback(() => {
    if (typeof window === 'undefined') return;
    const el = catalogScrollRef.current ?? document.documentElement;
    el.style.opacity = '0.999';
    requestAnimationFrame(() => {
      requestAnimationFrame(() => { el.style.opacity = ''; });
    });
  }, []);
  useEffect(() => {
    nudgeRepaint();
  }, [deviceId, storeId, sessionLoading, sessionId, products.length, categories.length, nudgeRepaint]);

  // Vérifie session caisse
  const refreshSession = useCallback(async () => {
    if (!registerId) return;
    // On n'affiche « Chargement caisse… » QUE si l'état session est encore
    // inconnu. Si le serveur l'a déjà fourni (poste appairé) ou qu'on l'a déjà
    // chargé, on rafraîchit EN FOND, sans écran de chargement (évite le flash
    // et le blocage de peinture iOS PWA).
    if (!sessionKnownRef.current) setSessionLoading(true);
    // Mode école : on simule une session ouverte sans appeler le serveur.
    if (schoolMode) {
      setSessionId('school-session');
      sessionKnownRef.current = true;
      setSessionLoading(false);
      return;
    }
    const res = await fetch(`/api/cash-sessions?register_id=${registerId}`);
    if (res.ok) {
      const j = await res.json();
      setSessionId(j.session?.id ?? null);
    }
    // Journée fermée aujourd'hui pour cette boutique ? (bloque la réouverture
    // hors responsable, et évite de redemander le fond de caisse après une
    // fermeture définitive).
    try {
      const n = new Date();
      const day = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
      const cr = await fetch(`/api/closures/daily/today?date=${day}${storeId ? `&store_id=${encodeURIComponent(storeId)}` : ''}`);
      if (cr.ok) setSealedToday(Boolean((await cr.json()).sealed_at));
    } catch { /* statut inconnu : on ne bloque pas */ }
    setSealedResolved(true);
    sessionKnownRef.current = true;
    setSessionLoading(false);
  }, [registerId, storeId, schoolMode]);

  useEffect(() => { void refreshSession(); }, [refreshSession]);

  // Re-vérifie la session au retour sur l'onglet / réveil de la tablette :
  // détecte une clôture faite entre-temps depuis un autre poste ou le BO
  // (sinon la caisse gardait l'ancienne session en mémoire et ne demandait
  // jamais la réouverture).
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') void refreshSession();
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshSession]);

  // Statut d'accueil : chargé uniquement quand il n'y a pas de session (nouvelle
  // caisse ou journée fermée). En cas d'échec ou hors première fois, on retombe
  // sur le comportement normal (ouverture directe de la modale fond de caisse).
  useEffect(() => {
    if (schoolMode) { setOnboarding({ has_category: true, has_product: true, has_customer: true, has_sale: true, first_time: false }); return; }
    if (sessionLoading || sessionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch('/api/onboarding/status');
        const s: OnboardingStatus = r.ok
          ? await r.json()
          : { has_category: false, has_product: false, has_customer: false, has_sale: false, first_time: false };
        if (!cancelled) setOnboarding(s);
      } catch {
        if (!cancelled) setOnboarding({ has_category: false, has_product: false, has_customer: false, has_sale: false, first_time: false });
      }
    })();
    return () => { cancelled = true; };
  }, [sessionLoading, sessionId, schoolMode]);

  // Arrivée sans session ouverte : on déclenche automatiquement la modale
  // "Ouvrir la caisse". Réarmé dès qu'une session redevient active, pour
  // se redéclencher après une clôture de journée. Exception : à la toute
  // première connexion (aucune vente), on affiche d'abord l'écran d'accueil.
  const autoPromptOnceRef = useRef(false);
  useEffect(() => {
    if (sessionLoading) return;
    if (sessionId) { autoPromptOnceRef.current = false; return; }
    if (!sealedResolved) return;          // on attend de savoir si la journée est fermée
    if (sealedToday) return;              // journée fermée : pas de réouverture auto
    if (onboarding === null) return;      // on attend le statut d'accueil
    if (onboarding.first_time) return;    // accueil affiché à la place
    if (autoPromptOnceRef.current) return;
    autoPromptOnceRef.current = true;
    setShowOpenSession(true);
  }, [sessionLoading, sessionId, sealedResolved, sealedToday, onboarding]);

  const refreshHeldCount = useCallback(async () => {
    if (!storeId) return;
    // Tickets en attente partagés par toute la boutique (pas par caisse).
    const r = await fetch(`/api/sales/held?store_id=${encodeURIComponent(storeId)}`);
    if (r.ok) {
      const j = await r.json();
      setHeldCount((j.held ?? []).length);
    }
  }, [storeId]);
  useEffect(() => { void refreshHeldCount(); }, [refreshHeldCount, showHeld]);

  // Persiste lignes côté serveur (debounced)
  useEffect(() => {
    if (!saleId) return;
    const t = setTimeout(() => { void syncLines(); }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, saleId]);

  // Persistance de la vente en cours sur le poste (scopée au register actif) :
  // si l'utilisateur quitte la caisse — typiquement en ouvrant la fiche d'un
  // client — puis revient, on retrouve le panier et le client.
  const cartKey = registerId ? `webpos_active_sale:${registerId}` : null;
  const restoredOnceRef = useRef(false);
  // Empêche l'effet de persistance d'écrire/supprimer la clé AVANT qu'on ait
  // tenté de restaurer. Sans ce garde, au remount saleId=null supprimerait la
  // vente mémorisée avant même que l'effet de restauration ait pu la lire.
  const restoreAttemptedRef = useRef(false);
  // Empêche d'ajouter deux fois l'article carte cadeau / bon d'achat en attente.
  const pendingItemHandled = useRef(false);
  // Passe à true quand la tentative de restauration d'un panier draft est
  // terminée : on n'injecte l'article en attente qu'APRÈS, pour qu'il ne soit
  // pas écrasé par le rechargement des lignes.
  const [restoreDone, setRestoreDone] = useState(false);

  // Restauration EN PREMIER (déclarée avant l'effet de persistance pour
  // s'exécuter avant lui) : au (re)mount, si un saleId est mémorisé pour ce
  // register et pointe encore sur une vente draft/on_hold, on recharge lignes
  // + client (+ fidélité / soldes via restoreCustomerForSale).
  useEffect(() => {
    if (!cartKey || restoredOnceRef.current) return;
    if (typeof window === 'undefined') return;
    restoredOnceRef.current = true;
    const stored = localStorage.getItem(cartKey);
    if (!stored) { restoreAttemptedRef.current = true; setRestoreDone(true); return; }
    void (async () => {
      try {
        const r = await fetch(`/api/sales/${stored}`);
        if (!r.ok) { localStorage.removeItem(cartKey); return; }
        const j = await r.json();
        const s = j.sale as { status?: string; user_id?: string; customer_id?: string | null } | undefined;
        const hasLines = Array.isArray(j.lines) && j.lines.length > 0;
        // On ne restaure QUE SON PROPRE panier en cours (draft) : un collègue
        // n'hérite pas silencieusement du panier d'un autre.
        if (!s || s.status !== 'draft' || s.user_id !== currentUser.id) {
          // Panier « draft » abandonné par un AUTRE utilisateur sur ce poste
          // (changement d'utilisateur) : au lieu de le perdre, on le met
          // automatiquement en attente. Il rejoint la liste « En attente »
          // partagée par toute la boutique, où n'importe qui peut le reprendre
          // pour l'encaisser.
          if (s && s.status === 'draft' && s.user_id !== currentUser.id && hasLines && !schoolMode) {
            const label = `Panier ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
            await fetch(`/api/sales/${stored}/hold`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ label }),
            }).catch(() => undefined);
            void refreshHeldCount();
          }
          localStorage.removeItem(cartKey);
          return;
        }
        setSaleId(stored);
        setLines((j.lines as Record<string, unknown>[]).map((l) => ({
          key: cryptoKey(),
          product_id: (l.product_id as string) ?? null,
          variant_id: (l.variant_id as string) ?? null,
          label: l.label as string,
          unit_price_ttc: Number(l.unit_price_ttc),
          quantity: Number(l.quantity),
          discount_amount: Number(l.discount_amount),
          tax_rate: Number(l.tax_rate),
          tax_rate_code: l.tax_rate_code as string,
          metadata: (l.metadata as Record<string, unknown>) ?? {},
          category_id: (l.category_id as string | null) ?? null,
        })));
        await restoreCustomerForSale(s.customer_id ?? null);
      } finally {
        // On n'autorise la persistance qu'après cette tentative.
        restoreAttemptedRef.current = true;
        setRestoreDone(true);
      }
    })();
  }, [cartKey, currentUser.id]);

  useEffect(() => {
    if (!cartKey || typeof window === 'undefined') return;
    if (!restoreAttemptedRef.current) return;
    // Un panier de démonstration ne se mémorise pas comme un vrai : son
    // identifiant ne mène nulle part côté serveur.
    if (saleId && !schoolMode) localStorage.setItem(cartKey, saleId);
    else localStorage.removeItem(cartKey);
  }, [cartKey, saleId, schoolMode]);

  const ensureSale = useCallback(async (): Promise<string | null> => {
    if (saleId) return saleId;
    if (!sessionId) { setError('Aucune session caisse ouverte.'); return null; }
    // Mode école : on génère un faux saleId, pas d'appel serveur
    if (schoolMode) {
      const fake = `school-${cryptoKey()}`;
      setSaleId(fake);
      return fake;
    }
    const res = await fetch('/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ store_id: storeId, register_id: registerId }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      if (j.error === 'NO_OPEN_CASH_SESSION') {
        // La journée a été clôturée (potentiellement depuis un autre poste) :
        // on invalide la session mémorisée et on invite à rouvrir la caisse.
        setSessionId(null);
        setShowOpenSession(true);
        setError('Journée clôturée : rouvrez la caisse pour encaisser.');
      } else {
        setError(j.error ?? 'Création vente impossible');
      }
      return null;
    }
    const { id } = await res.json();
    setSaleId(id);
    return id;
  }, [saleId, sessionId, storeId, registerId, schoolMode]);

  async function syncLines() {
    if (!saleId) return;
    if (schoolMode) return; // pas de persistance en mode école
    setSavingLines(true);
    setError(null);
    try {
      const res = await fetch(`/api/sales/${saleId}/lines`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines: lines.map((l) => ({
            product_id: l.product_id,
            variant_id: l.variant_id,
            label: l.label,
            unit_price_ttc: l.unit_price_ttc,
            quantity: l.quantity,
            discount_amount: l.discount_amount,
            tax_rate: l.tax_rate,
            tax_rate_code: l.tax_rate_code,
            metadata: l.metadata,
            category_id: l.category_id ?? null,
          })),
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(`Sync : ${j.error ?? 'erreur'}`);
      }
    } finally { setSavingLines(false); }
  }

  // Persiste le commentaire du ticket (sales.notes) : il figure ainsi sur le
  // ticket imprimé et sur la facture, pas seulement à l'écran.
  async function persistComment(text: string) {
    if (schoolMode) return;
    const id = saleId ?? await ensureSale();
    if (!id) return;
    try {
      await fetch(`/api/sales/${id}/comment`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ comment: text || null }),
      });
    } catch { /* réseau coupé : le commentaire reste au moins affiché en caisse */ }
  }

  // Top produits épinglés (max 4) affichés sur la première ligne de la grille catégories
  const topProducts = useMemo(
    () => products.filter((p) => p.is_top_product).slice(0, 4),
    [products],
  );

  // Catégories effectivement présentes (au moins 1 produit) + bucket "sans catégorie"
  const categoriesWithCounts = useMemo(() => {
    // Catégories visibles sur cette caisse (déjà filtrées par boutique côté
    // serveur). Un article dont la catégorie n'y figure pas (ex. catégorie
    // « toutes boutiques » non rattachée à ce poste) bascule en « sans
    // catégorie » pour rester accessible.
    const catIds = new Set(categories.map((c) => c.id));
    const counts = new Map<string, number>();
    for (const p of products) {
      const k = p.category_id && catIds.has(p.category_id) ? p.category_id : 'uncategorized';
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const cats = categories
      .map((c) => ({ ...c, count: counts.get(c.id) ?? 0 }))
      // Masque de l'accueil caisse : au moins 1 produit ET catégorie visible
      // (décocher « Visible sur la caisse » la retire, même si elle contient
      // un article en top).
      .filter((c) => c.count > 0 && c.visible_in_pos !== false);
    const uncat = counts.get('uncategorized') ?? 0;
    return { cats, uncategorized: uncat };
  }, [products, categories]);

  // Liste des produits affichés (en mode recherche OU dans une catégorie).
  // On filtre sur une valeur DIFFÉRÉE de la recherche : la frappe reste
  // fluide même avec plusieurs centaines de produits (le recalcul de la
  // grille ne bloque plus chaque touche).
  const deferredSearch = useDeferredValue(search);
  const searchQ = deferredSearch.trim().toLowerCase();
  const visibleProducts = useMemo(() => {
    if (searchQ) {
      // Recherche « contient » sur nom, SKU et code-barres : les 3 premières
      // lettres filtrent, chaque lettre supplémentaire affine. Le code-barres
      // est cherché en « contient » : taper les 5 derniers chiffres de l'EAN
      // suffit à retrouver l'article (pas besoin du code complet).
      return products.filter((p) =>
        p.name.toLowerCase().includes(searchQ) ||
        p.sku?.toLowerCase().includes(searchQ) ||
        (p.barcode ? p.barcode.toLowerCase().includes(searchQ) : false) ||
        (p.extra_barcodes?.some((b) => b.toLowerCase().includes(searchQ)) ?? false)
      );
    }
    if (view.kind === 'products') {
      const catIds = new Set(categories.map((c) => c.id));
      return products.filter((p) =>
        view.categoryId === 'uncategorized'
          // « Sans catégorie » inclut aussi les articles dont la catégorie
          // n'est pas visible sur cette caisse (sinon ils seraient orphelins).
          ? p.category_id == null || !catIds.has(p.category_id)
          : p.category_id === view.categoryId,
      );
    }
    return [];
  }, [products, searchQ, view, categories]);

  // Totaux locaux
  const totals = useMemo(() => {
    let ttc = 0, ht = 0, tva = 0, discount = 0;
    const byRate = new Map<number, { base_ht: number; tva: number; ttc: number }>();
    for (const l of lines) {
      const rawTtc = l.unit_price_ttc * l.quantity - l.discount_amount;
      const lineTtc = Math.max(0, round2(rawTtc));
      const lineHt = round2(lineTtc / (1 + l.tax_rate / 100));
      const lineTva = round2(lineTtc - lineHt);
      ttc = round2(ttc + lineTtc); ht = round2(ht + lineHt); tva = round2(tva + lineTva);
      discount = round2(discount + l.discount_amount);
      const b = byRate.get(l.tax_rate) ?? { base_ht: 0, tva: 0, ttc: 0 };
      b.base_ht = round2(b.base_ht + lineHt);
      b.tva = round2(b.tva + lineTva);
      b.ttc = round2(b.ttc + lineTtc);
      byRate.set(l.tax_rate, b);
    }
    return { ttc, ht, tva, discount, breakdown: Array.from(byRate.entries()).sort((a,b)=>b[0]-a[0]) };
  }, [lines]);

  // Fidélité portée au règlement : affichée dans le bloc total du panier
  // (Total plein − fidélité = reste à payer). Le total fiscal reste plein ;
  // c'est un affichage. Plafonné au total du ticket.
  const loyaltyApplied = round2(Math.min(loyalty.used, totals.ttc));
  const resteAPayer = round2(Math.max(0, totals.ttc - loyaltyApplied));
  // Solde dû du client, ajouté au règlement si la case est cochée (voir
  // includeAccountDue) — combine la vente en cours et le solde en un seul
  // encaissement (accountSettlement sur PaymentModal).
  const accountDueAmount = customer && customerBalances.account_balance < 0
    ? round2(-customerBalances.account_balance) : 0;
  const payableWithDue = round2(totals.ttc + (includeAccountDue ? accountDueAmount : 0));

  // Vente d'un PACK : on l'éclate en lignes composant (chacune avec son prix et
  // sa TVA). La remise du pack est répartie au prorata sur les composants — la
  // somme des lignes vaut donc le prix du pack. Chaque composant portant son
  // product_id, la décrémentation de stock à la validation le prend en charge.
  const addPack = useCallback(async (pack: PosProduct) => {
    void ensureSale();
    try {
      const r = await fetch(`/api/products/packs/${pack.id}`);
      if (!r.ok) { setError('Pack indisponible.'); return; }
      const { pack: data } = await r.json();
      const comps: Array<{ product_id: string; quantity: number; name: string; sale_price_ttc: number }> = data.items ?? [];
      if (comps.length === 0) { setError('Pack vide.'); return; }
      const weights = comps.map((c) => round2(c.sale_price_ttc * c.quantity));
      const discount = Math.max(0, Number(data.pack_discount_ttc) || 0);
      const parts = distributeProrata(round2(discount), weights);
      const catalog = productsRef.current;
      const newLines: CartLine[] = comps.map((c, i) => {
        const cp = catalog.find((x) => x.id === c.product_id);
        return {
          key: cryptoKey(),
          product_id: c.product_id, variant_id: null,
          label: c.name,
          unit_price_ttc: c.sale_price_ttc,
          quantity: c.quantity,
          discount_amount: parts[i] ?? 0,
          tax_rate: cp?.tax_rate ?? pack.tax_rate,
          tax_rate_code: cp?.tax_rate_code ?? pack.tax_rate_code,
          metadata: { pack_id: pack.id, pack_label: pack.name },
        };
      });
      setLines((cur) => [...cur, ...newLines]);
    } catch {
      setError('Pack indisponible (réseau).');
    }
  }, [ensureSale]);

  const addProduct = useCallback((p: PosProduct) => {
    if (p.is_pack) { void addPack(p); return; }
    void ensureSale();
    if (p.price_is_free) {
      setShowFreePrice({ label: p.name, productId: p.id, taxRateCode: p.tax_rate_code });
      return;
    }
    // Remise systématique du client : appliquée automatiquement à chaque ajout
    // SAUF si le produit est marqué "prix fort" (no_discount = true) — typiquement
    // les cartes cadeaux, qui sont toujours vendues au prix affiché.
    const autoPct = p.no_discount ? 0 : (customer?.default_discount_pct ?? 0);
    // Remise propre à l'article (fiche produit) : réduction par unité, appliquée
    // au scan/à l'ajout (comme sur l'étiquette). Cumulable avec la remise client.
    let prodDiscUnit = 0;
    if (p.discount_type && p.discount_value && p.discount_value > 0) {
      const reduced = p.discount_type === 'percent'
        ? p.sale_price_ttc * (1 - p.discount_value / 100)
        : p.sale_price_ttc - p.discount_value;
      prodDiscUnit = round2(Math.max(0, p.sale_price_ttc - Math.max(0, reduced)));
    }
    // Remise automatique de la catégorie (page Catégories, par boutique) :
    // déjà résolue "active aujourd'hui" côté serveur (voir /api/products).
    // Cumulable avec les deux remises ci-dessus.
    let catDiscUnit = 0;
    if (p.category_discount_type && p.category_discount_value && p.category_discount_value > 0) {
      const reduced = p.category_discount_type === 'percent'
        ? p.sale_price_ttc * (1 - p.category_discount_value / 100)
        : p.sale_price_ttc - p.category_discount_value;
      catDiscUnit = round2(Math.max(0, p.sale_price_ttc - Math.max(0, reduced)));
    }
    const lineDiscount = (qty: number) =>
      round2(round2((p.sale_price_ttc * qty * autoPct) / 100) + round2((prodDiscUnit + catDiscUnit) * qty));
    setLines((cur) => {
      const existing = cur.find(
        (l) => l.product_id === p.id
            && l.unit_price_ttc === p.sale_price_ttc
            && !l.metadata?.cart_discount
            && (l.metadata?.auto_discount_pct ?? 0) === autoPct
            && (l.metadata?.product_disc_unit ?? 0) === prodDiscUnit
            && (l.metadata?.category_disc_unit ?? 0) === catDiscUnit,
      );
      if (existing) {
        return cur.map((l) => (l === existing
          ? { ...l, quantity: l.quantity + 1, discount_amount: lineDiscount(l.quantity + 1) }
          : l));
      }
      return [...cur, {
        key: cryptoKey(),
        product_id: p.id, variant_id: null,
        label: p.name, unit_price_ttc: p.sale_price_ttc,
        quantity: 1, discount_amount: lineDiscount(1),
        tax_rate: p.tax_rate, tax_rate_code: p.tax_rate_code,
        metadata: {
          ...(autoPct > 0 ? { auto_discount_pct: autoPct } : {}),
          ...(prodDiscUnit > 0 ? { product_disc_unit: prodDiscUnit } : {}),
          ...(catDiscUnit > 0 ? { category_disc_unit: catDiscUnit } : {}),
        },
      }];
    });
  }, [ensureSale, customer, addPack]);

  // Référence stable vers addProduct : passée aux tuiles (mémoïsées) comme
  // onPick. Sans ça, l'identité de addProduct change à chaque vente (saleId /
  // client) et force le re-rendu de TOUTE la grille produits.
  const addProductRef = useRef(addProduct);
  addProductRef.current = addProduct;
  const onPickProductStable = useCallback((p: PosProduct) => addProductRef.current(p), []);

  // Précharge le chunk de l'écran de paiement dès qu'il y a un article au
  // panier : au moment d'appuyer sur « Paiement », le module est déjà chargé
  // (pas de délai de chargement du bundle).
  const hasLines = lines.length > 0;
  useEffect(() => {
    if (hasLines) void import('./PaymentModal').catch(() => {});
  }, [hasLines]);

  function useLoyalty(amountEuros: number) {
    if (!customer || amountEuros <= 0) return;
    const subtotal = lines.reduce((s, l) => s + round2(l.unit_price_ttc * l.quantity - l.discount_amount), 0);
    // Plafonné au panier ET au solde réellement disponible : amountEuros vient
    // désormais d'une saisie libre (jusque-là toujours égal au solde entier).
    const apply = Math.min(round2(amountEuros), round2(subtotal), round2(loyalty.balance_euros));
    if (apply <= 0) return;
    // La fidélité est un MOYEN DE PAIEMENT « Fidélité », pas une remise : on ne
    // touche PAS aux lignes (articles à plein prix, CA/TVA pleins). On mémorise
    // seulement le montant à porter au règlement (déjà plafonné au total).
    setLoyalty((cur) => ({ ...cur, used: apply, balance_euros: cur.balance_euros - apply }));
  }

  function removeLoyalty() {
    if (!loyalty.used) return;
    // Rien à défaire sur les lignes (la fidélité n'y touche plus) : on restaure
    // le solde disponible et on annule le montant réservé au règlement.
    setLoyalty((cur) => ({ ...cur, balance_euros: cur.balance_euros + cur.used, used: 0 }));
  }

  function addFreeBouquet(amount: number, taxCode: string, label: string) {
    const tax = taxRates.find((t) => t.code === taxCode) ?? taxRates[0]!;
    // Remise systématique du client appliquée AUSSI aux articles à prix libre
    // (bouquets, gerbes…), comme pour les produits catalogue.
    const autoPct = customer?.default_discount_pct ?? 0;
    const discount = autoPct > 0 ? round2((amount * autoPct) / 100) : 0;
    setLines((cur) => [...cur, {
      key: cryptoKey(),
      // Article du catalogue à l'origine de la saisie (addProduct) : garde le
      // lien, pour que la famille et les stats de l'article suivent. Null
      // pour un montant libre ad hoc (F2, sans article).
      product_id: showFreePrice?.productId ?? null, variant_id: null,
      label, unit_price_ttc: amount, quantity: 1, discount_amount: discount,
      tax_rate: tax.rate, tax_rate_code: tax.code,
      metadata: autoPct > 0 ? { freeform: true, auto_discount_pct: autoPct } : { freeform: true },
    }]);
    setShowFreePrice(null);
    void ensureSale();
  }

  // Article « en attente » déposé par la page « Avoirs & Cartes cadeaux »
  // (boutons « Nouvelle carte cadeau » / « Nouveau bon d'achat », qui saisissent
  // le montant puis redirigent ici). Au montage — dès qu'une caisse est ouverte
  // (panier disponible) — on ajoute la ligne au panier pour encaissement
  // classique, puis on purge la clé. Une seule fois par arrivée.
  useEffect(() => {
    if (pendingItemHandled.current) return;
    if (!sessionId || !restoreDone) return;
    let pending: { kind?: string; amount?: number; paid?: number } | null = null;
    try {
      const raw = localStorage.getItem('webpos_pending_cart_item');
      if (raw) pending = JSON.parse(raw);
    } catch { pending = null; }
    if (!pending) return;
    pendingItemHandled.current = true;
    try { localStorage.removeItem('webpos_pending_cart_item'); } catch { /* ignore */ }
    const amount = round2(Number(pending.amount));
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (pending.kind === 'voucher') {
      const paidParsed = round2(Number(pending.paid ?? amount));
      const paid = Number.isFinite(paidParsed) ? Math.max(0, Math.min(amount, paidParsed)) : amount;
      setLines((cur) => [...cur, {
        key: cryptoKey(), product_id: null, variant_id: null,
        label: 'Bon d\'achat', unit_price_ttc: amount, quantity: 1,
        discount_amount: round2(amount - paid),
        tax_rate: 0, tax_rate_code: 'CADEAU', metadata: { gift_card: true, kind: 'voucher' },
      }]);
    } else {
      setLines((cur) => [...cur, {
        key: cryptoKey(), product_id: null, variant_id: null,
        label: 'Carte cadeau', unit_price_ttc: amount, quantity: 1, discount_amount: 0,
        tax_rate: 0, tax_rate_code: 'CADEAU', metadata: { gift_card: true },
      }]);
    }
    void ensureSale();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, restoreDone]);

  function incLine(key: string, delta: number) {
    setLines((cur) => cur
      .map((l) => {
        if (l.key !== key) return l;
        const quantity = round2(l.quantity + delta);
        // Remise automatique (client et/ou produit) : proportionnelle à la
        // quantité, donc recalculée ici — sinon elle reste figée sur le
        // montant valable pour l'ancienne quantité quand on ajuste avec les
        // boutons +/-. Les lignes avec une remise manuelle (motif de
        // justification sur la ligne, ou part d'une remise globale panier)
        // ne sont jamais recalculées : leur montant reste celui choisi par
        // la caissière.
        if (l.metadata?.manual_discount_reason || l.metadata?.cart_discount) {
          return { ...l, quantity };
        }
        const autoPct = Number(l.metadata?.auto_discount_pct ?? 0);
        const prodDiscUnit = Number(l.metadata?.product_disc_unit ?? 0);
        const catDiscUnit = Number(l.metadata?.category_disc_unit ?? 0);
        if (autoPct <= 0 && prodDiscUnit <= 0 && catDiscUnit <= 0) return { ...l, quantity };
        const discount_amount = round2(round2((l.unit_price_ttc * quantity * autoPct) / 100) + round2((prodDiscUnit + catDiscUnit) * quantity));
        return { ...l, quantity, discount_amount };
      })
      .filter((l) => l.quantity > 0));
  }
  function removeLine(key: string) { setLines((cur) => cur.filter((l) => l.key !== key)); }
  // Demande de justification pour suppression (cartes / contrôle de gestion)
  function requestRemoveLine(key: string) {
    setJustifyAction({ kind: 'remove', key });
  }
  function setLineDiscount(key: string, amount: number) {
    setLines((cur) => cur.map((l) => l.key === key ? { ...l, discount_amount: Math.max(0, amount) } : l));
  }

  /** Tente d'ajouter un produit à partir d'un code-barres ou SKU scanné. */
  function addByCode(raw: string) {
    const code = raw.trim();
    if (!code) return;
    const match = matchProductByCode(products, code);
    if (match) {
      addProduct(match);
      setShowScanner(false);
    } else {
      // Code inconnu : laisse la modale ouverte mais affiche dans la barre de recherche
      setSearch(code);
    }
  }

  async function cancelTicket() {
    // Suppression directe (sans justification) du panier en cours.
    // - Si une vente brouillon existe côté serveur, on la supprime via /api/sales/[id]/cancel
    //   pour qu'elle n'apparaisse plus dans les paniers en attente.
    // - Reset complet du state local.
    if (saleId && !schoolMode) {
      await fetch(`/api/sales/${saleId}/cancel`, { method: 'POST' }).catch(() => undefined);
    }
    setLines([]);
    setSaleId(null);
    setCustomer(null);
    setLoyalty({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
    setCustomerBalances({ gift_card_balance: 0, account_balance: 0, credit_notes_balance: 0 });
    setIncludeAccountDue(false);
    setEditingLoyaltyAmount(false);
    setCartComment('');
    setView({ kind: 'categories' });
    setSearch('');
    void refreshHeldCount();
  }

  // Ouverture manuelle du tiroir-caisse (sans vente). Le tiroir physique est
  // piloté par l'imprimante ticket (drawer kick) ; on trace l'ouverture côté
  // serveur (audit / Z). Bouton volontairement discret (voir en-tête ticket).
  async function openDrawer() {
    if (drawerBusy) return;
    setDrawerBusy(true);
    try {
      await fetch('/api/cash-sessions/open-drawer', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ register_id: registerId || undefined, store_id: storeId || undefined, reason: 'no_sale' }),
      });
      setDrawerFlash(true);
      setTimeout(() => setDrawerFlash(false), 1400);
    } catch {
      /* silencieux : ne rien révéler à l'écran */
    } finally {
      setDrawerBusy(false);
    }
  }

  async function holdSale() {
    if (!saleId) return;
    // Libellé auto-généré : pas de modale, pas de prompt
    const autoLabel = customer?.display_name
      ? `${customer.display_name} · ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
      : `Panier ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
    const res = await fetch(`/api/sales/${saleId}/hold`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: autoLabel }),
    });
    if (res.ok) {
      // Incrémente immédiatement le compteur « En attente » sans attendre un
      // rechargement de la caisse.
      setHeldCount((n) => n + 1);
      setSaleId(null); setLines([]); setCustomer(null);
      setView({ kind: 'categories' }); setSearch('');
    }
  }

  /**
   * Recharge le client attaché à une vente (et son solde fidélité +
   * balances cartes cadeau / avoir / compte). Utilisé au mount-restore
   * et au recall d'une vente en attente, pour ne pas perdre les infos
   * client lors d'un changement de device.
   */
  async function restoreCustomerForSale(customerId: string | null) {
    if (!customerId) {
      setCustomer(null);
      setLoyalty({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
      setCustomerBalances({ gift_card_balance: 0, account_balance: 0, credit_notes_balance: 0 });
    setIncludeAccountDue(false);
    setEditingLoyaltyAmount(false);
      return;
    }
    try {
      const cr = await fetch(`/api/customers/${customerId}`);
      if (cr.ok) {
        const cj = await cr.json();
        const cu = cj.customer;
        if (cu) {
          setCustomer({
            id: cu.id,
            display_name: cu.company_name
              || [cu.first_name, cu.last_name].filter(Boolean).join(' ')
              || 'Client',
            type: cu.type ?? 'particulier',
            email: cu.email ?? null,
            phone: cu.phone ?? null,
            company_name: cu.company_name ?? null,
            default_discount_pct: Number(cu.default_discount_pct ?? 0),
          });
        }
      }
    } catch { /* ignore */ }
    // Périmètre fidélité : on transmet la boutique du poste pour obtenir le
    // solde du bon groupe (fidélité segmentée possible en Croissance+).
    // Fidélité + soldes chargés EN PARALLÈLE (indépendants).
    const storeQ = storeId ? `?store_id=${encodeURIComponent(storeId)}` : '';
    const [lj, bj] = await Promise.all([
      fetch(`/api/customers/${customerId}/loyalty${storeQ}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/customers/${customerId}/balances${storeQ}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (lj?.loyalty?.enabled) {
      setLoyalty({
        enabled: true,
        balance_euros: Number(lj.balance_euros) || 0,
        min_redeem: Number(lj.loyalty.min_redeem) || 0,
        used: 0,
      });
    }
    if (bj) {
      setCustomerBalances({
        gift_card_balance: Number(bj.gift_card_balance) || 0,
        account_balance: Number(bj.account_balance) || 0,
        credit_notes_balance: Number(bj.credit_notes_balance) || 0,
      });
    }
  }

  async function recallSale(id: string) {
    // Reprise sur la caisse COURANTE : réaffecte la vente à ce poste + sa
    // session (tiroir), même si le ticket a été démarré sur une autre caisse
    // de la boutique. Refusé si la vente vient d'une autre boutique.
    if (registerId) {
      const rs = await fetch(`/api/sales/${id}/resume`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ register_id: registerId }),
      });
      if (!rs.ok) {
        const j = await rs.json().catch(() => ({}));
        setError(j.error === 'CROSS_STORE_FORBIDDEN'
          ? 'Ce ticket appartient à une autre boutique.'
          : (j.error ?? 'Reprise impossible'));
        return;
      }
    }
    const res = await fetch(`/api/sales/${id}`);
    if (!res.ok) return;
    const j = await res.json();
    setSaleId(id);
    setLines((j.lines as Record<string, unknown>[]).map((l) => ({
      key: cryptoKey(),
      product_id: (l.product_id as string) ?? null,
      variant_id: (l.variant_id as string) ?? null,
      label: l.label as string,
      unit_price_ttc: Number(l.unit_price_ttc),
      quantity: Number(l.quantity),
      discount_amount: Number(l.discount_amount),
      tax_rate: Number(l.tax_rate),
      tax_rate_code: l.tax_rate_code as string,
      metadata: (l.metadata as Record<string, unknown>) ?? {},
      category_id: (l.category_id as string | null) ?? null,
    })));
    // Restaure le commentaire du ticket (sales.notes).
    setCartComment((j.sale?.notes as string) ?? '');
    // Restaure le client attaché (sinon perdu lors d'un recall cross-device).
    await restoreCustomerForSale(j.sale?.customer_id ?? null);
    setShowHeld(false);
  }

  /**
   * Encaissement direct sans modale de règlement : on alloue 100 % du
   * montant TTC à une seule méthode (espèces ou carte). Utilisé par les
   * boutons rapides "Espèces" / "Carte" sur le ticket. Pour tout autre
   * cas (paiement multiple, lien Stripe, remise fidélité…), l'utilisateur
   * clique sur "Autres" qui rouvre PaymentModal.
   */
  /**
   * Encaissement HORS-LIGNE : enregistre la vente complète en local
   * (IndexedDB), remet un ticket provisoire, et laisse la synchro rejouer
   * vers le serveur (qui scellera) à la reprise réseau. Idempotent.
   */
  async function finalizeOffline(
    payments: Array<{ method: 'cash'|'card'|'check'|'transfer'|'gift_card'|'credit_note'|'deferred'|'other'|'loyalty'; amount: number; given_amount?: number; reference?: string; label?: string }>,
    loyaltyUsed: number,
  ) {
    const clientRef = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
      ? crypto.randomUUID()
      : `off-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const occurredAt = new Date().toISOString();
    await enqueueSale({
      client_ref: clientRef,
      occurred_at: occurredAt,
      store_id: storeId,
      register_id: registerId,
      customer_id: customer?.id ?? null,
      lines: lines.map((l) => ({
        product_id: l.product_id, variant_id: l.variant_id, label: l.label,
        unit_price_ttc: l.unit_price_ttc, quantity: l.quantity,
        discount_amount: l.discount_amount, tax_rate: l.tax_rate,
        tax_rate_code: l.tax_rate_code, metadata: l.metadata,
        category_id: l.category_id ?? null,
      })),
      payments,
      loyalty_redemption_amount: loyaltyUsed > 0 ? loyaltyUsed : undefined,
      total_ttc: totals.ttc,
      created_at: Date.now(),
    });
    // Ticket provisoire (scellé à la reprise réseau).
    const provisional = `HORS-LIGNE-${occurredAt.slice(11, 19).replace(/:/g, '')}`;
    await onValidated(`offline-${clientRef}`, provisional, null);
  }

  /** True si on doit basculer en encaissement hors-ligne. */
  function shouldGoOffline(): boolean {
    return offlinePosEnabled() && typeof navigator !== 'undefined' && !navigator.onLine;
  }

  /**
   * Validation d'une vente à 0 € (entièrement remisée / offerte). Aucun
   * règlement n'est nécessaire : on scelle directement avec un tableau de
   * paiements vide.
   */
  async function validateZeroSale() {
    if (lines.length === 0 || totals.ttc !== 0) return;
    setError(null);
    if (shouldGoOffline()) { await finalizeOffline([], loyalty.used); return; }
    const id = await ensureSale();
    if (!id) return;
    await syncLines();
    if (schoolMode) {
      const fakeId = `school-receipt-${Date.now()}`;
      const fakeNumber = `ECOLE-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`;
      await onValidated(fakeId, fakeNumber, null);
      return;
    }
    try {
      const r = await fetch(`/api/sales/${id}/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payments: [],
          loyalty_redemption_amount: loyalty.used > 0 ? loyalty.used : undefined,
        }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        setError(j.error ?? j.message ?? 'Erreur d\'encaissement');
        return;
      }
      const j = await r.json();
      await onValidated(j.receipt_id, j.receipt_number, j.loyalty, j.gift_cards_issued);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /**
   * Encaissement direct par carte bancaire, sans ouvrir la page de
   * règlement : raccourci "CB" du panier pour le cas le plus courant (un
   * seul règlement, carte, montant plein). La fidélité pré-sélectionnée au
   * comptoir reste appliquée comme avec « Autres » (PaymentModal). Un solde
   * dû combiné (includeAccountDue) est réparti comme PaymentModal le ferait
   * (voir splitPaymentsForAccountSettlement) — même logique, dupliquée ici
   * volontairement pour éviter d'ouvrir une page le temps d'un appel réseau.
   * Pour tout autre cas (plusieurs modes, avoir, carte cadeau, lien de
   * paiement, montant partiel…), le bouton "Autres" reste nécessaire.
   */
  async function quickPayCard() {
    if (lines.length === 0 || payableWithDue <= 0 || cbBusy) return;
    setError(null);
    const cardAmount = round2(payableWithDue - loyaltyApplied);
    const payments: CheckoutPayment[] = [];
    if (loyaltyApplied > 0) payments.push({ method: 'loyalty', amount: loyaltyApplied, label: 'Fidélité' });
    if (cardAmount > 0) payments.push({ method: 'card', amount: cardAmount, label: 'Carte bancaire' });
    if (payments.length === 0) return;

    setCbBusy(true);
    try {
      if (shouldGoOffline()) {
        await finalizeOffline(payments as Array<{ method: 'cash'|'card'|'check'|'transfer'|'gift_card'|'credit_note'|'deferred'|'other'|'loyalty'; amount: number; given_amount?: number; reference?: string; label?: string }>, loyalty.used);
        return;
      }
      const id = await ensureSale();
      if (!id) return;
      await syncLines();
      if (schoolMode) {
        const fakeId = `school-receipt-${Date.now()}`;
        const fakeNumber = `ECOLE-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`;
        await onValidated(fakeId, fakeNumber, null);
        return;
      }

      if (includeAccountDue && customer && accountDueAmount > 0) {
        const { salePayments, settlementPayments } = splitPaymentsForAccountSettlement(payments, totals.ttc);
        const saleResult = await submitSaleValidation({ saleId: id, payments: salePayments, storeId, methods: paymentMethods });
        if (!saleResult.ok) { setError(saleResult.error); return; }
        if (settlementPayments.length > 0) {
          const settleRes = await fetch(`/api/customers/${customer.id}/settle-payment`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              payments: settlementPayments.map((p) => ({
                method: p.method, amount: p.amount, given_amount: p.given_amount, reference: p.reference, label: p.label,
              })),
              store_id: storeId,
            }),
          });
          if (!settleRes.ok) {
            const j = await settleRes.json().catch(() => ({}));
            setError(
              `Vente validée (ticket ${saleResult.receipt_number}), mais le règlement du solde dû `
              + `(${formatEUR(accountDueAmount)}) a échoué : ${j.message ?? j.error ?? 'erreur'}. `
              + `Réglez-le séparément depuis la fiche client.`,
            );
            await onValidated(saleResult.receipt_id, saleResult.receipt_number, saleResult.loyalty, saleResult.gift_cards_issued);
            return;
          }
        }
        await onValidated(saleResult.receipt_id, saleResult.receipt_number, saleResult.loyalty, saleResult.gift_cards_issued);
        return;
      }

      const result = await submitSaleValidation({ saleId: id, payments, storeId, methods: paymentMethods });
      if (!result.ok) { setError(result.error); return; }
      await onValidated(result.receipt_id, result.receipt_number, result.loyalty, result.gift_cards_issued);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCbBusy(false);
    }
  }

  async function onValidated(
    receiptId: string,
    receiptNumber: string,
    loyaltyInfo?: { earned: number; redeemed: number; new_balance: number } | null,
    giftCardsIssued?: Array<{ id: string; code: string; amount: number; printed?: boolean }>,
    change?: number,
  ) {
    setReceipt({
      id: receiptId, number: receiptNumber,
      saleId: saleId ?? '',
      customerId: customer?.id ?? null,
      loyalty: loyaltyInfo ?? null,
      change: change && change > 0 ? change : undefined,
    });
    // Carte(s) cadeau / bon(s) d'achat vendu(s) : quand une imprimante ticket est
    // configurée, le serveur les a déjà mis en file (gc.printed) — on n'ouvre
    // alors PAS le PDF. Sinon, PDF imprimable (code-barres) en repli, à remettre
    // au client. Déclenché par l'action d'encaissement (pas bloqué par les popups).
    if (giftCardsIssued?.length) {
      for (const gc of giftCardsIssued) {
        if (gc.printed) continue;
        try { window.open(`/api/gift-cards/${gc.id}/pdf`, '_blank'); } catch { /* ignore */ }
      }
    }
    setShowPayment(false);
    setSaleId(null); setLines([]); setCustomer(null);
    setLoyalty({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
    setCustomerBalances({ gift_card_balance: 0, account_balance: 0, credit_notes_balance: 0 });
    setIncludeAccountDue(false);
    setEditingLoyaltyAmount(false);
    setCartComment('');
    setMobileCartOpen(false);
    // Retour à la vue catégories
    setView({ kind: 'categories' });
    setSearch('');
    // NB : l'événement 'webpos:sale_validated' est dispatché APRÈS la
    // fermeture de la modale de ticket (cf. <ReceiptPreviewModal onClose>),
    // de sorte que l'auto-logout 'after_sale' n'interrompt pas la
    // visualisation / impression / envoi du ticket.
  }

  async function pickCustomer(c: PickedCustomer) {
    const id = await ensureSale();
    if (!id) return;
    // Mode école : la vente n'existe que dans ce navigateur, le serveur ne
    // connaît pas son identifiant — il n'y a rien à y rattacher. Le client est
    // attaché à l'écran, avec sa remise et ses soldes : de quoi dérouler une
    // vente de bout en bout, règlement « en compte » compris.
    if (!schoolMode) {
      const res = await fetch(`/api/sales/${id}/customer`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: c.id }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? 'Impossible d\'attacher le client');
        return;
      }
    }
    setCustomer(c);
    setShowPicker(false);

    // Remise systématique : applique sur toutes les lignes existantes
    // qui n'ont pas déjà une remise manuelle plus avantageuse.
    // Les lignes "no_discount" (cartes cadeaux) sont exclues.
    if (c.default_discount_pct && c.default_discount_pct > 0) {
      const pct = c.default_discount_pct;
      setLines((cur) => cur.map((l) => {
        const prod = l.product_id ? products.find((pp) => pp.id === l.product_id) : null;
        if (prod?.no_discount) return l;
        const autoDiscount = round2((l.unit_price_ttc * l.quantity * pct) / 100);
        return l.discount_amount >= autoDiscount
          ? l
          : { ...l, discount_amount: autoDiscount, metadata: { ...l.metadata, auto_discount_pct: pct } };
      }));
    }

    // Une fiche inventée pour la démonstration n'a ni fidélité ni solde à
    // aller chercher : elle n'existe que dans ce navigateur.
    if (isSchoolCustomerId(c.id)) {
      setLoyalty({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
      setCustomerBalances({ gift_card_balance: 0, account_balance: 0, credit_notes_balance: 0 });
    setIncludeAccountDue(false);
    setEditingLoyaltyAmount(false);
      return;
    }

    // Fidélité + soldes complémentaires : chargés EN PARALLÈLE (indépendants) et
    // sans bloquer — le client est déjà attaché, les pastilles s'affichent dès
    // que les données arrivent.
    void Promise.all([
      fetch(`/api/customers/${c.id}/loyalty`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/customers/${c.id}/balances`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([lj, bj]) => {
      if (lj?.loyalty?.enabled) {
        setLoyalty({
          enabled: true,
          balance_euros: Number(lj.balance_euros) || 0,
          min_redeem: Number(lj.loyalty.min_redeem) || 0,
          used: 0,
        });
      } else {
        setLoyalty({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
      }
      if (bj) {
        setCustomerBalances({
          gift_card_balance: Number(bj.gift_card_balance) || 0,
          account_balance: Number(bj.account_balance) || 0,
          credit_notes_balance: Number(bj.credit_notes_balance) || 0,
        });
      }
    });
  }

  async function detachCustomer() {
    // Pas de vente côté serveur (panier neuf, ou mode école) : le détachement
    // se joue entièrement à l'écran.
    if (!saleId || schoolMode) { setCustomer(null); setLoyalty({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
    setCustomerBalances({ gift_card_balance: 0, account_balance: 0, credit_notes_balance: 0 });
    setIncludeAccountDue(false);
    setEditingLoyaltyAmount(false);
    setLines((cur) => cur.filter((l) => l.metadata?.loyalty_redemption !== true)); return; }
    const res = await fetch(`/api/sales/${saleId}/customer`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customer_id: null }),
    });
    if (res.ok) {
      setCustomer(null);
      setLoyalty({ enabled: false, balance_euros: 0, min_redeem: 0, used: 0 });
    setCustomerBalances({ gift_card_balance: 0, account_balance: 0, credit_notes_balance: 0 });
    setIncludeAccountDue(false);
    setEditingLoyaltyAmount(false);
      // Retire la ligne fidélité éventuellement déjà appliquée
      setLines((cur) => cur.filter((l) => l.metadata?.loyalty_redemption !== true));
    }
  }

  /**
   * Resout un serial de carte fidelite scanne (Apple Wallet ou autre)
   * vers un client, puis l'attache au panier. Utilise depuis le
   * scanner global — permet de scanner la carte de n'importe ou sur
   * la caisse, meme sans avoir ouvert le picker client.
   *
   * IMPORTANT : PAS de useCallback ici. On veut la fonction refresh a
   * chaque render pour capturer les valeurs a jour de sessionId,
   * pickCustomer, ensureSale — sinon on tombe sur un "Aucune session
   * caisse ouverte" alors qu'elle est bien ouverte (stale closure).
   */
  async function attachCustomerBySerial(serial: string) {
    setError(null);
    try {
      const lookup = await fetch(`/api/wallet/lookup?serial=${encodeURIComponent(serial)}`);
      if (!lookup.ok) {
        // Ne pas échouer en silence : afficher un message clair au lieu de
        // « rien ne se passe » (ex. 403 perm, erreur réseau).
        setError(`Lecture carte fidélité impossible (${lookup.status}).`);
        return;
      }
      const j = await lookup.json() as { customer_id: string | null };
      if (!j.customer_id) {
        setError(`Carte fidélité inconnue (${serial})`);
        return;
      }
      const cr = await fetch(`/api/customers/${j.customer_id}`);
      if (!cr.ok) { setError('Client de la carte introuvable.'); return; }
      const cj = await cr.json();
      const cu = cj.customer;
      if (!cu) { setError('Client de la carte introuvable.'); return; }
      await pickCustomer({
        id: cu.id,
        display_name: cu.company_name
          || [cu.first_name, cu.last_name].filter(Boolean).join(' ')
          || 'Client',
        type: cu.type ?? 'particulier',
        email: cu.email ?? null,
        phone: cu.phone ?? null,
        company_name: cu.company_name ?? null,
        default_discount_pct: Number(cu.default_discount_pct ?? 0),
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const attachSerialRef = useRef(attachCustomerBySerial);
  attachSerialRef.current = attachCustomerBySerial;

  // Raccourcis clavier
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === '/' && document.activeElement !== searchRef.current) {
        e.preventDefault();
        setSearchOpen(true);
        // Le champ est monté au prochain render : on le focuse juste après.
        setTimeout(() => searchRef.current?.focus(), 0);
      } else if (e.key === 'F2') { e.preventDefault(); setShowFreePrice({}); }
      else if (e.key === 'F4') { e.preventDefault(); setShowHeld(true); }
      else if (e.key === 'F9' && lines.length > 0) {
        e.preventDefault();
        // Comme le bouton « Payer » : on synchronise les lignes avec le
        // serveur avant d'ouvrir le paiement, sinon un F9 dans la fenêtre de
        // debounce (250 ms) validerait un total périmé (PAYMENTS_MISMATCH).
        if (shouldGoOffline()) { setShowPayment(true); }
        else { void (async () => { const id = await ensureSale(); if (id) { await syncLines(); setShowPayment(true); } })(); }
      }
      else if (e.key === 'Escape' && view.kind === 'products' && !searchQ) {
        e.preventDefault(); setView({ kind: 'categories' });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lines.length, view, searchQ]);

  // Refs pour que le listener global n'ait pas besoin d'être re-attaché
  // à chaque mise à jour de products / état modal.
  const productsRef = useRef<PosProduct[]>([]);
  useEffect(() => { productsRef.current = products; }, [products]);
  const modalOpenRef = useRef(false);
  useEffect(() => {
    // La modale de ticket (receipt) reste VOLONTAIREMENT exclue : le panier
    // est déjà réinitialisé pour la vente suivante dès la validation (cf.
    // onValidated), et un comptoir qui oublie cette modale ouverte ne doit
    // pas empêcher de scanner les articles du client suivant en attendant
    // qu'elle se ferme (automatiquement ou manuellement).
    modalOpenRef.current =
      showPayment || showOpenSession || showHeld || showFreePrice !== null ||
      showPicker || discountLineKey !== null || justifyAction !== null ||
      cartActions !== null || showOrderModal || showScanner;
  });

  // Scanner USB / douchette global : capture les caractères tapés
  // n'importe où sur la page caisse (hors champs texte ET hors modale
  // ouverte) et déclenche l'ajout au panier quand on reçoit Entrée.
  // Utilise document + capture phase + preventDefault pour intercepter
  // les frappes AVANT qu'elles n'atteignent les boutons (sinon un bouton
  // qui a le focus avalerait l'Entrée du scan et déclencherait un clic).
  useEffect(() => {
    const buf: { key: string; t: number }[] = [];
    const MIN_LEN = 3;
    const PURGE_MS = 500;

    function flush() { buf.length = 0; }

    function tryAddByCode(code: string) {
      const products = productsRef.current;
      const c = code.trim();
      if (!c) return;
      // Detection carte fidelite (Apple Wallet, Google Wallet, etc.) :
      // le serial commence par "FID". Normalise en strippant tout ce
      // qui n'est pas alphanum (evite les soucis de mapping clavier
      // qui remplacent '-' par '§' sur iPad AZERTY).
      const normalized = c.replace(/[^A-Z0-9]/gi, '').toUpperCase();
      if (normalized.startsWith('FID') && normalized.length >= 6) {
        void attachSerialRef.current(normalized);
        return;
      }
      const match = matchProductByCode(products, c);
      if (match) addProduct(match);
      else setSearch(c);
    }

    function onKey(e: KeyboardEvent) {
      // Ne pas interférer si une modale est ouverte (chaque modale gère
      // son propre clavier — Escape, Entrée pour valider, etc.).
      if (modalOpenRef.current) return;

      // Le champ recherche a son propre handler ; on laisse les autres
      // inputs (numpad PIN, etc.) recevoir leurs frappes normalement.
      const tgt = e.target as HTMLElement | null;
      const inField = tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'SELECT' || tgt.isContentEditable);
      if (inField) return;

      const now = Date.now();
      if (buf.length && now - buf[buf.length - 1]!.t > PURGE_MS) flush();

      // Fin de séquence : Entrée OU Tab (certains scanners).
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buf.length >= MIN_LEN) {
          const code = buf.map((k) => k.key).join('');
          flush();
          // Bloque le comportement par défaut du focused button qui
          // déclencherait un clic non voulu.
          e.preventDefault();
          e.stopPropagation();
          tryAddByCode(code);
        } else {
          flush();
        }
        return;
      }

      // Caractères acceptés : n'importe quel caractère simple imprimable
      // (pas seulement alphanumériques + - . _ /) — un champ de saisie réel
      // (la barre de recherche, qui capte un scan correctement même quand
      // CE listener échoue) accepte nativement TOUT ce que le clavier/la
      // douchette envoie ; restreindre ici à une liste blanche risquait de
      // faire silencieusement disparaître un caractère réellement présent
      // dans le code-barres/SKU scanné (accent, ponctuation hors liste,
      // variante selon le modèle de douchette ou sa disposition clavier
      // configurée) — le code reconstruit était alors incomplet et ne
      // correspondait plus jamais à l'article, même si la recherche
      // manuelle, elle, le retrouvait. `e.key.length === 1` exclut déjà les
      // touches spéciales (Shift, Control, flèches, touches F…), qui ont
      // toutes un e.key de plusieurs caractères.
      if (e.key.length === 1) {
        buf.push({ key: e.key, t: now });
        // Empêche le bouton focused d'avaler la touche ou de scroller.
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // Toute autre touche multi-caractère (Shift, Ctrl, Escape, F-keys…)
      // n'invalide pas le buffer (Shift est précédé par les digits).
    }

    // capture: true → on est appelé AVANT les listeners sur les boutons.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 1) On attend la resolution du deviceId cote client.
  if (!deviceId) {
    return <div className="p-8 text-ink-soft">Chargement caisse…</div>;
  }

  // 2) Le poste n'est lie a aucune caisse : ecran de choix.
  if (pickerNeeded) {
    return (
      <RegisterPicker
        stores={stores}
        registers={registers}
        deviceId={deviceId}
        canRoam={!!canRoam}
        onBound={(sId, rId) => {
          setStoreId(sId);
          setRegisterId(rId);
          setPickerNeeded(false);
        }}
        onRoam={chooseRoaming}
      />
    );
  }

  if (sessionLoading) {
    return <div className="p-8 text-ink-soft">Chargement caisse…</div>;
  }

  if (!sessionId) {
    const currentStore = stores.find((s) => s.id === storeId) ?? stores[0];
    const currentRegister = registers.find((r) => r.id === registerId);
    return (
      <>
        {onboarding?.first_time ? (
          <WelcomeOnboarding
            status={onboarding}
            storeName={currentStore?.name}
            onOpenCaisse={() => setShowOpenSession(true)}
            onChangeStore={canRoam ? changeStore : undefined}
          />
        ) : (
          <div className="h-full grid place-items-center px-4">
            <div className="card p-8 max-w-md w-full text-center">
              <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl accent-bar text-white text-2xl">
                {sealedToday ? '🔒' : '◆'}
              </div>
              <h1 className="text-2xl font-semibold tracking-tight">
                {sealedToday ? 'Caisse fermée pour aujourd’hui' : 'Caisse fermée'}
              </h1>
              <p className="mt-2 text-sm text-ink-soft">
                {currentStore?.name ? `${currentStore.name}` : ''}
                {currentRegister?.name ? ` · ${currentRegister.name}` : ''}
                <br />
                {sealedToday
                  ? (canReopen
                      ? 'La journée a été fermée. Vous pouvez la rouvrir en tant que responsable.'
                      : 'La journée a été fermée. Sa réouverture nécessite un responsable.')
                  : 'Ouvrez la caisse pour commencer la journée.'}
              </p>
              {(!sealedToday || canReopen) && (
                <button
                  className="btn-primary mt-6 w-full h-12 text-base"
                  onClick={() => setShowOpenSession(true)}
                >
                  {sealedToday ? 'Rouvrir la caisse' : 'Ouvrir la caisse'}
                </button>
              )}
              {sealedToday && !canReopen && (
                <a href="/ma-journee" className="btn-soft mt-4 w-full h-12 text-base flex items-center justify-center">
                  Voir Ma journée
                </a>
              )}
              {canRoam && (
                <button
                  className="mt-4 w-full text-sm text-ink-soft hover:text-ink underline underline-offset-2"
                  onClick={changeStore}
                >
                  Changer de boutique
                </button>
              )}
            </div>
          </div>
        )}
        {showOpenSession && !(sealedToday && !canReopen) && (
          <OpenSessionModal
            storeId={storeId}
            registerId={registerId}
            onClose={() => setShowOpenSession(false)}
            onOpened={() => { setShowOpenSession(false); void refreshSession(); }}
          />
        )}
      </>
    );
  }

  const showingProducts = searchQ.length > 0 || view.kind === 'products';
  // Poste itinérant (pos.roaming_device) uniquement : aucune caisse fixe ne
  // porte ce repère (son écran ne change jamais de boutique), mais un compte
  // itinérant navigue d'une boutique à l'autre sans liaison permanente — un
  // rappel visuel de "où" on est évite d'encaisser par erreur dans la
  // mauvaise boutique après un changement.
  const roamingStoreName = isRoamingSession ? (stores.find((s) => s.id === storeId)?.name ?? null) : null;

  return (
    <div
      className={`md:grid h-full flex flex-col overflow-hidden min-h-0 ${isMacApp ? 'hellopos-mac' : ''}`}
      style={{ gridTemplateColumns: `1fr 6px ${ticketWidth}px` }}
    >
      {/* Gauche : catalogue. Sur mobile, écouter les swipes (gauche → ouvre panier).
          min-h-0 + min-w-0 + flex-col contraignent la grille / colonne
          pour que la zone .overflow-auto interne fonctionne et reste
          la SEULE à scroller (le bouton Encaisser du panier à droite
          reste toujours visible). */}
      <div
        className="relative flex flex-col bg-white min-w-0 min-h-0 flex-1 md:flex-none overflow-hidden"
        onTouchStart={onTouchStart}
        onTouchEnd={(e) => onTouchEnd(e, 'open')}
      >
        <OfflineBanner />
        <div className="pos-topbar relative flex items-center gap-2 px-3 md:px-5 py-2.5 shrink-0 border-b border-border bg-white">
          {/* Hauteur des contrôles (h-[57px], +30% des h-11 d'origine) et
              padding vertical (py-2.5) alignés EXACTEMENT sur la ligne
              d'actions du ticket (même hauteur reprise plus bas), pour que
              les deux bordures basses (catalogue / ticket) se rejoignent au
              même pixel de part et d'autre de la séparation verticale. */}
          {/* Barre de recherche VISIBLE : champ dès qu'ouverte, sinon une barre
              cliquable claire (pas une simple loupe). */}
          {searchOpen ? (
            <div className="flex-1 md:flex-none md:w-[416px] md:ml-auto relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft" aria-hidden>
                <Icon name="search" size={23} />
              </span>
              <input
                ref={searchRef}
                autoFocus
                className="input h-[57px] w-full pl-[52px] pr-[52px] text-lg"
                placeholder="Rechercher / scanner…"
                aria-label="Rechercher un article"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onBlur={() => { if (!search.trim()) setSearchOpen(false); }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { setSearch(''); setSearchOpen(false); return; }
                  if (e.key === 'Enter' && search.trim()) {
                    const raw = search.trim();
                    const normalized = raw.replace(/[^A-Z0-9]/gi, '').toUpperCase();
                    if (normalized.startsWith('FID') && normalized.length >= 6) {
                      void attachCustomerBySerial(normalized);
                      setSearch('');
                      return;
                    }
                    const match = matchProductByCode(products, raw);
                    if (match) { addProduct(match); setSearch(''); }
                  }
                }}
              />
              {search && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { setSearch(''); searchRef.current?.focus(); }}
                  aria-label="Effacer la recherche"
                  className="absolute right-2 top-1/2 -translate-y-1/2 grid place-items-center h-9 w-9 rounded-full text-ink-soft hover:bg-gray-100 hover:text-ink"
                >
                  <span aria-hidden className="text-[23px] leading-none">×</span>
                </button>
              )}
            </div>
          ) : (
            <button
              onClick={() => setSearchOpen(true)}
              title="Rechercher / scanner ( / )"
              aria-label="Rechercher un article"
              className="flex-1 md:flex-none md:w-[416px] md:ml-auto h-[57px] rounded-xl border border-border bg-white hover:bg-gray-50 flex items-center gap-2 px-[18px] text-ink-soft text-lg text-left transition-colors"
            >
              <Icon name="search" size={26} />
              <span>Rechercher / scanner…</span>
            </button>
          )}
          {/* Scanner caméra : uniquement sur mobile/tablette. */}
          <button
            className="btn-ghost h-[57px] px-[18px] hidden [@media(pointer:coarse)]:inline-flex"
            onClick={() => setShowScanner(true)}
            title="Scanner code-barres / QR"
            aria-label="Scanner"
          >
            <Icon name="camera" size={31} />
          </button>
          <button className="btn-soft h-[57px] px-[26px] text-lg inline-flex items-center gap-1.5 whitespace-nowrap" onClick={() => setShowHeld(true)} title="F4" aria-label="Paniers en attente">
            <span className="hidden md:inline">Tickets en attente</span>
            <span className="md:hidden"><Icon name="pause" size={29} /></span>
            {heldCount > 0 && (
              <span className="inline-flex items-center justify-center h-[26px] min-w-[26px] px-2 rounded-full text-sm font-semibold accent-bar text-white">
                {heldCount}
              </span>
            )}
          </button>
        </div>

        <div ref={catalogScrollRef} className="pos-catalog relative flex-1 overflow-auto p-3 md:p-5 pb-24 md:pb-5">
          {showingProducts ? (
            <>
              {/* Résultats de recherche : garde le libellé (pas de bouton
                  retour ici, la recherche n'a pas de "grille catégories" à
                  laquelle revenir). Vue catégorie : ni bouton ni libellé
                  au-dessus — le retour est la première tuile de la grille,
                  les produits prennent exactement la place des tuiles
                  catégories. */}
              {searchQ && (
                <div className="text-sm font-semibold text-ink mb-3">
                  Résultats pour « {searchQ} »
                </div>
              )}

              <div className={`grid ${metrics.grid} ${metrics.gap}`}>
                {!searchQ && (
                  <button
                    onClick={() => setView({ kind: 'categories' })}
                    className={`card ${metrics.padding} hover:shadow-md hover:border-gray-300 transition-all active:scale-[0.98] aspect-[5/3] grid place-items-center text-center`}
                    style={{ backgroundColor: 'var(--primary-soft)' }}
                    aria-label="Retour aux catégories"
                  >
                    <div className="flex flex-col items-center justify-center gap-1.5">
                      <Icon name="chevron-left" size={20} />
                      <span className={`${metrics.titleFontSize} font-semibold text-ink`}>Retour</span>
                    </div>
                  </button>
                )}
                {visibleProducts.length === 0 ? (
                  <div className="col-span-full text-center text-ink-soft mt-8">
                    {searchQ ? 'Aucun produit trouvé pour cette recherche.' : 'Aucun produit dans cette catégorie.'}
                  </div>
                ) : visibleProducts.map((p) => (
                  <ProductTile
                    key={p.id}
                    product={p}
                    onPick={onPickProductStable}
                    padding={metrics.padding}
                    titleFontSize={metrics.titleFontSize}
                    showImage={posUi.show_product_image}
                    showPrice={posUi.show_price}
                    showTaxBadge={posUi.show_tax_badge}
                    showStock={effectiveShowStock}
                  />
                ))}
              </div>
            </>
          ) : (
            // Vue par défaut : top articles + catégories dans la même grille
            <CategoryGrid
              categories={categoriesWithCounts.cats}
              uncategorizedCount={categoriesWithCounts.uncategorized}
              topProducts={topProducts}
              onPick={(id) => setView({ kind: 'products', categoryId: id })}
              onPickProduct={onPickProductStable}
              metrics={metrics}
              showImage={posUi.show_product_image}
              showPrice={posUi.show_price}
              showStock={effectiveShowStock}
            />
          )}
        </div>

        {/* Repère boutique, poste itinérant uniquement : voir roamingStoreName. */}
        {roamingStoreName && (
          <div
            className="absolute bottom-3 left-3 z-20 inline-flex items-center gap-1.5 rounded-full bg-white shadow-md border border-border px-3 py-1.5 text-xs font-medium text-ink-soft pointer-events-none"
            role="status"
          >
            <Icon name="transfer" size={12} />
            <span>{roamingStoreName}</span>
          </div>
        )}
      </div>

      {/* Badge sync flottant : apparaît brièvement en haut à droite quand
          on persiste un changement vers le serveur (debounce ~250 ms).
          Non persistant, opacity-0 quand idle. */}
      <div
        className={`fixed top-3 right-3 z-30 inline-flex items-center gap-1.5 rounded-full bg-white shadow-md border border-border px-3 py-1.5 text-xs text-ink-soft transition-opacity duration-300 pointer-events-none ${
          savingLines ? 'opacity-100' : 'opacity-0'
        }`}
        aria-hidden={!savingLines}
        role="status"
      >
        <Icon name="sync" size={12} className="animate-spin-slow" />
        <span>Sync…</span>
      </div>

      {/* Splitter pour redimensionner le ticket (desktop uniquement) */}
      <div
        onMouseDown={() => { dragging.current = true; document.body.style.cursor = 'col-resize'; }}
        onDoubleClick={() => { const reset = isMacApp ? MAC_TICKET_WIDTH : DEFAULT_TICKET_WIDTH; setTicketWidth(reset); localStorage.setItem('webpos_ticket_width', String(reset)); }}
        className="hidden md:flex cursor-col-resize hover:bg-accent-soft transition-colors items-center justify-center group"
        title="Glisser pour redimensionner · Double-clic pour reset"
      >
        <div className="w-0.5 h-12 bg-border group-hover:bg-accent-deep rounded-full" />
      </div>

      {/* Barre panier flottante en bas (mobile) — alternative au swipe :
          un clic ouvre la feuille panier glissée depuis la droite. */}
      <div className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-border bg-white shadow-[0_-6px_18px_rgba(0,0,0,0.06)]"
           style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
        <button
          onClick={() => setMobileCartOpen(true)}
          className="w-full flex items-center justify-between gap-3 px-4 py-3"
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            <Icon name="cart" size={18} />
            Panier
            <span className="inline-flex items-center justify-center h-6 min-w-[1.5rem] px-2 rounded-full text-xs font-semibold accent-bar text-white">
              {lines.length}
            </span>
          </span>
          <span className="text-lg font-semibold">{formatEUR(loyaltyApplied > 0 ? resteAPayer : totals.ttc)}</span>
          <span className="rounded-xl accent-bar text-white px-4 py-2 text-sm font-semibold inline-flex items-center gap-1">
            Voir
            <Icon name="chevron-right" size={14} />
          </span>
        </button>
      </div>

      {/* Droite : panier. En desktop, colonne fixe à droite. En mobile,
          feuille glissée DEPUIS LA DROITE pleine hauteur — cohérent
          avec le geste de swipe horizontal (← ouvre, → ferme).
          pt-safe / pb-safe pour respecter les zones safe-area iOS. */}
      <aside
        onTouchStart={onTouchStart}
        onTouchEnd={(e) => onTouchEnd(e, 'close')}
        className={`
          size-original pos-ticket
          flex flex-col bg-white min-w-0 min-h-0 overflow-hidden
          md:border-l md:border-border md:static md:translate-x-0 md:visible md:opacity-100 md:p-0
          fixed inset-0 z-40 transition-transform duration-300 pt-safe pb-safe
          ${mobileCartOpen ? 'translate-x-0' : 'translate-x-full md:translate-x-0'}
        `}
      >
        {/* En-tête ticket réduit à UNE seule ligne : Retour (mobile) ·
            En attente (icône pause) · Remise · Commentaire · Tiroir (icônes
            compactes) · Annuler (poussé à droite, seul à garder un libellé
            — action destructive). */}
        <div className="px-3 py-2.5 shrink-0 border-b border-border">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMobileCartOpen(false)}
              className="md:hidden -ml-1 h-[57px] w-[52px] shrink-0 grid place-items-center text-ink-soft hover:text-ink text-[31px]"
              aria-label="Retour aux articles (glissez à droite)"
            >
              ←
            </button>
            {/* En attente — bouton compact icône (même famille que le tiroir). */}
            <button
              disabled={lines.length === 0 || !saleId}
              onClick={() => void holdSale()}
              aria-label="Mettre ce ticket en attente"
              title="Mettre ce ticket en attente"
              className="btn-soft h-[57px] w-[57px] shrink-0 grid place-items-center disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Icon name="pause" size={26} />
            </button>
            {/* Remise — compact icône. */}
            <button
              disabled={lines.length === 0}
              onClick={() => setCartActions('discount')}
              aria-label="Remise globale sur le ticket"
              title="Remise globale sur le ticket"
              className="btn-soft h-[57px] w-[57px] shrink-0 grid place-items-center disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Icon name="discount" size={26} />
            </button>
            {/* Commentaire — compact icône. */}
            <button
              disabled={lines.length === 0 && !saleId}
              onClick={() => setCartActions('comment')}
              aria-label="Ajouter un commentaire au ticket"
              title="Ajouter un commentaire au ticket"
              className="btn-soft h-[57px] w-[57px] shrink-0 grid place-items-center disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Icon name="comment" size={26} />
            </button>
            {/* Ouverture tiroir — VOLONTAIREMENT DISCRÈTE : icône neutre, aucun
                libellé texte ni infobulle explicite, pour ne pas signaler la
                fonction à une personne non autorisée passant derrière la caisse.
                L'éclair de confirmation (drawerFlash) est lui aussi neutre. */}
            <button
              onClick={() => void openDrawer()}
              disabled={drawerBusy}
              aria-label="Ouvrir le tiroir-caisse"
              className="btn-soft h-[57px] w-[57px] shrink-0 inline-flex items-center justify-center text-ink-soft disabled:opacity-60"
            >
              {drawerFlash ? (
                <svg width="31" height="31" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              ) : (
                // Contour épais + remplissage translucide : à taille de
                // grille égale, un simple contour fin pèse toujours moins
                // visuellement qu'une forme pleine — ce qui restait "petit"
                // malgré les ajustements précédents, à côté d'icônes au
                // tracé plus épais. Le remplissage suit currentColor (pas de
                // couleur de fond à deviner selon l'état du bouton).
                <svg width="31" height="31" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <rect x="1.5" y="3.5" width="21" height="17" rx="2" fill="currentColor" fillOpacity="0.15" />
                  <line x1="7" y1="12" x2="17" y2="12" />
                </svg>
              )}
            </button>
            {/* Action destructive : abandonne la vente en cours. Seule à garder
                un libellé, poussée à droite. */}
            <button
              disabled={lines.length === 0 && !saleId}
              onClick={async () => { setMobileCartOpen(true); if (await confirmThemed({ title: 'Annuler ce ticket', message: 'La vente en cours sera définitivement abandonnée.', confirmLabel: 'Annuler le ticket', cancelLabel: 'Retour', danger: true })) void cancelTicket(); }}
              className="ml-auto h-[57px] px-[21px] shrink-0 rounded-xl text-lg font-medium whitespace-nowrap border border-danger/40 text-danger hover:bg-danger/10 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
              title="Annuler ce ticket"
            >
              <span aria-hidden className="text-[21px] leading-none">✕</span>
              Annuler
            </button>
          </div>
        </div>

        {/* Commentaire du ticket (visible en caisse, imprimé, et sur la facture) */}
        {cartComment && (
          <button
            onClick={() => setCartActions('comment')}
            className="w-full text-left px-3 py-2 border-b border-border bg-warning/5 flex items-start gap-2"
            title="Modifier le commentaire"
          >
            <span className="text-ink-soft mt-0.5 shrink-0"><Icon name="comment" size={14} /></span>
            <span className="text-sm text-ink whitespace-pre-wrap break-words">{cartComment}</span>
          </button>
        )}

        {/* Zone client */}
        <div className="px-3 py-2 border-b border-border space-y-2">
          {customer ? (
            <>
              <div className="flex items-center justify-between gap-2 rounded-xl bg-accent-soft px-3 py-2">
                <a
                  href={`/customers?id=${customer.id}`}
                  className="min-w-0 text-left hover:opacity-80 transition-opacity"
                  title="Ouvrir la fiche client (le panier est conservé)"
                >
                  <div className="text-sm font-medium truncate underline decoration-dotted underline-offset-2">
                    {customer.display_name}
                  </div>
                </a>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => setShowPicker(true)}
                    className="text-sm text-accent-deep hover:bg-accent-soft rounded-lg px-3 h-10 font-medium"
                  >
                    Changer
                  </button>
                  <button
                    onClick={() => void detachCustomer()}
                    className="text-ink-soft hover:text-danger hover:bg-danger/10 rounded-lg h-10 w-10 grid place-items-center text-lg"
                    aria-label="Retirer le client"
                  >✕</button>
                </div>
              </div>
              {/* Pastilles soldes : cartes cadeau, avoirs, en compte. */}
              {customerBalances.gift_card_balance > 0 && (
                <div className="flex items-center justify-between rounded-xl bg-accent-soft px-3 py-2 text-sm">
                  <span className="text-accent-deep font-medium">Carte cadeau dispo</span>
                  <span className="font-semibold">{formatEUR(customerBalances.gift_card_balance)}</span>
                </div>
              )}
              {customerBalances.credit_notes_balance > 0 && (
                <div className="flex items-center justify-between rounded-xl bg-accent-soft px-3 py-2 text-sm">
                  <span className="text-accent-deep font-medium">↩ Avoir dispo</span>
                  <span className="font-semibold">{formatEUR(customerBalances.credit_notes_balance)}</span>
                </div>
              )}
              {customerBalances.account_balance < 0 && (
                // Panier en cours (et poste réellement en ligne) : un clic
                // ajoute/retire le solde dû au règlement, combiné à la vente
                // en un seul encaissement (accountSettlement sur
                // PaymentModal) — pas de ligne séparée. Panier vide : un clic
                // ouvre directement le règlement du solde seul (comme avant).
                <button
                  onClick={() => {
                    if (lines.length > 0 && !shouldGoOffline()) setIncludeAccountDue((v) => !v);
                    else setShowSettle(true);
                  }}
                  className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                    includeAccountDue && lines.length > 0
                      ? 'bg-danger text-white'
                      : 'bg-danger/10 text-danger hover:bg-danger/20'
                  }`}
                >
                  <span>{includeAccountDue && lines.length > 0 ? '✓ Solde dû ajouté' : '💳 En compte (dû)'}</span>
                  <span className="font-semibold">{formatEUR(customerBalances.account_balance)}</span>
                </button>
              )}
              {customerBalances.account_balance > 0 && (
                <div className="flex items-center justify-between rounded-xl bg-success/10 px-3 py-2 text-sm">
                  <span className="text-success font-medium">💳 Crédit en compte</span>
                  <span className="font-semibold">+{formatEUR(customerBalances.account_balance)}</span>
                </div>
              )}
              {loyalty.enabled && loyalty.balance_euros >= loyalty.min_redeem && loyalty.used === 0 && (
                editingLoyaltyAmount ? (
                  <div className="rounded-xl bg-success/10 px-3 py-2 space-y-1.5">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-success font-medium">✦ Fidélité disponible</span>
                      <span className="text-ink-soft">{formatEUR(loyalty.balance_euros)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        autoFocus
                        type="number" step="0.01" min={0} max={loyalty.balance_euros}
                        value={loyaltyAmountStr}
                        onChange={(e) => setLoyaltyAmountStr(e.target.value)}
                        className="input h-9 flex-1 text-sm tabular-nums"
                        placeholder="Montant à utiliser"
                      />
                      <button
                        onClick={() => { useLoyalty(Number(loyaltyAmountStr.replace(',', '.')) || 0); setEditingLoyaltyAmount(false); }}
                        disabled={!(Number(loyaltyAmountStr.replace(',', '.')) > 0)}
                        className="btn-soft h-9 px-3 text-sm text-success shrink-0 disabled:opacity-40"
                      >
                        Utiliser
                      </button>
                      <button
                        onClick={() => setEditingLoyaltyAmount(false)}
                        aria-label="Annuler"
                        className="h-9 w-9 shrink-0 grid place-items-center rounded-lg text-ink-soft hover:bg-gray-100"
                      >✕</button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => useLoyalty(loyalty.balance_euros)}
                      className="flex-1 min-w-0 rounded-xl bg-success/10 text-success px-3 py-2 text-sm font-medium hover:bg-success/20 text-left truncate"
                    >
                      ✦ Utiliser {formatEUR(loyalty.balance_euros)} de fidélité
                    </button>
                    <button
                      onClick={() => setEditingLoyaltyAmount(true)}
                      title="Utiliser un autre montant"
                      aria-label="Modifier le montant de fidélité à utiliser"
                      className="shrink-0 h-9 w-9 grid place-items-center rounded-xl bg-success/10 text-success hover:bg-success/20"
                    >
                      ✎
                    </button>
                  </div>
                )
              )}
              {loyalty.used > 0 && (
                <div className="flex items-center justify-between rounded-xl bg-success/10 px-3 py-2 text-sm">
                  <span className="text-success font-medium">Fidélité au règlement : {formatEUR(loyalty.used)}</span>
                  <button onClick={() => removeLoyalty()} className="text-ink-soft hover:text-danger text-xs">retirer</button>
                </div>
              )}
              {loyalty.enabled && loyalty.balance_euros < loyalty.min_redeem && loyalty.balance_euros > 0 && (
                <div className="text-xs text-ink-soft text-center">
                  Solde fidélité : {formatEUR(loyalty.balance_euros)} (seuil {formatEUR(loyalty.min_redeem)})
                </div>
              )}
            </>
          ) : (
            <button
              onClick={() => setShowPicker(true)}
              className="w-full rounded-xl border border-dashed border-border px-3 py-3 text-base text-ink-soft hover:border-gray-300 hover:text-ink"
            >
              + Associer un client
            </button>
          )}
        </div>

        <div className="flex-1 overflow-auto px-2 py-2 space-y-1">
          {lines.length === 0 ? (
            <div className="mt-12 text-center text-ink-soft text-sm px-3">
              Sélectionnez un produit pour commencer.
            </div>
          ) : lines.map((l) => {
            const sub = Math.max(0, round2(l.unit_price_ttc * l.quantity - l.discount_amount));
            return (
              <div
                key={l.key}
                // Glisser la ligne vers la gauche la retire aussi (mobile/tablette) —
                // même geste et mêmes seuils que le swipe catalogue/panier.
                onTouchStart={onLineTouchStart}
                onTouchEnd={(e) => onLineTouchEnd(e, l.key)}
                className="flex items-stretch rounded-lg border border-accent-soft-line overflow-hidden"
              >
                <button
                  onClick={() => setDiscountLineKey(l.key)}
                  // Fond teinté de la couleur d'accent du poste : les articles
                  // encaissés se détachent du panneau blanc, et les commandes
                  // (− / +) restent en blanc franc par-dessus, donc lisibles.
                  // La teinte vient de `--primary-soft`, donc elle suit le
                  // thème choisi dans les paramètres, mode sombre inclus.
                  //
                  // `text-ink` explicite plutôt qu'hérité. L'héritage suffirait
                  // désormais — <body> suit l'encre du mode sombre depuis la
                  // correction globale — mais l'affirmer ici coûte une classe et
                  // rend la tuile indépendante de cette mécanique.
                  className="min-w-0 flex-1 text-left px-2 py-1 text-ink bg-accent-soft hover:brightness-[0.98] transition-[filter]"
                  title="Cliquer pour ajouter / modifier une remise"
                >
                  <div className="flex justify-between items-center gap-2">
                    <div className="text-sm font-medium flex-1 truncate leading-tight">{l.label}</div>
                    <span className="font-semibold text-sm whitespace-nowrap">{formatEUR(sub)}</span>
                  </div>
                  <div className="mt-0 flex items-center justify-between text-xs text-ink-soft">
                    <span className="leading-tight">
                      {formatEUR(l.unit_price_ttc)}
                      {l.discount_amount > 0 && <span className="text-warning ml-1">· -{formatEUR(l.discount_amount)}</span>}
                    </span>
                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="h-7 w-7 rounded-lg border border-border bg-white text-sm font-medium active:scale-95"
                        onClick={() => incLine(l.key, -1)}
                        aria-label="Réduire la quantité"
                      >−</button>
                      <span className="w-7 text-center text-ink text-sm font-semibold tabular-nums">{l.quantity}</span>
                      <button
                        className="h-7 w-7 rounded-lg border border-border bg-white text-sm font-medium active:scale-95"
                        onClick={() => incLine(l.key, +1)}
                        aria-label="Augmenter la quantité"
                      >+</button>
                    </div>
                  </div>
                </button>
                {/* Retrait : pleine hauteur de la ligne, rouge, à droite —
                    au lieu d'une croix minuscule en coin de tuile. */}
                <button
                  onClick={() => removeLine(l.key)}
                  className="w-11 shrink-0 grid place-items-center bg-danger text-white hover:bg-danger/90 active:bg-danger/80 transition-colors"
                  aria-label="Retirer cet article"
                >
                  <span className="text-base leading-none" aria-hidden>✕</span>
                </button>
              </div>
            );
          })}
        </div>

        <div className="border-t border-border px-4 py-2.5 space-y-1 text-sm">
          {totals.discount > 0 && (
            <div className="flex justify-between text-warning text-xs">
              <span>Remises</span><span>-{formatEUR(totals.discount)}</span>
            </div>
          )}
          {loyaltyApplied > 0 && (
            <>
              <div className="flex items-center justify-between">
                <span className="text-ink-soft">Total</span>
                <span className="font-medium tabular-nums">{formatEUR(totals.ttc)}</span>
              </div>
              <div className="flex items-center justify-between text-success">
                <span>Remise fidélité</span>
                <span className="tabular-nums">-{formatEUR(loyaltyApplied)}</span>
              </div>
            </>
          )}
          {includeAccountDue && accountDueAmount > 0 && (
            <div className="flex items-center justify-between text-danger">
              <span>+ Solde dû ajouté</span>
              <span className="tabular-nums">+{formatEUR(accountDueAmount)}</span>
            </div>
          )}
          <div className="flex items-center justify-between pt-1">
            <span className="text-base font-semibold">
              {loyaltyApplied > 0 || includeAccountDue ? 'Reste à payer' : 'Total'}
            </span>
            <span className="text-2xl font-semibold tracking-tight tabular-nums">
              {formatEUR(round2(payableWithDue - loyaltyApplied))}
            </span>
          </div>
        </div>

        <div className="p-2.5 border-t border-border space-y-2">
          {deferredEnabled && deferredResolved && (
            <button
              disabled={lines.length === 0 || totals.ttc <= 0}
              className="btn-soft w-full h-12 text-base font-semibold"
              onClick={() => setShowOrderModal(true)}
            >
              Commande / Livraison
            </button>
          )}

          {/* Deux boutons remplacent l'ancien bouton unique « Paiement » :
              "CB" encaisse directement par carte, montant plein, sans ouvrir
              la page de règlement (quickPayCard) ; "Autres" ouvre cette page
              pleine écran pour tout le reste (espèces, chèque, plusieurs
              modes, lien Stripe, avoir, carte cadeau, montant partiel…), où
              l'étape « Valider » a elle aussi été supprimée (voir
              PaymentModal : encaissement automatique dès que le montant
              saisi couvre le total). Cas particulier : vente à 0 € (offerte
              / entièrement remisée) → bouton « Valider » direct car aucun
              règlement n'est nécessaire — SAUF si un solde dû est ajouté au
              règlement, qui reste bien à encaisser. */}
          {lines.length > 0 && totals.ttc === 0 && !(includeAccountDue && accountDueAmount > 0) ? (
            <button
              onClick={() => void validateZeroSale()}
              className="btn-primary h-[4.8rem] w-full text-xl font-semibold rounded-xl flex items-center justify-center gap-3"
              title="Valider la vente offerte (0 €)"
            >
              <span>Valider · 0 €</span>
            </button>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              <button
                disabled={lines.length === 0 || payableWithDue <= 0 || cbBusy}
                onClick={() => void quickPayCard()}
                className="col-span-2 btn-primary h-[4.8rem] w-full px-2 text-xl font-semibold rounded-xl flex items-center justify-center gap-2 disabled:opacity-40"
                title="Encaisser directement par carte bancaire, montant plein"
              >
                <span className="text-center leading-tight">{cbBusy ? '…' : 'Carte Bancaire'}</span>
              </button>
              <button
                disabled={lines.length === 0 || payableWithDue <= 0}
                onClick={async () => {
                  if (shouldGoOffline()) { setShowPayment(true); return; }
                  const id = await ensureSale(); if (id) { await syncLines(); setShowPayment(true); }
                }}
                className="btn-soft h-[4.8rem] w-full text-xl font-semibold rounded-xl flex items-center justify-center gap-2 disabled:opacity-40"
                title="Espèces, chèque, plusieurs modes, avoir, carte cadeau…"
              >
                <span>Autres</span>
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="border-t border-danger/20 bg-danger/5 px-4 py-2 text-xs text-danger">
            {error}
          </div>
        )}
      </aside>

      {showPayment && (saleId || shouldGoOffline()) && (
        <PaymentModal
          saleId={saleId ?? ''}
          totalTtc={payableWithDue}
          lines={lines}
          storeId={storeId}
          hasCustomer={!!customer}
          loyaltyRedemption={loyalty.used > 0 ? loyalty.used : undefined}
          schoolMode={schoolMode}
          offlineEnabled={includeAccountDue ? false : offlinePosEnabled()}
          onOfflineFinalize={(payments, loyaltyUsed) => finalizeOffline(payments, loyaltyUsed)}
          onClose={() => setShowPayment(false)}
          onValidated={onValidated}
          accountSettlement={
            includeAccountDue && customer && accountDueAmount > 0
              ? { customerId: customer.id, amount: accountDueAmount }
              : undefined
          }
        />
      )}
      {showSettle && customer && customerBalances.account_balance < 0 && (
        <PaymentModal
          saleId={saleId ?? ''}
          totalTtc={round2(-customerBalances.account_balance)}
          storeId={storeId}
          settlement={{ customerId: customer.id }}
          onClose={() => setShowSettle(false)}
          onValidated={() => {}}
          onSettled={(res) => {
            setShowSettle(false);
            setCustomerBalances((b) => ({ ...b, account_balance: res.new_balance }));
            setError(null);
          }}
        />
      )}
      {receipt && (
        <ReceiptPreviewModal
          receipt={receipt}
          storeId={storeId}
          onClose={() => {
            setReceipt(null);
            // C'est maintenant qu'on signale la fin de la vente : la modale a
            // été ouverte le temps de visualiser / imprimer / envoyer.
            window.dispatchEvent(new CustomEvent('webpos:sale_validated'));
          }}
        />
      )}
      {showHeld && (
        <HoldListModal
          storeId={storeId}
          onClose={() => setShowHeld(false)}
          onPick={recallSale}
        />
      )}
      {showFreePrice && (
        <FreePriceModal
          defaultTaxCode={
            // Taux de LA FICHE ARTICLE en priorité (ex. 10 % pour des fleurs),
            // avant le défaut boutique — un article "prix libre" garde son
            // propre taux, il n'a pas à hériter de celui de la boutique.
            (showFreePrice.taxRateCode && taxRates.some((t) => t.code === showFreePrice.taxRateCode)
              ? showFreePrice.taxRateCode : null)
            ?? storeTaxDefaults?.[storeId] ?? taxRates.find((t) => t.is_default)?.code ?? FREE_PRICE_TAX_CODE_DEFAULT
          }
          defaultLabel={showFreePrice.label}
          taxRates={taxRates}
          onClose={() => setShowFreePrice(null)}
          onConfirm={addFreeBouquet}
        />
      )}
      {showPicker && (
        <CustomerPickerModal
          onClose={() => setShowPicker(false)}
          onPick={(c) => void pickCustomer(c)}
        />
      )}
      {discountLineKey && (() => {
        const l = lines.find((x) => x.key === discountLineKey);
        if (!l) return null;
        return (
          <LineDiscountModal
            label={l.label}
            unitPriceTtc={l.unit_price_ttc}
            quantity={l.quantity}
            currentDiscount={l.discount_amount}
            onClose={() => setDiscountLineKey(null)}
            onSave={(amount) => {
              setDiscountLineKey(null);
              if (amount === 0) { setLineDiscount(l.key, 0); return; }
              // Toute remise manuelle déclenche une justification
              setJustifyAction({ kind: 'lineDiscount', key: l.key, amount });
            }}
          />
        );
      })()}
      {showOrderModal && (
        <OrderModal
          lines={lines}
          customer={customer}
          totalTtc={totals.ttc}
          storeId={storeId}
          saleId={saleId}
          deliveryProduct={products.find((p) => /livraison|delivery/i.test(p.name))}
          onClose={() => setShowOrderModal(false)}
          onSaved={() => {
            setShowOrderModal(false);
            setLines([]); setSaleId(null); setCustomer(null);
            setView({ kind: 'categories' });
          }}
          onPayNow={async () => {
            // Encaisser maintenant : on ferme OrderModal, on s'assure que les
            // lignes sont sync, puis on ouvre PaymentModal — flow caisse
            // classique. Le delivery_info a déjà été PATCH sur la vente.
            setShowOrderModal(false);
            const id = await ensureSale();
            if (id) {
              await syncLines();
              setShowPayment(true);
            }
          }}
        />
      )}

      {showScanner && (
        <BarcodeScannerModal
          onClose={() => setShowScanner(false)}
          onScan={addByCode}
        />
      )}

      {cartActions && (
        <CartActionsModal
          only={cartActions}
          cartTotal={totals.ttc}
          currentComment={cartComment}
          onClose={() => setCartActions(null)}
          onCartDiscount={(mode, value) => {
            const computed = mode === 'percent'
              ? round2((totals.ttc * value) / 100)
              : Math.min(round2(value), round2(totals.ttc));
            if (computed <= 0) return;
            setCartActions(null);
            setJustifyAction({ kind: 'cartDiscount', amount: computed, mode });
          }}
          onCommentSave={(c) => { setCartComment(c); void persistComment(c); setCartActions(null); }}
        />
      )}
      {justifyAction && (() => {
        const a = justifyAction;
        return (
          <JustificationModal
            title={
              a.kind === 'remove' ? 'Sortie d\'un produit'
              : a.kind === 'lineDiscount' ? 'Remise sur ligne'
              : 'Remise globale panier'
            }
            description={
              a.kind === 'remove' ? 'Indiquez la raison du retrait de l\'article du panier.'
              : 'Choisissez un motif ou décrivez la raison de cette remise manuelle.'
            }
            presets={a.kind === 'remove' ? undefined : discountReasons.reasons}
            onClose={() => setJustifyAction(null)}
            onConfirm={(reason) => {
              if (a.kind === 'remove') {
                removeLine(a.key);
              } else if (a.kind === 'lineDiscount') {
                setLines((cur) => cur.map((l) => l.key === a.key
                  ? { ...l, discount_amount: a.amount, metadata: { ...l.metadata, manual_discount_reason: reason } }
                  : l));
              } else if (a.kind === 'cartDiscount') {
                const subtotal = lines.reduce((s, l) => s + round2(l.unit_price_ttc * l.quantity - l.discount_amount), 0);
                if (subtotal > 0) {
                  setLines((cur) => {
                    const weights = cur.map((l) => round2(l.unit_price_ttc * l.quantity - l.discount_amount));
                    const parts = distributeProrata(a.amount, weights);
                    return cur.map((l, i) => ({
                      ...l,
                      discount_amount: round2(l.discount_amount + (parts[i] ?? 0)),
                      metadata: { ...l.metadata, cart_discount: true, cart_discount_reason: reason },
                    }));
                  });
                }
              }
              setJustifyAction(null);
            }}
          />
        );
      })()}
    </div>
  );
}

function CategoryGrid({
  categories, uncategorizedCount, topProducts, onPick, onPickProduct, metrics, showImage, showPrice, showStock,
}: {
  categories: (Category & { count: number })[];
  uncategorizedCount: number;
  topProducts: PosProduct[];
  onPick: (id: string | 'uncategorized') => void;
  onPickProduct: (p: PosProduct) => void;
  metrics: ReturnType<typeof tileMetrics>;
  showImage: boolean;
  showPrice: boolean;
  showStock: boolean;
}) {
  if (categories.length === 0 && uncategorizedCount === 0 && topProducts.length === 0) {
    return (
      <div className="text-center text-ink-soft mt-12">
        Aucun produit. Ajoutez-en dans <a className="underline" href="/products">Produits</a>.
      </div>
    );
  }
  return (
    <div className={`grid ${metrics.grid} ${metrics.gap}`}>
      {topProducts.map((p) => (
        <TopProductTile
          key={`top-${p.id}`}
          product={p}
          onPick={() => onPickProduct(p)}
          metrics={metrics}
          showImage={showImage}
          showPrice={showPrice}
          showStock={showStock}
        />
      ))}
      {categories.map((c) => (
        <CategoryTile key={c.id} category={c} onPick={() => onPick(c.id)} metrics={metrics} />
      ))}
      {uncategorizedCount > 0 && (
        <CategoryTile
          category={{
            id: 'uncategorized', name: 'Sans catégorie', color: '#F5F5F5',
            // Le fourre-tout mérite son repère : sans lui il serait la seule
            // tuile nue au milieu de tuiles illustrées.
            icon: 'dots', image_url: null, count: uncategorizedCount,
          }}
          onPick={() => onPick('uncategorized')}
          metrics={metrics}
        />
      )}
    </div>
  );
}

/** Formatte une quantité de stock (NUMERIC, parfois fractionnaire pour un
 *  article au poids) : entier si rond, sinon un seul chiffre après la virgule. */
function formatStockQty(n: number): string {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1).replace('.', ',');
}

/** Bulle de stock : un quart de cercle creusé dans le coin bas-droit de la
 *  tuile (parent en `relative`) — ses bords droit et bas se confondent avec
 *  ceux de la tuile, seul l'arc haut-gauche est une ligne visible.
 *
 *  Dessinée en SVG (chemin vectoriel) plutôt qu'avec un coin de
 *  `border-radius` CSS : un rayon par coin différent sur une petite boîte
 *  (haut-gauche "plein", bas-droit = rayon de la tuile) s'est avéré ne pas
 *  se peindre correctement partout (coin bas-droit resté carré en PWA sur
 *  certains appareils) — un chemin SVG se peint à l'identique partout.
 *  `tileRadius` doit reprendre le rayon d'angle de la tuile hôte (18 pour
 *  `.card`) pour que le coin bas-droit de la bulle suive celui de la tuile. */
function StockBubble({ qty, tileRadius = 18 }: { qty: number; tileRadius?: number }) {
  const size = 44;
  const r = tileRadius;
  return (
    <div className="absolute right-0 bottom-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="absolute inset-0">
        <path
          d={`M ${size} 0 A ${size} ${size} 0 0 0 0 ${size} L ${size - r} ${size} A ${r} ${r} 0 0 0 ${size} ${size - r} Z`}
          fill="#B42318"
        />
      </svg>
      <span
        className="absolute right-2 bottom-1.5 text-base font-bold text-white leading-none"
        title={`Stock : ${formatStockQty(qty)}`}
      >
        {formatStockQty(qty)}
      </span>
    </div>
  );
}

function TopProductTile({
  product: p, onPick, metrics, showImage, showPrice, showStock,
}: {
  product: PosProduct;
  onPick: () => void;
  metrics: ReturnType<typeof tileMetrics>;
  showImage: boolean;
  showPrice: boolean;
  showStock: boolean;
}) {
  const stockQty = p.track_stock && p.stock_qty !== null && p.stock_qty !== undefined ? p.stock_qty : null;
  // Même apparence que les tuiles catégorie : tuile pleine couleur claire,
  // nom du produit centré, prix optionnel en bas.
  return (
    <button
      onClick={onPick}
      className="relative rounded-2xl border border-border overflow-hidden hover:shadow-md hover:border-gray-300 transition-all active:scale-[0.98] aspect-[5/3] grid place-items-center px-3 bg-accent-soft"
      title="Top produit"
    >
      <div className="flex flex-col items-center justify-center gap-1 text-center">
        {showImage && p.image_url && (
          <img src={p.image_url} alt="" className="h-10 w-10 rounded-md object-cover mb-1" />
        )}
        <span className={`${metrics.titleFontSize} font-semibold text-ink leading-tight line-clamp-2`}>
          {p.name}
        </span>
        {showPrice && !p.price_is_free && (
          <span className="text-xs text-ink-soft">{formatEUR(p.sale_price_ttc)}</span>
        )}
      </div>
      {showStock && stockQty !== null && <StockBubble qty={stockQty} tileRadius={16} />}
    </button>
  );
}

function CategoryTile({
  category: c, onPick, metrics,
}: {
  category: {
    id: string; name: string; color: string | null;
    icon?: string | null; image_url: string | null; count: number;
  };
  onPick: () => void;
  metrics: ReturnType<typeof tileMetrics>;
}) {
  const hasImage = !!c.image_url;
  const iconDef = !hasImage ? categoryIconDef(c.icon) : null;

  // Tuile à icône : carte claire, dessin au centre, nom dessous et un filet de
  // la couleur de la catégorie. La couleur ne remplit plus toute la tuile —
  // elle devient un repère, et c'est le dessin qui se reconnaît de loin.
  if (iconDef) {
    return (
      <button
        onClick={onPick}
        className="rounded-2xl border border-border bg-surface overflow-hidden hover:shadow-md hover:border-gray-300 transition-all active:scale-[0.98] aspect-[5/3] flex flex-col items-center justify-center gap-1.5 px-3"
      >
        <span className="text-accent-deep">
          <CategoryIcon name={c.icon} size={metrics.iconSize} strokeWidth={1.5} />
        </span>
        <span className={`${metrics.titleFontSize} font-semibold text-center text-ink leading-tight line-clamp-2`}>
          {c.name}
        </span>
        <span
          className="h-1 w-8 rounded-full"
          style={{ background: c.color && c.color !== '#FFFFFF' ? c.color : 'var(--primary-soft)' }}
        />
      </button>
    );
  }

  if (hasImage) {
    return (
      <button
        onClick={onPick}
        className={`card ${metrics.padding} text-left hover:shadow-md hover:border-gray-300 transition-all active:scale-[0.98]`}
      >
        <div className="mb-2 h-20 w-full rounded-lg overflow-hidden grid place-items-center"
             style={{ background: c.color ?? '#F5F5F5' }}>
          <img src={c.image_url!} alt="" className="h-full w-full object-cover" />
        </div>
        <div className={`${metrics.titleFontSize} ${metrics.titleMinHeight} font-medium leading-tight`}>
          {c.name}
        </div>
      </button>
    );
  }
  // Sans image : tuile entièrement colorée + nom centré
  return (
    <button
      onClick={onPick}
      className="rounded-2xl border border-border overflow-hidden hover:shadow-md hover:border-gray-300 transition-all active:scale-[0.98] aspect-[5/3] grid place-items-center px-3"
      style={{ background: c.color ?? '#F5F5F5' }}
    >
      <span className={`${metrics.titleFontSize} font-semibold text-center text-ink leading-tight`}>
        {c.name}
      </span>
    </button>
  );
}

function cryptoKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2);
}

/**
 * Répartit `target` € sur des poids, au centime près, sans dérive : méthode du
 * plus fort reste → la somme des parts vaut EXACTEMENT `target` (arrondi au
 * centime). Évite qu'une remise de 10,00 € tombe en 9,99 / 10,01 €.
 */
function distributeProrata(target: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) return weights.map(() => 0);
  const targetCents = Math.round(target * 100);
  const raw = weights.map((w) => (w / total) * targetCents);
  const cents = raw.map((r) => Math.floor(r));
  let remainder = targetCents - cents.reduce((s, c) => s + c, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < order.length && remainder > 0; k++) {
    const idx = order[k]!.i;
    cents[idx] = (cents[idx] ?? 0) + 1;
    remainder--;
  }
  return cents.map((c) => c / 100);
}

/**
 * Tuile produit mémoïsée : ne se re-render que si ses props changent (produit,
 * réglages d'affichage). Empêche le re-render de toute la grille (jusqu'à 500
 * tuiles) à chaque modification du panier.
 */
const ProductTile = memo(function ProductTile({
  product, onPick, padding, titleFontSize, showImage, showPrice, showTaxBadge, showStock,
}: {
  product: PosProduct;
  onPick: (p: PosProduct) => void;
  padding: string;
  titleFontSize: string;
  showImage: boolean;
  showPrice: boolean;
  showTaxBadge: boolean;
  showStock: boolean;
}) {
  const stockQty = product.track_stock && product.stock_qty !== null && product.stock_qty !== undefined
    ? product.stock_qty : null;
  return (
    <button
      onClick={() => onPick(product)}
      className={`card ${padding} hover:shadow-md hover:border-gray-300 transition-all active:scale-[0.98] aspect-[5/3] grid place-items-center text-center relative`}
      style={product.color ? { backgroundColor: product.color } : undefined}
    >
      <div className="flex flex-col items-center justify-center gap-1.5 max-w-full">
        {showImage && product.image_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={product.image_url} alt="" className="h-12 w-12 rounded-md object-cover mb-1" />
        )}
        <span className={`${titleFontSize} font-semibold text-ink leading-tight line-clamp-2`}>
          {product.name}
        </span>
        {showPrice && (
          <span className="text-sm font-medium text-ink-soft">
            {product.price_is_free ? 'prix libre' : formatEUR(product.sale_price_ttc)}
          </span>
        )}
        {showTaxBadge && (
          <span className="chip text-[10px] px-1.5 py-0">{product.tax_rate}%</span>
        )}
      </div>
      {showStock && stockQty !== null && <StockBubble qty={stockQty} />}
    </button>
  );
});
