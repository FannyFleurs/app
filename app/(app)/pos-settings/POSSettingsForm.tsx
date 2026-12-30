'use client';

import { useEffect, useRef, useState } from 'react';
import { formatEUR } from '@/lib/services/money';
import { useRouter } from 'next/navigation';
import {
  POS_TILE_SIZES,
  POS_TILE_SIZE_LABELS,
  POS_UI_DEFAULTS,
  HEADER_TABS_DEFAULT,
  HEADER_TABS_MAX,
  tileMetrics,
  type PosUiSettings,
  type PosTileSize,
  type AutoLogoutMode,
} from '@/lib/settings/pos-ui';
import { SIDEBAR_ITEMS } from '@/components/Sidebar';
import Badge from '@/components/Badge';
import {
  UI_SCALE_MIN,
  UI_SCALE_MAX,
  UI_SCALE_STEP,
  UI_SCALE_DEFAULT,
  readUiScale,
  setUiScale,
} from '@/lib/ui/ui-scale';

interface Props {
  initial: PosUiSettings;
  canWrite: boolean;
  /** Boutiques visibles par l'utilisateur — pour choisir sur laquelle régler
   *  la taille des tuiles (réglage par boutique, voir plus bas). */
  stores: { id: string; name: string }[];
  /** Poste de caisse appairé : verrouille le réglage taille des tuiles sur
   *  SA boutique (pas de sélecteur). Null en back-office. */
  lockStoreId: string | null;
  /** Taille effective (override boutique, sinon défaut organisation) pour
   *  storeId = lockStoreId ?? '' (« toutes les boutiques ») au 1er rendu. */
  initialTileSize: PosTileSize;
  /** Déconnexion automatique effective (override boutique, sinon défaut
   *  organisation) pour storeId = lockStoreId ?? '' au 1er rendu. */
  initialAutoLogoutMode: AutoLogoutMode;
  initialAutoLogoutMinutes: number;
  /** Affichage du stock effectif (override boutique, sinon défaut
   *  organisation) pour storeId = lockStoreId ?? '' au 1er rendu. */
  initialShowStock: boolean;
  /** CA du jour sur la TopBar (icône œil) effectif (override boutique, sinon
   *  défaut organisation) pour storeId = lockStoreId ?? '' au 1er rendu. */
  initialCaReveal: boolean;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export default function POSSettingsForm({
  initial, canWrite, stores, lockStoreId, initialTileSize,
  initialAutoLogoutMode, initialAutoLogoutMinutes, initialShowStock, initialCaReveal,
}: Props) {
  const router = useRouter();
  const [settings, setSettings] = useState<PosUiSettings>(initial);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const firstRender = useRef(true);
  const lastSaved = useRef<PosUiSettings>(initial);

  // Taille des tuiles : réglage PAR BOUTIQUE, géré séparément du reste (qui
  // reste au niveau organisation) — sa propre boutique sélectionnée, sa
  // propre valeur, sa propre sauvegarde. '' = « toutes les boutiques »
  // (réglage par défaut, repris par une boutique sans réglage propre).
  const [tileSizeStoreId, setTileSizeStoreId] = useState<string>(lockStoreId ?? '');
  const [tileSize, setTileSize] = useState<PosTileSize>(initialTileSize);
  const [tileSizeLoading, setTileSizeLoading] = useState(false);
  const tileSizeFirstRender = useRef(true);
  const tileSizeLastSaved = useRef<{ storeId: string; size: PosTileSize }>({ storeId: lockStoreId ?? '', size: initialTileSize });

  useEffect(() => {
    // Changement de boutique sélectionnée (back-office uniquement, jamais
    // sur un poste verrouillé) : recharge la valeur effective de CETTE
    // boutique avant d'autoriser une sauvegarde (sinon on écraserait son
    // réglage avec celui de la boutique précédente).
    if (lockStoreId) return; // verrouillé : jamais de rechargement par sélection
    if (tileSizeFirstRender.current) { tileSizeFirstRender.current = false; return; }
    let cancelled = false;
    setTileSizeLoading(true);
    void fetch(`/api/settings/pos/tile-size${tileSizeStoreId ? `?store_id=${tileSizeStoreId}` : ''}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return;
        setTileSize(j.tile_size);
        tileSizeLastSaved.current = { storeId: tileSizeStoreId, size: j.tile_size };
      })
      .finally(() => { if (!cancelled) setTileSizeLoading(false); });
    return () => { cancelled = true; };
  }, [tileSizeStoreId, lockStoreId]);

  // Auto-save (debounce 400ms) de la taille des tuiles, indépendant du reste.
  useEffect(() => {
    if (!canWrite) return;
    if (tileSizeLastSaved.current.storeId === tileSizeStoreId && tileSizeLastSaved.current.size === tileSize) return;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/settings/pos/tile-size', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ store_id: tileSizeStoreId || null, tile_size: tileSize }),
        });
        if (res.ok) {
          tileSizeLastSaved.current = { storeId: tileSizeStoreId, size: tileSize };
          router.refresh();
        }
      } catch { /* tant pis, l'utilisateur peut recliquer */ }
    }, 400);
    return () => clearTimeout(t);
  }, [tileSize, tileSizeStoreId, canWrite, router]);

  // Déconnexion automatique : réglage PAR BOUTIQUE, géré séparément du reste
  // (même motif que la taille des tuiles ci-dessus) — sa propre boutique
  // sélectionnée, ses propres valeurs, sa propre sauvegarde.
  const [autoLogoutStoreId, setAutoLogoutStoreId] = useState<string>(lockStoreId ?? '');
  const [autoLogoutMode, setAutoLogoutMode] = useState<AutoLogoutMode>(initialAutoLogoutMode);
  const [autoLogoutMinutes, setAutoLogoutMinutes] = useState<number>(initialAutoLogoutMinutes);
  const [autoLogoutLoading, setAutoLogoutLoading] = useState(false);
  const autoLogoutFirstRender = useRef(true);
  const autoLogoutLastSaved = useRef<{ storeId: string; mode: AutoLogoutMode; minutes: number }>({
    storeId: lockStoreId ?? '', mode: initialAutoLogoutMode, minutes: initialAutoLogoutMinutes,
  });
  // Vrai PENDANT le chargement de la valeur d'une boutique qu'on vient de
  // sélectionner : les champs mode/minutes affichés sont encore ceux de la
  // boutique PRÉCÉDENTE le temps que le fetch réponde. Sans ce verrou, l'effet
  // de sauvegarde (ci-dessous) s'exécute AVANT que le fetch ait mis à jour
  // mode/minutes — il lirait alors les anciennes valeurs avec le nouveau
  // storeId et programmerait une sauvegarde qui copie par erreur le réglage de
  // l'ancienne boutique sur la nouvelle. Une ref (pas un state) : elle doit
  // être lue par l'effet de sauvegarde dans la MÊME passe de rendu que celle
  // où l'effet de chargement la positionne.
  const autoLogoutSwitching = useRef(false);

  useEffect(() => {
    if (lockStoreId) return; // verrouillé : jamais de rechargement par sélection
    if (autoLogoutFirstRender.current) { autoLogoutFirstRender.current = false; return; }
    autoLogoutSwitching.current = true;
    let cancelled = false;
    setAutoLogoutLoading(true);
    void fetch(`/api/settings/pos/auto-logout${autoLogoutStoreId ? `?store_id=${autoLogoutStoreId}` : ''}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return;
        setAutoLogoutMode(j.auto_logout_mode);
        setAutoLogoutMinutes(j.auto_logout_minutes);
        autoLogoutLastSaved.current = { storeId: autoLogoutStoreId, mode: j.auto_logout_mode, minutes: j.auto_logout_minutes };
      })
      .finally(() => { if (!cancelled) { setAutoLogoutLoading(false); autoLogoutSwitching.current = false; } });
    return () => { cancelled = true; };
  }, [autoLogoutStoreId, lockStoreId]);

  // Auto-save (debounce 400ms), indépendant du reste.
  useEffect(() => {
    if (!canWrite) return;
    if (autoLogoutSwitching.current) return; // chargement de la boutique sélectionnée en cours
    if (
      autoLogoutLastSaved.current.storeId === autoLogoutStoreId
      && autoLogoutLastSaved.current.mode === autoLogoutMode
      && autoLogoutLastSaved.current.minutes === autoLogoutMinutes
    ) return;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/settings/pos/auto-logout', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            store_id: autoLogoutStoreId || null,
            auto_logout_mode: autoLogoutMode,
            auto_logout_minutes: autoLogoutMinutes,
          }),
        });
        if (res.ok) {
          autoLogoutLastSaved.current = { storeId: autoLogoutStoreId, mode: autoLogoutMode, minutes: autoLogoutMinutes };
          router.refresh();
        }
      } catch { /* tant pis, l'utilisateur peut recliquer */ }
    }, 400);
    return () => clearTimeout(t);
  }, [autoLogoutMode, autoLogoutMinutes, autoLogoutStoreId, canWrite, router]);

  // Affichage du stock : réglage PAR BOUTIQUE, géré séparément du reste
  // (même motif que la taille des tuiles / déconnexion automatique).
  const [showStockStoreId, setShowStockStoreId] = useState<string>(lockStoreId ?? '');
  const [showStock, setShowStock] = useState<boolean>(initialShowStock);
  const [showStockLoading, setShowStockLoading] = useState(false);
  const showStockFirstRender = useRef(true);
  const showStockLastSaved = useRef<{ storeId: string; value: boolean }>({ storeId: lockStoreId ?? '', value: initialShowStock });

  useEffect(() => {
    if (lockStoreId) return;
    if (showStockFirstRender.current) { showStockFirstRender.current = false; return; }
    let cancelled = false;
    setShowStockLoading(true);
    void fetch(`/api/settings/pos/show-stock${showStockStoreId ? `?store_id=${showStockStoreId}` : ''}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return;
        setShowStock(j.show_stock);
        showStockLastSaved.current = { storeId: showStockStoreId, value: j.show_stock };
      })
      .finally(() => { if (!cancelled) setShowStockLoading(false); });
    return () => { cancelled = true; };
  }, [showStockStoreId, lockStoreId]);

  // Auto-save (debounce 400ms), indépendant du reste.
  useEffect(() => {
    if (!canWrite) return;
    if (showStockLastSaved.current.storeId === showStockStoreId && showStockLastSaved.current.value === showStock) return;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/settings/pos/show-stock', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ store_id: showStockStoreId || null, show_stock: showStock }),
        });
        if (res.ok) {
          showStockLastSaved.current = { storeId: showStockStoreId, value: showStock };
          router.refresh();
        }
      } catch { /* tant pis, l'utilisateur peut recliquer */ }
    }, 400);
    return () => clearTimeout(t);
  }, [showStock, showStockStoreId, canWrite, router]);

  // CA du jour sur la TopBar (icône œil) : réglage PAR BOUTIQUE, géré
  // séparément du reste (même motif que l'affichage du stock ci-dessus).
  const [caRevealStoreId, setCaRevealStoreId] = useState<string>(lockStoreId ?? '');
  const [caReveal, setCaReveal] = useState<boolean>(initialCaReveal);
  const [caRevealLoading, setCaRevealLoading] = useState(false);
  const caRevealFirstRender = useRef(true);
  const caRevealLastSaved = useRef<{ storeId: string; value: boolean }>({ storeId: lockStoreId ?? '', value: initialCaReveal });

  useEffect(() => {
    if (lockStoreId) return;
    if (caRevealFirstRender.current) { caRevealFirstRender.current = false; return; }
    let cancelled = false;
    setCaRevealLoading(true);
    void fetch(`/api/settings/pos/ca-reveal${caRevealStoreId ? `?store_id=${caRevealStoreId}` : ''}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return;
        setCaReveal(j.enabled);
        caRevealLastSaved.current = { storeId: caRevealStoreId, value: j.enabled };
      })
      .finally(() => { if (!cancelled) setCaRevealLoading(false); });
    return () => { cancelled = true; };
  }, [caRevealStoreId, lockStoreId]);

  // Auto-save (debounce 400ms), indépendant du reste.
  useEffect(() => {
    if (!canWrite) return;
    if (caRevealLastSaved.current.storeId === caRevealStoreId && caRevealLastSaved.current.value === caReveal) return;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/settings/pos/ca-reveal', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ store_id: caRevealStoreId || null, enabled: caReveal }),
        });
        if (res.ok) {
          caRevealLastSaved.current = { storeId: caRevealStoreId, value: caReveal };
          router.refresh();
        }
      } catch { /* tant pis, l'utilisateur peut recliquer */ }
    }, 400);
    return () => clearTimeout(t);
  }, [caReveal, caRevealStoreId, canWrite, router]);

  // Échelle de l'interface : réglage PROPRE À CET ÉCRAN (localStorage), pas au
  // niveau organisation — chaque poste a sa taille d'écran. Indépendant de
  // `canWrite` (préférence d'affichage locale, pas un réglage partagé).
  const [uiScale, setUiScaleState] = useState<number>(UI_SCALE_DEFAULT);
  useEffect(() => { setUiScaleState(readUiScale()); }, []);
  function changeUiScale(next: number) {
    setUiScaleState(setUiScale(next)); // persiste + applique en direct + diffuse
  }

  // Plus de choix d'apparence ici : HelloPos a un seul habillage, clair, posé
  // par l'AppShell. Une caisse à la couleur d'un poste et une autre à celle du
  // voisin, ce n'était plus une préférence mais une divergence.

  // Auto-save (debounce 400ms) à chaque changement.
  useEffect(() => {
    if (!canWrite) return;
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // Évite de sauvegarder si pas de changement effectif
    if (JSON.stringify(settings) === JSON.stringify(lastSaved.current)) return;

    const t = setTimeout(async () => {
      setSaveState('saving');
      setError(null);
      try {
        const res = await fetch('/api/settings/pos', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(settings),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          setError(j.error ?? 'Sauvegarde impossible');
          setSaveState('error');
          return;
        }
        const j = await res.json();
        lastSaved.current = j.settings;
        setSaveState('saved');
        setTimeout(() => setSaveState((s) => (s === 'saved' ? 'idle' : s)), 1500);
        // Rafraîchit la page pour que le layout serveur recharge le thème pour tous les composants
        router.refresh();
      } catch {
        setError('Réseau indisponible');
        setSaveState('error');
      }
    }, 400);
    return () => clearTimeout(t);
  }, [settings, canWrite]);

  function patch<K extends keyof PosUiSettings>(key: K, value: PosUiSettings[K]) {
    if (!canWrite) return;
    setSettings((s) => ({ ...s, [key]: value }));
  }

  function reset() {
    if (!canWrite) return;
    setSettings({ ...POS_UI_DEFAULTS });
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      {/* Colonne gauche : sections de réglages */}
      <div className="lg:col-span-2 space-y-5">
        <Section
          title="Taille de l'affichage (cet écran)"
          description="Agrandit d'un coup toute l'interface (police, sidebar, boutons, panier) sur CET appareil, pour l'adapter à la taille de son écran. Réglage local à ce poste, appliqué immédiatement."
        >
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => changeUiScale(uiScale - UI_SCALE_STEP)}
              disabled={uiScale <= UI_SCALE_MIN}
              className="h-11 w-11 shrink-0 rounded-xl border border-border bg-white text-2xl leading-none font-semibold text-ink hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
              aria-label="Réduire la taille de l'affichage"
            >
              −
            </button>
            <div className="w-20 text-center tabular-nums text-2xl font-semibold shrink-0">
              {Math.round(uiScale * 100)}&nbsp;%
            </div>
            <button
              type="button"
              onClick={() => changeUiScale(uiScale + UI_SCALE_STEP)}
              disabled={uiScale >= UI_SCALE_MAX}
              className="h-11 w-11 shrink-0 rounded-xl border border-border bg-white text-2xl leading-none font-semibold text-ink hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
              aria-label="Augmenter la taille de l'affichage"
            >
              +
            </button>
            <input
              type="range"
              min={UI_SCALE_MIN}
              max={UI_SCALE_MAX}
              step={UI_SCALE_STEP}
              value={uiScale}
              onChange={(e) => changeUiScale(Number(e.target.value))}
              className="flex-1 min-w-[140px] accent-sage"
              aria-label="Taille de l'affichage (curseur)"
            />
            {uiScale !== UI_SCALE_DEFAULT && (
              <button
                type="button"
                onClick={() => changeUiScale(UI_SCALE_DEFAULT)}
                className="btn-ghost text-sm whitespace-nowrap shrink-0"
              >
                Réinitialiser (100&nbsp;%)
              </button>
            )}
          </div>
        </Section>

        <Section
          title="Apparence des tuiles produit"
          description="Taille des cartes affichées sur la grille produits de la caisse. Réglage PROPRE À CHAQUE BOUTIQUE — contrairement au reste de cette page, changer la taille ici n'affecte que la boutique sélectionnée."
        >
          {lockStoreId ? (
            <p className="mb-3 text-xs text-ink-soft">
              Poste de caisse : réglage de{' '}
              <strong>{stores.find((s) => s.id === lockStoreId)?.name ?? 'cette boutique'}</strong> uniquement.
            </p>
          ) : stores.length > 1 ? (
            <label className="mb-3 block text-sm">
              <span className="text-ink-soft">Boutique</span>
              <select
                className="input h-10 w-full mt-1 max-w-sm"
                value={tileSizeStoreId}
                onChange={(e) => setTileSizeStoreId(e.target.value)}
                disabled={!canWrite}
              >
                <option value="">Toutes les boutiques (réglage par défaut)</option>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="mt-1 block text-xs text-ink-soft">
                « Toutes les boutiques » ne sert que de valeur par défaut, reprise par une boutique sans réglage propre.
              </span>
            </label>
          ) : null}
          <div className={`grid grid-cols-2 md:grid-cols-4 gap-3 ${tileSizeLoading ? 'opacity-50' : ''}`}>
            {POS_TILE_SIZES.map((size) => {
              const meta = POS_TILE_SIZE_LABELS[size];
              const active = tileSize === size;
              return (
                <button
                  key={size}
                  type="button"
                  disabled={!canWrite || tileSizeLoading}
                  onClick={() => setTileSize(size)}
                  className={`text-left rounded-2xl border p-4 transition-all
                    ${active ? 'border-sage bg-sage-soft ring-2 ring-sage/30'
                            : 'border-border bg-white hover:border-sage/40'}
                    ${!canWrite ? 'opacity-60 cursor-not-allowed' : ''}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{meta.label}</span>
                    <SizeIcon size={size} />
                  </div>
                  <p className="mt-1 text-xs text-ink-soft leading-snug">{meta.description}</p>
                </button>
              );
            })}
          </div>
        </Section>

        <Section
          title="Affichage du contenu"
          description="Éléments visibles sur chaque tuile produit."
        >
          <div className="space-y-2">
            <Toggle
              label="Afficher le prix sur la tuile"
              checked={settings.show_price}
              onChange={(v) => patch('show_price', v)}
              disabled={!canWrite}
            />
            <Toggle
              label="Afficher le badge de TVA"
              checked={settings.show_tax_badge}
              onChange={(v) => patch('show_tax_badge', v)}
              disabled={!canWrite}
            />
            <Toggle
              label="Afficher le nom de la catégorie sous le produit"
              checked={settings.show_category_badge}
              onChange={(v) => patch('show_category_badge', v)}
              disabled={!canWrite}
            />
            <Toggle
              label="Afficher l'image du produit (si disponible)"
              checked={settings.show_product_image}
              onChange={(v) => patch('show_product_image', v)}
              disabled={!canWrite}
            />
          </div>
        </Section>

        <Section
          title="Affichage du stock"
          description="Bulle de stock sur la tuile produit (si l'article suit son stock). Réglage PROPRE À CHAQUE BOUTIQUE — contrairement au reste de cette page, changer ce réglage ici n'affecte que la boutique sélectionnée."
        >
          {lockStoreId ? (
            <p className="mb-3 text-xs text-ink-soft">
              Poste de caisse : réglage de{' '}
              <strong>{stores.find((s) => s.id === lockStoreId)?.name ?? 'cette boutique'}</strong> uniquement.
            </p>
          ) : stores.length > 1 ? (
            <label className="mb-3 block text-sm">
              <span className="text-ink-soft">Boutique</span>
              <select
                className="input h-10 w-full mt-1 max-w-sm"
                value={showStockStoreId}
                onChange={(e) => setShowStockStoreId(e.target.value)}
                disabled={!canWrite}
              >
                <option value="">Toutes les boutiques (réglage par défaut)</option>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="mt-1 block text-xs text-ink-soft">
                « Toutes les boutiques » ne sert que de valeur par défaut, reprise par une boutique sans réglage propre.
              </span>
            </label>
          ) : null}
          <div className={showStockLoading ? 'opacity-50' : ''}>
            <Toggle
              label="Afficher le stock sur la tuile"
              checked={showStock}
              onChange={setShowStock}
              disabled={!canWrite || showStockLoading}
            />
          </div>
        </Section>

        <Section
          title="CA du jour sur la caisse"
          description="Affiche une icône œil en haut de la caisse, à gauche du bouton assistance. Au clic, elle est remplacée par le chiffre d'affaires du jour en cours. Réglage PROPRE À CHAQUE BOUTIQUE — contrairement au reste de cette page, changer ce réglage ici n'affecte que la boutique sélectionnée. Désactivé par défaut."
        >
          {lockStoreId ? (
            <p className="mb-3 text-xs text-ink-soft">
              Poste de caisse : réglage de{' '}
              <strong>{stores.find((s) => s.id === lockStoreId)?.name ?? 'cette boutique'}</strong> uniquement.
            </p>
          ) : stores.length > 1 ? (
            <label className="mb-3 block text-sm">
              <span className="text-ink-soft">Boutique</span>
              <select
                className="input h-10 w-full mt-1 max-w-sm"
                value={caRevealStoreId}
                onChange={(e) => setCaRevealStoreId(e.target.value)}
                disabled={!canWrite}
              >
                <option value="">Toutes les boutiques (réglage par défaut)</option>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="mt-1 block text-xs text-ink-soft">
                « Toutes les boutiques » ne sert que de valeur par défaut, reprise par une boutique sans réglage propre.
              </span>
            </label>
          ) : null}
          <div className={caRevealLoading ? 'opacity-50' : ''}>
            <Toggle
              label="Afficher le CA du jour sur la caisse"
              checked={caReveal}
              onChange={setCaReveal}
              disabled={!canWrite || caRevealLoading}
            />
          </div>
        </Section>

        <Section
          title="Clôture de caisse"
          description="Les tickets de clôture (Z, prélèvement) s'impriment déjà automatiquement selon Réglages → Ticket. Masqué par défaut."
        >
          <Toggle
            label="Afficher le bouton « Imprimer le ticket Z » sur l'écran de clôture"
            checked={settings.show_z_print_button}
            onChange={(v) => patch('show_z_print_button', v)}
            disabled={!canWrite}
          />
        </Section>

        <Section
          title="Déconnexion automatique"
          description="Comportement de fermeture de la session utilisateur. Réglage PROPRE À CHAQUE BOUTIQUE — contrairement au reste de cette page, changer le mode ici n'affecte que la boutique sélectionnée. L'écran de reconnexion (code PIN) reste inchangé."
        >
          {lockStoreId ? (
            <p className="mb-3 text-xs text-ink-soft">
              Poste de caisse : réglage de{' '}
              <strong>{stores.find((s) => s.id === lockStoreId)?.name ?? 'cette boutique'}</strong> uniquement.
            </p>
          ) : stores.length > 1 ? (
            <label className="mb-3 block text-sm">
              <span className="text-ink-soft">Boutique</span>
              <select
                className="input h-10 w-full mt-1 max-w-sm"
                value={autoLogoutStoreId}
                onChange={(e) => setAutoLogoutStoreId(e.target.value)}
                disabled={!canWrite}
              >
                <option value="">Toutes les boutiques (réglage par défaut)</option>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="mt-1 block text-xs text-ink-soft">
                « Toutes les boutiques » ne sert que de valeur par défaut, reprise par une boutique sans réglage propre.
              </span>
            </label>
          ) : null}
          <div className={`space-y-2 ${autoLogoutLoading ? 'opacity-50' : ''}`}>
            {[
              { value: 'never', label: 'Jamais', desc: 'L\'utilisateur reste connecté tant qu\'il ne se déconnecte pas manuellement.' },
              { value: 'after_sale', label: 'Après chaque vente', desc: 'Renvoie sur l\'écran de connexion après chaque ticket validé.' },
              { value: 'timer', label: 'Après inactivité', desc: 'Déconnexion auto après X minutes sans action.' },
            ].map((opt) => (
              <label key={opt.value}
                     className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer ${
                       autoLogoutMode === opt.value ? 'border-ink bg-accent-soft' : 'border-border bg-white'
                     } ${!canWrite || autoLogoutLoading ? 'opacity-60 cursor-not-allowed' : ''}`}>
                <input
                  type="radio" name="auto_logout_mode" value={opt.value}
                  checked={autoLogoutMode === opt.value}
                  onChange={() => setAutoLogoutMode(opt.value as AutoLogoutMode)}
                  disabled={!canWrite || autoLogoutLoading}
                  className="mt-1"
                />
                <div className="flex-1">
                  <div className="font-medium text-sm">{opt.label}</div>
                  <div className="text-xs text-ink-soft mt-0.5">{opt.desc}</div>
                </div>
              </label>
            ))}
            {autoLogoutMode === 'timer' && (
              <div className="rounded-xl border border-border bg-white p-3 ml-7">
                <label className="text-xs font-medium text-ink-soft">Délai d&apos;inactivité (minutes)</label>
                <input
                  type="number" min={1} max={120}
                  className="input mt-1 max-w-[120px]"
                  value={autoLogoutMinutes}
                  onChange={(e) => setAutoLogoutMinutes(Math.max(1, Math.min(120, Number(e.target.value) || 1)))}
                  disabled={!canWrite || autoLogoutLoading}
                />
              </div>
            )}
          </div>
        </Section>

        <Section
          title="Sidebar"
          description={`Choisissez les pages affichées dans la sidebar (${HEADER_TABS_MAX} max). Les autres restent accessibles via le menu hamburger.`}
        >
          <HeaderTabsManager
            value={settings.header_tabs?.length ? settings.header_tabs : HEADER_TABS_DEFAULT}
            onChange={(v) => patch('header_tabs', v)}
            disabled={!canWrite}
          />
        </Section>

        <Section title="Voir aussi" description="Autres réglages disponibles dans leur propre page.">
          <ul className="space-y-1.5 text-sm">
            <li>
              <a href="/settings/opening-float" className="text-accent-deep hover:underline">
                Fond de caisse
              </a>
              <span className="text-ink-soft"> — comment pré-remplir le fond à l&apos;ouverture.</span>
            </li>
            <li>
              <a href="/settings/payment-methods" className="text-accent-deep hover:underline">
                Modes de règlement
              </a>
              <span className="text-ink-soft"> — activer / renommer les moyens de paiement.</span>
            </li>
            <li>
              <a href="/settings/loyalty" className="text-accent-deep hover:underline">
                Fidélité
              </a>
              <span className="text-ink-soft"> — programme de points et remises automatiques.</span>
            </li>
          </ul>
        </Section>

        <div className="flex items-center justify-between gap-3 pt-2">
          <div className="text-xs text-ink-soft min-h-[1.25rem]">
            {saveState === 'saving' && <span>Enregistrement…</span>}
            {saveState === 'saved' && <span className="text-success">✓ Enregistré</span>}
            {saveState === 'error' && <span className="text-danger">⚠ {error}</span>}
            {saveState === 'idle' && canWrite && <span>Modifications enregistrées automatiquement.</span>}
            {!canWrite && <span>Demandez à un manager pour modifier.</span>}
          </div>
          {canWrite && (
            <button onClick={reset} className="btn-ghost text-sm">
              Réinitialiser aux valeurs par défaut
            </button>
          )}
        </div>
      </div>

      {/* Colonne droite : aperçu */}
      <div>
        <div className="sticky top-6 space-y-3">
          <div className="text-xs uppercase tracking-wider text-ink-soft font-semibold px-1">
            Aperçu en direct
          </div>
          <PreviewGrid settings={{ ...settings, tile_size: tileSize }} showStock={showStock} />
          <p className="text-xs text-ink-soft px-1">
            L&apos;aperçu reflète vos choix. La grille s&apos;adapte automatiquement à la
            largeur de l&apos;écran sur la vraie caisse.
          </p>
        </div>
      </div>
    </div>
  );
}

function Section({ title, description, children, disabled }: {
  title: string; description?: string; children: React.ReactNode; disabled?: boolean;
}) {
  return (
    <section className={`card p-5 ${disabled ? 'opacity-60' : ''}`}>
      <header className="mb-3">
        <h3 className="font-semibold">{title}</h3>
        {description && <p className="text-sm text-ink-soft mt-0.5">{description}</p>}
      </header>
      {children}
    </section>
  );
}

function Toggle({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <label className={`flex items-center justify-between gap-3 py-2 border-b border-border/60 last:border-0 ${disabled ? 'opacity-60' : 'cursor-pointer'}`}>
      <span className="text-sm">{label}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 rounded-full transition-colors shrink-0 ${
          checked ? 'bg-sage' : 'bg-border'
        } ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
        aria-pressed={checked}
        aria-label={label}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
            checked ? 'translate-x-5' : ''
          }`}
        />
      </button>
    </label>
  );
}

function SizeIcon({ size }: { size: PosTileSize }) {
  const cells = {
    mini: 8, dense: 6, compact: 6, normal: 4, large: 3, xl: 2,
  }[size];
  return (
    <div className="flex gap-0.5">
      {Array.from({ length: cells }).map((_, i) => (
        <div key={i} className="h-4 w-1.5 rounded-sm bg-sage/40" />
      ))}
    </div>
  );
}

const PREVIEW_PRODUCTS = [
  { name: 'Bouquet rond du jour', price: 28, tax: 10, category: 'Bouquets', stock: 7 },
  { name: 'Composition piquée', price: 55, tax: 10, category: 'Compositions', stock: null },
  { name: 'Cache-pot émaillé Ø17', price: 24, tax: 20, category: 'Cache-pots', stock: 14 },
  { name: 'Bougie soja vanille', price: 18, tax: 20, category: 'Bougies', stock: null },
];

function PreviewGrid({ settings, showStock }: { settings: PosUiSettings; showStock: boolean }) {
  const m = tileMetrics(settings.tile_size);
  return (
    <div className="rounded-2xl border border-border bg-bg p-4">
      <div className={`grid ${m.grid} ${m.gap}`}>
        {PREVIEW_PRODUCTS.map((p) => (
          <div
            key={p.name}
            className={`card ${m.padding} text-left relative`}
          >
            {settings.show_product_image && (
              <div className="mb-2 h-14 w-full rounded-lg bg-sage-soft grid place-items-center text-sage-deep">
                ✿
              </div>
            )}
            <div className={`${m.titleFontSize} ${m.titleMinHeight} font-medium line-clamp-2 leading-tight`}>
              {p.name}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              {settings.show_price && (
                <span className={`${m.priceFontSize} font-semibold`}>{formatEUR(p.price)}</span>
              )}
              {settings.show_tax_badge && (
                <Badge tone="soft">{p.tax}%</Badge>
              )}
            </div>
            {settings.show_category_badge && (
              <div className="mt-1 text-[11px] text-ink-soft truncate">{p.category}</div>
            )}
            {showStock && p.stock !== null && (
              <div className="absolute right-0 bottom-0" style={{ width: 44, height: 44 }}>
                <svg width={44} height={44} viewBox="0 0 44 44" className="absolute inset-0">
                  <path d="M 44 0 A 44 44 0 0 0 0 44 L 26 44 A 18 18 0 0 0 44 26 Z" fill="#B42318" />
                </svg>
                <span
                  className="absolute right-2 bottom-1.5 text-base font-bold text-white leading-none"
                  title={`Stock : ${p.stock}`}
                >
                  {p.stock}
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function HeaderTabsManager({
  value, onChange, disabled,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  // Tous les items éligibles (sidebar items). On masque /settings (toujours dans
  // le hamburger) pour éviter la confusion.
  const candidates = SIDEBAR_ITEMS.filter((i) => i.href !== '/settings');
  const selected = value;
  const remaining = HEADER_TABS_MAX - selected.length;

  function toggle(href: string) {
    if (disabled) return;
    if (selected.includes(href)) {
      onChange(selected.filter((h) => h !== href));
    } else if (selected.length < HEADER_TABS_MAX) {
      onChange([...selected, href]);
    }
  }

  function move(href: string, dir: -1 | 1) {
    if (disabled) return;
    const idx = selected.indexOf(href);
    if (idx < 0) return;
    const next = [...selected];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target]!, next[idx]!];
    onChange(next);
  }

  function reset() {
    if (disabled) return;
    onChange(HEADER_TABS_DEFAULT);
  }

  const unselected = candidates.filter((c) => !selected.includes(c.href));

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-baseline justify-between mb-2">
          <div className="text-xs uppercase tracking-widest text-ink-soft font-semibold">
            Affichés dans l&apos;ordre ({selected.length}/{HEADER_TABS_MAX})
          </div>
          <button onClick={reset} disabled={disabled} className="text-xs text-ink-soft hover:text-ink underline">
            Réinitialiser
          </button>
        </div>
        {selected.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-ink-soft">
            Aucune page sélectionnée — la sidebar affichera l&apos;ordre par défaut.
          </div>
        ) : (
          <ul className="space-y-1.5">
            {selected.map((href, idx) => {
              const item = SIDEBAR_ITEMS.find((s) => s.href === href);
              if (!item) return null;
              return (
                <li key={href} className="flex items-center gap-2 rounded-xl border border-border bg-white px-3 py-2">
                  <span className="text-ink-soft text-xs w-6 tabular-nums text-right">{idx + 1}.</span>
                  <span className="flex-1 text-sm font-medium">{item.label}</span>
                  <button onClick={() => move(href, -1)} disabled={disabled || idx === 0}
                          className="h-7 w-7 rounded-lg border border-border text-ink-soft hover:bg-gray-50 disabled:opacity-30">↑</button>
                  <button onClick={() => move(href, +1)} disabled={disabled || idx === selected.length - 1}
                          className="h-7 w-7 rounded-lg border border-border text-ink-soft hover:bg-gray-50 disabled:opacity-30">↓</button>
                  <button onClick={() => toggle(href)} disabled={disabled}
                          className="h-7 w-7 rounded-lg border border-border text-ink-soft hover:text-danger hover:bg-danger/5">✕</button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {unselected.length > 0 && (
        <div>
          <div className="text-xs uppercase tracking-widest text-ink-soft font-semibold mb-2">
            Disponibles ({remaining} restant{remaining > 1 ? 's' : ''})
          </div>
          <div className="flex flex-wrap gap-2">
            {unselected.map((item) => (
              <button
                key={item.href}
                onClick={() => toggle(item.href)}
                disabled={disabled || remaining <= 0}
                className="rounded-full border border-border bg-white px-3 py-1.5 text-sm hover:border-gray-300 disabled:opacity-40"
              >
                + {item.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
