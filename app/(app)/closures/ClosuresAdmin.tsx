'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatEUR } from '@/lib/services/money';
import { PAYMENT_LABELS } from '@/components/labels';
import Badge from '@/components/Badge';
import EmptyState from '@/components/EmptyState';
import BankDepositModal from './BankDepositModal';
import PaymentDrilldownModal from './PaymentDrilldownModal';
import { promptThemed, confirmThemed } from '@/lib/ui/dialog';
import { readRoamingChoice } from '@/lib/caisse/roaming';

// Seuls ces modes se réconcilient à la clôture : espèces (comptées au tiroir),
// CB et chèques. Les autres (carte cadeau, différé, virement, avoir…) ne se
// comptent pas ici et sont donc masqués de la réconciliation.
const RECONCILED_METHODS = new Set(['cash', 'card', 'check']);

const DENOMINATIONS: Array<{ value: number; label: string }> = [
  { value: 500,  label: '500 €' },
  { value: 200,  label: '200 €' },
  { value: 100,  label: '100 €' },
  { value: 50,   label: '50 €' },
  { value: 20,   label: '20 €' },
  { value: 10,   label: '10 €' },
  { value: 5,    label: '5 €' },
  { value: 2,    label: '2 €' },
  { value: 1,    label: '1 €' },
  { value: 0.5,  label: '0,50 €' },
  { value: 0.2,  label: '0,20 €' },
  { value: 0.1,  label: '0,10 €' },
  { value: 0.05, label: '0,05 €' },
  { value: 0.02, label: '0,02 €' },
  { value: 0.01, label: '0,01 €' },
];

interface PreviewData {
  totals: { sales: number; ht: number; tva: number; ttc: number; discount: number };
  tva_breakdown: { rate: number; base_ht: number; tva: number; ttc: number }[];
  payments: { method: string; total: number; count: number }[];
  cash_breakdown: {
    opening_floats: number;
    cash_sales: number;
    cash_in: number;
    cash_out: number;
    bank_deposits: number;
    expected: number;
    remise_banque: number;
  };
  movements: { id: string; movement_type: 'in' | 'out'; amount: number; reason: string; created_at: string }[];
  sealed: {
    id: string; sealed_at: string;
    cash_counted?: number; cash_variance?: number; cash_expected?: number;
  } | null;
  reopened?: boolean;
  held_count: number;
}

interface Store { id: string; name: string }
interface Register { id: string; store_id: string; code: string; name: string }

export default function ClosuresAdmin({ stores, registers, defaultStoreId, initialPreview, userName, showZPrintButton }: {
  stores: Store[]; registers: Register[];
  /** Boutique du poste (rendu serveur). */
  defaultStoreId?: string;
  /** Aperçu déjà calculé côté serveur (1er rendu sans fetch). */
  initialPreview?: PreviewData | null;
  /** Nom de l'utilisateur qui clôture (affiché sur l'écran de validation). */
  userName?: string;
  /** Réglages Caisse → Clôture de caisse. Masqué par défaut. */
  showZPrintButton?: boolean;
}) {
  const [storeId, setStoreId] = useState(defaultStoreId || stores[0]?.id || '');

  /**
   * Poste itinérant (pos.roaming_device) : le serveur ne connaît que la
   * liaison PERMANENTE d'un appareil (registers.device_id — voir
   * resolveDeviceStoreId) ; sans elle, `defaultStoreId` retombait sur la 1re
   * boutique de l'organisation, jamais celle réellement choisie en itinérant
   * (mémorisée seulement en localStorage — voir lib/caisse/roaming.ts). Filet
   * de sécurité ici, quel que soit le chemin d'arrivée sur /closures (le lien
   * « Fermer ma caisse » de Ma journée transmet déjà le bon store_id en
   * query, mais ce n'est pas la seule porte d'entrée possible).
   */
  useEffect(() => {
    const roamingStoreId = readRoamingChoice()?.storeId;
    if (roamingStoreId && roamingStoreId !== storeId && stores.some((s) => s.id === roamingStoreId)) {
      setStoreId(roamingStoreId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [date] = useState(new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<PreviewData | null>(initialPreview ?? null);
  const [denomCount, setDenomCount] = useState<Record<string, number>>({});
  const [declared, setDeclared] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [sealing, setSealing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sealedResult, setSealedResult] = useState<{ id: string; fiscal_hash: string } | null>(null);
  const [showDeposit, setShowDeposit] = useState(false);
  // Détail des paiements d'un mode (pointage 1 à 1) — voir
  // PaymentDrilldownModal. Persisté dans localStorage, même mécanisme et
  // même clé (storageKey, scopé store+date) que le comptage espèces/montants
  // déclarés ci-dessous : l'utilisateur peut quitter l'écran (ex. vérifier un
  // ticket ailleurs) et retrouver son pointage au retour.
  const [drillMethod, setDrillMethod] = useState<string | null>(null);
  const [tickedByMethod, setTickedByMethod] = useState<Record<string, Set<string>>>({});
  function toggleTicked(method: string, id: string) {
    setTickedByMethod((cur) => {
      const next = new Set(cur[method] ?? []);
      if (next.has(id)) next.delete(id); else next.add(id);
      return { ...cur, [method]: next };
    });
  }
  const [drawerToast, setDrawerToast] = useState<string | null>(null);
  const [zToast, setZToast] = useState<string | null>(null);

  // Impression du Z sur l'imprimante ticket ; repli PDF si aucune imprimante
  // CloudPRNT — même mécanisme que les cartes cadeaux (CashRegister.tsx) :
  // ouverture directe du PDF, sans modale ni bouton, l'app native s'en
  // charge elle-même sur les boutiques en imprimante IP.
  async function printZ(closureId: string) {
    setZToast(null); setError(null);
    try {
      const r = await fetch(`/api/closures/${closureId}/z-print`, { method: 'POST' });
      if (r.ok) {
        setZToast('Rapport Z envoyé à l’imprimante.');
        setTimeout(() => setZToast(null), 4000);
        return;
      }
      if (r.status === 409) {
        try { window.open(`/api/closures/${closureId}/z-pdf`, '_blank'); } catch { /* ignore */ }
        return;
      }
      setError('Impression du Z impossible.');
    } catch {
      setError('Impression du Z impossible.');
    }
  }

  // Ferme la session (déconnexion) puis renvoie à l'écran de connexion PIN.
  // Navigation « dure » : garantit la prise en compte du cookie effacé.
  async function closeSession() {
    try { await fetch('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    window.location.href = '/login';
  }
  const [loadingPreview, setLoadingPreview] = useState(!initialPreview);

  // ---------------------------------------------------------------------------
  // PERSISTANCE LOCALE DU COMPTAGE
  // ---------------------------------------------------------------------------
  // Le précomptage des espèces, la saisie des montants déclarés par moyen de
  // paiement et les notes sont sauvegardés dans localStorage, scopés à
  // (store_id, business_date). Cela permet à l'utilisateur de quitter la page,
  // d'aller faire autre chose (ex : remise en banque, retour produit), et de
  // retrouver son comptage tel quel au retour — jusqu'à la clôture effective
  // qui purge la clé.
  const storageKey = storeId && date ? `webpos_closure_draft:${storeId}:${date}` : null;

  // Référence : indique si la restauration depuis localStorage est terminée.
  // Tant qu'elle ne l'est pas, on ne sauvegarde pas → évite la race
  // condition qui effaçait l'enregistrement à la première render.
  const restorePhaseRef = useRef<Record<string, boolean>>({});

  // Restaure depuis localStorage à chaque changement (store, date).
  // Si la journée est DÉJÀ clôturée (sealed), on n'ouvre PAS l'historique :
  // on part d'un brouillon vide et on purge l'éventuel localStorage —
  // une journée scellée ne se re-clôture pas.
  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return;
    const alreadyClosedToday = preview?.sealed != null;
    if (alreadyClosedToday) {
      setDenomCount({}); setDeclared({}); setNotes(''); setTickedByMethod({});
      try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
      restorePhaseRef.current[storageKey] = true;
      return;
    }
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const draft = JSON.parse(raw) as {
          denom?: Record<string, number>;
          declared?: Record<string, string>;
          notes?: string;
          ticked?: Record<string, string[]>;
        };
        setDenomCount(draft.denom ?? {});
        setDeclared(draft.declared ?? {});
        setNotes(draft.notes ?? '');
        setTickedByMethod(
          Object.fromEntries(
            Object.entries(draft.ticked ?? {}).map(([method, ids]) => [method, new Set(ids)]),
          ),
        );
      } else {
        setDenomCount({}); setDeclared({}); setNotes(''); setTickedByMethod({});
      }
    } catch { /* ignore */ }
    restorePhaseRef.current[storageKey] = true;
  }, [storageKey, preview?.sealed]);

  // Sauvegarde à chaque modification — UNIQUEMENT après que la
  // restauration a été tentée pour cette clé. Sinon on écrasait
  // le brouillon à la première render (état initial vide).
  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return;
    if (!restorePhaseRef.current[storageKey]) return;
    const hasTicked = Object.values(tickedByMethod).some((s) => s.size > 0);
    const hasContent =
      Object.values(denomCount).some((v) => v > 0)
      || Object.values(declared).some((v) => v && v !== '')
      || notes.trim() !== ''
      || hasTicked;
    if (!hasContent) {
      // Comportement : on NE supprime PAS la clé tant que la clôture
      // n'a pas eu lieu — l'utilisateur veut conserver son comptage
      // même si tout est temporairement à 0 (typo, effacement…).
      return;
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        denom: denomCount,
        declared,
        notes,
        ticked: Object.fromEntries(
          Object.entries(tickedByMethod).map(([method, ids]) => [method, Array.from(ids)]),
        ),
      }));
    } catch { /* ignore */ }
  }, [storageKey, denomCount, declared, notes, tickedByMethod]);

  const registersForStore = useMemo(
    () => registers.filter((r) => r.store_id === storeId),
    [registers, storeId],
  );
  const [registerId, setRegisterId] = useState<string>('');
  useEffect(() => { setRegisterId(registersForStore[0]?.id ?? ''); }, [registersForStore]);

  // Chargement robuste : état de chargement explicite + gestion d'erreur avec
  // ré-essai (évite de rester bloqué sur « Chargement… » si le 1er appel
  // échoue/traîne — d'où le « il faut recliquer pour que ça s'affiche »).
  const loadPreview = useCallback(async () => {
    if (!storeId || !date) { setLoadingPreview(false); return; }
    setLoadingPreview(true); setError(null);
    try {
      const r = await fetch(`/api/closures/daily/preview?store_id=${storeId}&date=${date}`, { cache: 'no-store' });
      if (r.ok) setPreview(await r.json());
      else setError('Impossible de charger la clôture. Réessaie.');
    } catch {
      setError('Impossible de charger la clôture (réseau). Réessaie.');
    } finally {
      setLoadingPreview(false);
    }
  }, [storeId, date]);
  // On saute le 1er fetch client si l'aperçu vient déjà du serveur (même
  // boutique/date) — la page est déjà peinte. On refetch ensuite normalement
  // si la boutique/date change ou après un scellement/une remise.
  const skipFirstLoad = useRef(!!initialPreview);
  useEffect(() => {
    setSealedResult(null);
    if (skipFirstLoad.current) { skipFirstLoad.current = false; return; }
    void loadPreview();
  }, [loadPreview]);

  const countedCash = useMemo(() => {
    let total = 0;
    for (const d of DENOMINATIONS) {
      total += (denomCount[String(d.value)] ?? 0) * d.value;
    }
    return Number(total.toFixed(2));
  }, [denomCount]);

  const expectedCash = preview?.cash_breakdown.expected ?? 0;
  // Écart = compté − attendu, TOUJOURS. Tant qu'on n'a rien compté (0), l'écart
  // affiche donc −(montant attendu) : on « doit » encore compter cette somme.
  const cashVariance = Number((countedCash - expectedCash).toFixed(2));

  // Une fois la journée scellée, le comptage local est purgé (countedCash = 0)
  // pendant que l'attendu reste calculé : l'écart affiché deviendrait
  // −(attendu), un faux écart. Après scellement, on affiche donc les montants
  // FIGÉS à la clôture (comptés / attendu / écart réels renvoyés par l'aperçu).
  const sealedCash = preview?.sealed ?? null;
  const isSealedView = sealedCash != null;
  const displayExpected = isSealedView && sealedCash.cash_expected != null
    ? sealedCash.cash_expected : expectedCash;
  const displayCounted = isSealedView && sealedCash.cash_counted != null
    ? sealedCash.cash_counted : countedCash;
  const displayVariance = isSealedView && sealedCash.cash_variance != null
    ? sealedCash.cash_variance : cashVariance;

  // --- Détection des ÉCARTS (erreurs de caisse) ---
  // Espèces : écart uniquement si l'on a compté quelque chose et que ça ne
  // correspond pas. Autres règlements : écart si la saisie ≠ total système.
  const hasCashDiscrepancy = countedCash > 0 && cashVariance !== 0;
  const paymentVariances = useMemo(() => {
    if (!preview) return [] as { method: string; variance: number }[];
    return preview.payments
      .filter((p) => RECONCILED_METHODS.has(p.method) && p.method !== 'cash')
      .map((p) => {
        const dv = declared[p.method];
        const n = Number(dv);
        if (dv == null || dv === '' || !Number.isFinite(n)) return null;
        const variance = Number((n - p.total).toFixed(2));
        return variance !== 0 ? { method: p.method, variance } : null;
      })
      .filter((x): x is { method: string; variance: number } => x != null);
  }, [preview, declared]);
  const hasAnyDiscrepancy = hasCashDiscrepancy || paymentVariances.length > 0;

  // Affichage de l'« erreur de caisse » : tant que le comptage des espèces n'est
  // pas complet (compté < attendu), l'écart négatif n'est qu'un « reste à
  // compter », pas une erreur — on ne l'affiche donc pas en haut de l'écran.
  // Le contrôle au moment du scellement, lui, reste sur l'écart réel.
  const cashCountComplete = countedCash >= expectedCash;
  const showCashDiscrepancy = hasCashDiscrepancy && cashCountComplete;
  const showDiscrepancyBanner = showCashDiscrepancy || paymentVariances.length > 0;

  /**
   * Tous les modes de paiement sont-ils validés ? La clôture n'est possible
   * qu'à cette condition : on ne scelle pas une journée dont un règlement n'a
   * pas été pointé.
   *
   * Non-espèces : une saisie réelle a été renseignée (le bouton « Valider le
   * montant attendu » la remplit d'un clic). Espèces : le tiroir a été compté,
   * sauf s'il n'y avait pas d'espèces à compter.
   */
  const allPaymentsValidated = useMemo(() => {
    if (!preview) return false;
    const nonCashOk = preview.payments
      .filter((p) => RECONCILED_METHODS.has(p.method) && p.method !== 'cash')
      .every((p) => {
        const dv = declared[p.method];
        return dv != null && dv !== '' && Number.isFinite(Number(dv));
      });
    const hasCashLine = preview.payments.some((p) => p.method === 'cash' && p.total > 0);
    const cashOk = !hasCashLine || countedCash > 0;
    return nonCashOk && cashOk;
  }, [preview, declared, countedCash]);

  // Comptage tactile : 1 clic sur une tuile = +1 ; appui long = saisir le
  // nombre exact (évite de cliquer 50 fois pour 50 pièces).
  const lpTimer = useRef<number | null>(null);
  const lpFired = useRef(false);
  function bump(value: number, delta: number) {
    setDenomCount((c) => {
      const cur = c[String(value)] ?? 0;
      return { ...c, [String(value)]: Math.max(0, cur + delta) };
    });
  }
  function pressStart(value: number, label: string) {
    if (alreadySealed) return;
    lpFired.current = false;
    lpTimer.current = window.setTimeout(() => {
      lpFired.current = true;
      const cur = denomCount[String(value)] ?? 0;
      void promptThemed({
        title: `Nombre de ${label}`,
        message: 'Saisis la quantité présente dans le tiroir.',
        defaultValue: cur ? String(cur) : '',
        placeholder: '0',
      }).then((v) => {
        if (v == null) return;
        const n = Math.max(0, Math.floor(Number(v.replace(',', '.')) || 0));
        setDenomCount((c) => ({ ...c, [String(value)]: n }));
      });
    }, 450);
  }
  function pressEnd(value: number) {
    if (lpTimer.current) { clearTimeout(lpTimer.current); lpTimer.current = null; }
    if (!lpFired.current && !alreadySealed) bump(value, 1);
  }
  function pressCancel() {
    if (lpTimer.current) { clearTimeout(lpTimer.current); lpTimer.current = null; }
  }

  async function seal() {
    if (!preview) return;
    // Erreur de caisse : on prévient AVANT de sceller (irréversible).
    if (hasAnyDiscrepancy) {
      const parts: string[] = [];
      if (hasCashDiscrepancy) parts.push(`espèces ${cashVariance >= 0 ? '+' : ''}${formatEUR(cashVariance)}`);
      for (const pv of paymentVariances) {
        parts.push(`${PAYMENT_LABELS[pv.method] ?? pv.method} ${pv.variance >= 0 ? '+' : ''}${formatEUR(pv.variance)}`);
      }
      const ok = await confirmThemed({
        title: '⚠ Attention — erreur de caisse',
        message: `Un écart a été détecté : ${parts.join(' · ')}.\n\nFermer ma caisse quand même ? La fermeture est définitive.`,
      });
      if (!ok) return;
    }
    setSealing(true); setError(null);
    const declaredPayments: Record<string, number> = {};
    for (const [k, v] of Object.entries(declared)) {
      const n = Number(v);
      if (Number.isFinite(n)) declaredPayments[k] = n;
    }
    const denominations: Record<string, number> = {};
    for (const [k, v] of Object.entries(denomCount)) {
      if (v > 0) denominations[k] = v;
    }
    const body: Record<string, unknown> = {
      store_id: storeId,
      business_date: date,
    };
    if (countedCash > 0) body.counted_cash = countedCash;
    if (Object.keys(declaredPayments).length > 0) body.declared_payments = declaredPayments;
    if (Object.keys(denominations).length > 0) body.denomination_count = denominations;
    if (notes.trim()) body.notes = notes.trim();

    const r = await fetch('/api/closures/daily', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    setSealing(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setError(j.error ?? 'Erreur de scellement');
      return;
    }
    const j = await r.json();
    setSealedResult({ id: j.daily_closure_id, fiscal_hash: j.fiscal_hash });
    // Clôture effective → purge le brouillon local.
    if (storageKey && typeof window !== 'undefined') {
      try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
    }
    // Repli PDF quand le Z / le prélèvement automatique n'a pas d'imprimante
    // CloudPRNT (ex. boutique en imprimante IP native, qui n'a pas de chemin
    // natif direct pour ces deux tickets) : ouverture directe du PDF, comme
    // pour printZ() ci-dessus et les cartes cadeaux — l'app native (build
    // confirmé à jour, HelloPosNativePrintScript.swift) intercepte ce
    // window.open() et imprime réellement sur l'imprimante IP de LA boutique
    // concernée (jamais via CloudPRNT, qui aurait pu router vers une autre
    // boutique — voir le correctif d'isolation des réglages par boutique).
    if (j.z_needs_fallback) {
      try { window.open(`/api/closures/${j.daily_closure_id}/z-pdf`, '_blank'); } catch { /* ignore */ }
    }
    if (j.withdrawal_needs_fallback) {
      try { window.open(`/api/closures/${j.daily_closure_id}/withdrawal-pdf`, '_blank'); } catch { /* ignore */ }
    }
    await loadPreview();
  }

  async function openDrawer() {
    if (!registerId) {
      setDrawerToast('Aucune caisse active.');
      return;
    }
    const r = await fetch('/api/cash-sessions/open-drawer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ register_id: registerId, reason: 'Ouverture manuelle depuis clôture' }),
    });
    if (r.ok) {
      setDrawerToast('Tiroir ouvert · action tracée dans l\'audit');
      setTimeout(() => setDrawerToast(null), 2500);
    }
  }

  if (!stores.length) {
    return (
      <div className="p-8">
        <EmptyState icon="◐" title="Aucune boutique configurée" />
      </div>
    );
  }

  const alreadySealed = preview?.sealed != null;

  // Écran de VALIDATION de la fermeture : dès que la journée est scellée, on
  // remplace la page de comptage par une confirmation claire. « Imprimer le
  // récapitulatif » imprime le Z (même action que le bouton Z). Le reste de la
  // logique de clôture est inchangé.
  if (preview && preview.sealed) {
    const sealed = preview.sealed;
    const dateStr = `${new Date(sealed.sealed_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })} à ${new Date(sealed.sealed_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
    const storeName = stores.find((s) => s.id === storeId)?.name ?? '—';
    // Espèces encaissées (ventes) + réglées en compte en espèces — sinon ce
    // montant exclut les comptes clients soldés en espèces (voir cash_in,
    // qui lui les inclut déjà par construction).
    const cashTotal = preview.cash_breakdown.cash_sales + preview.cash_breakdown.cash_in;
    const cardPayment = preview.payments.find((p) => p.method === 'card');
    const cardTotal = cardPayment?.total ?? 0;
    const cardCount = cardPayment?.count ?? 0;
    const recap: Array<{ icon: RecapIconName; label: string; value: string }> = [
      { icon: 'calendar', label: 'Date de clôture', value: dateStr },
      { icon: 'store', label: 'Caisse', value: storeName },
      { icon: 'user', label: 'Utilisateur', value: userName ?? '—' },
      { icon: 'chart', label: 'Total des ventes', value: formatEUR(preview.totals.ttc) },
      { icon: 'cash', label: 'Montant en espèces', value: formatEUR(cashTotal) },
      { icon: 'card', label: 'Montant par carte', value: `${formatEUR(cardTotal)} (${cardCount} CB)` },
      { icon: 'receipt', label: 'Nombre de transactions', value: String(preview.totals.sales) },
      { icon: 'deposit', label: 'Prélèvement', value: formatEUR(preview.cash_breakdown.remise_banque) },
    ];

    return (
      <div className="min-h-full overflow-auto px-4 py-8 md:py-12">
        <div className="relative mx-auto w-full max-w-2xl text-center">

          {/* Illustration de clôture réussie */}
<div className="mx-auto mb-6 flex justify-center">
  <img
    src="/projet/caisse-cloturee.png"
    alt="Caisse clôturée avec succès"
    className="h-auto w-[70px] object-contain"
  />
</div>

          <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-ink">Caisse clôturée avec succès !</h1>
          <p className="mt-3 text-base text-ink-soft leading-snug">
            La clôture de caisse a bien été enregistrée.<br />
            Toutes les opérations ont été prises en compte.
          </p>

          {/* Récapitulatif */}
          <div className="mt-8 rounded-2xl p-5 md:p-6 text-left" style={{ backgroundColor: 'color-mix(in srgb, var(--primary) 7%, var(--surface))' }}>
            <ul className="divide-y divide-border">
              {recap.map((r) => (
                <li key={r.label} className="flex items-center gap-3 py-3">
                  <span className="text-ink-soft shrink-0"><RecapIcon name={r.icon} /></span>
                  <span className="text-sm text-ink-soft">{r.label}</span>
                  <span className="ml-auto text-sm font-semibold tabular-nums text-ink text-right">{r.value}</span>
                </li>
              ))}
            </ul>
          </div>

          <p className="mt-6 text-sm text-ink-soft">
            Vous pouvez désormais fermer votre session.
          </p>

          {zToast && <div className="mt-4 rounded-xl bg-success/10 px-3 py-2 text-sm text-success">{zToast}</div>}
          {error && <div className="mt-4 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</div>}

          <div className="mt-6 flex flex-col sm:flex-row items-stretch justify-center gap-3">
            {showZPrintButton && (
              <button
                onClick={() => void printZ(sealed.id)}
                className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl border border-border bg-white text-ink font-medium hover:bg-gray-50"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 9V3h12v6" /><rect x="4" y="9" width="16" height="7" rx="1.5" /><path d="M7 16h10v5H7z" />
                </svg>
                Imprimer le ticket Z
              </button>
            )}
            <button
              onClick={() => void closeSession()}
              className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-xl text-white font-semibold hover:opacity-90"
              style={{ backgroundColor: 'var(--primary)' }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" />
              </svg>
              Fermer ma session
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 md:p-8 flex flex-col gap-3 md:h-full md:overflow-hidden">
      {/* Header : titre + boutons à droite sur la même ligne */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Fermeture de caisse</h1>
          {alreadySealed && (
            <Badge tone="success">
              Scellée le {new Date(preview!.sealed!.sealed_at).toLocaleString('fr-FR')}
            </Badge>
          )}
          {!alreadySealed && preview?.reopened && (
            <Badge tone="warning">
              Journée rouverte — nouvelle clôture (période depuis la précédente)
            </Badge>
          )}
        </div>
        {/* Toutes les actions de la journée sont réunies ici : ouvrir le tiroir,
            remise en banque et la clôture elle-même (action finale, en rouge). */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button onClick={() => void openDrawer()} disabled={!registerId}
                  className="btn-soft h-10 px-3.5 text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
                  title="Ouvrir le tiroir-caisse">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="8" width="18" height="11" rx="1.5" /><path d="M3 12.5h18" /><path d="M10.5 15.5h3" />
            </svg>
            Ouvrir le tiroir
          </button>
          <button onClick={() => setShowDeposit(true)} disabled={!registerId || alreadySealed}
                  className="btn-soft h-10 px-3.5 text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
                  title="Enregistrer un prélèvement d'espèces (dépôt en banque, retrait…)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 21h18" /><path d="M5 21V10" /><path d="M19 21V10" /><path d="M12 3 3.5 8h17L12 3Z" /><path d="M9 21v-7h6v7" />
            </svg>
            Prélèvement
          </button>
          {alreadySealed ? (
            <>
              {preview?.sealed && (
                <button onClick={() => void printZ(preview.sealed!.id)}
                        className="btn-soft h-10 px-3.5 text-sm font-medium inline-flex items-center gap-2">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 9V3h12v6" /><rect x="4" y="9" width="16" height="7" rx="1.5" /><path d="M7 16h10v5H7z" />
                  </svg>
                  Imprimer le Z
                </button>
              )}
              <a href="/caisse" className="btn-primary h-10 px-3.5 text-sm inline-flex items-center gap-2"
                 title="Reprendre les ventes en ouvrant une nouvelle session caisse">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></svg>
                Réouvrir la journée
              </a>
            </>
          ) : (
            <button
              onClick={() => void seal()}
              disabled={!preview || sealing || (preview.held_count ?? 0) > 0 || !allPaymentsValidated}
              className="btn h-10 px-4 text-sm font-semibold bg-danger text-white hover:bg-danger/90 disabled:opacity-50"
              title={(preview?.held_count ?? 0) > 0
                ? 'Des paniers sont en attente : finissez-les avant de clôturer'
                : !allPaymentsValidated
                  ? 'Validez tous les modes de paiement (et comptez les espèces) avant de clôturer'
                  : 'Fermer définitivement ma caisse'}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="4" y="10" width="16" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" />
              </svg>
              {sealing ? 'Fermeture…' : showDiscrepancyBanner ? 'Fermer malgré l’écart' : 'Fermer ma caisse'}
            </button>
          )}
        </div>
      </div>

      {drawerToast && (
        <div className="rounded-xl bg-success/10 px-3 py-1.5 text-xs text-success">{drawerToast}</div>
      )}

      {!preview ? (
        loadingPreview ? (
          <div className="flex items-center gap-2 text-ink-soft text-sm py-6">
            <svg className="animate-spin" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.6" strokeLinecap="round" /></svg>
            Chargement de la clôture…
          </div>
        ) : (
          <div className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger flex items-center justify-between gap-3">
            <span>{error ?? 'La clôture n\'a pas pu être chargée.'}</span>
            <button onClick={() => void loadPreview()} className="btn-primary text-sm">Réessayer</button>
          </div>
        )
      ) : (
        <>
          {alreadySealed && (
            <div className="rounded-xl bg-success/10 px-3 py-2 text-sm text-success">
              ✓ La journée a déjà été clôturée le {new Date(preview!.sealed!.sealed_at).toLocaleString('fr-FR')}.
            </div>
          )}

          {/* Bandeaux d'alerte et retours d'action : conditionnels, ils ne
              prennent de la hauteur que lorsqu'il y a réellement quelque chose
              à signaler — la section espèces garde sinon toute la place. */}
          {!alreadySealed && (preview.held_count ?? 0) > 0 && (
            <div className="rounded-xl bg-warning/10 px-3 py-2 text-xs text-warning shrink-0">
              ⚠ {preview.held_count} panier{preview.held_count > 1 ? 's' : ''} en attente — finissez-les ou videz-les avant de clôturer.
            </div>
          )}
          {!alreadySealed && showDiscrepancyBanner && (
            <div className="rounded-xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger font-medium flex flex-wrap items-center gap-x-2 gap-y-0.5 shrink-0">
              <span>⚠ Erreur de caisse :</span>
              {showCashDiscrepancy && (
                <span>espèces {cashVariance >= 0 ? '+' : ''}{formatEUR(cashVariance)}</span>
              )}
              {paymentVariances.map((pv) => (
                <span key={pv.method}>· {PAYMENT_LABELS[pv.method] ?? pv.method} {pv.variance >= 0 ? '+' : ''}{formatEUR(pv.variance)}</span>
              ))}
            </div>
          )}
          {error && <div className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger shrink-0">{error}</div>}
          {zToast && <div className="rounded-xl bg-success/10 px-3 py-2 text-sm text-success shrink-0">{zToast}</div>}
          {sealedResult && (
            <div className="rounded-xl bg-success/10 px-4 py-2.5 text-sm text-success flex items-center justify-between gap-3 shrink-0">
              <span>✓ Journée clôturée.</span>
              {showZPrintButton && (
                <button onClick={() => void printZ(sealedResult.id)} className="btn-primary text-sm">
                  Imprimer le Z
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 flex-1 min-h-0 overflow-hidden">
            {/* Colonne 1 : paiements + TVA + mouvements */}
            <div className="space-y-3 overflow-auto min-h-0">
              <section className="card p-4">
                <h3 className="font-semibold">Réconciliation des paiements</h3>
                <p className="mt-1 text-sm text-ink-soft">
                  Saisissez ce que vous avez réellement reçu pour faire apparaître les écarts.
                </p>
                <div className="mt-4 space-y-2">
                  {preview.payments.filter((p) => RECONCILED_METHODS.has(p.method)).length === 0 ? (
                    <p className="text-sm text-ink-soft">Aucun paiement enregistré pour cette date.</p>
                  ) : preview.payments.filter((p) => RECONCILED_METHODS.has(p.method)).map((p) => {
                    // Pour les espèces : p.total ne compte que les VENTES (les
                    // comptes clients soldés en espèces sont volontairement
                    // exclus de `payments`, pour ne pas les compter deux fois
                    // avec cash_in — voir SETTLEMENT_PAYMENTS_UNION_SQL). Pour
                    // l'affichage ici, on les réintègre : le tiroir, lui, les
                    // contient bel et bien.
                    const isCash = p.method === 'cash';
                    const settled = preview.cash_breakdown.cash_in;
                    const systemTotal = isCash ? p.total + settled : p.total;
                    const declaredVal = declared[p.method] ?? '';
                    const declaredNum = Number(declaredVal);
                    const hasDeclared = declaredVal !== '' && Number.isFinite(declaredNum);
                    const variance = hasDeclared ? Number((declaredNum - systemTotal).toFixed(2)) : null;
                    const tickedForMethod = tickedByMethod[p.method]?.size ?? 0;
                    return (
                      <div key={p.method} className="rounded-xl border border-border p-3">
                        <button
                          type="button"
                          onClick={() => setDrillMethod(p.method)}
                          className="flex w-full items-center justify-between gap-2 text-left rounded-lg -m-1 p-1 hover:bg-gray-50"
                          title="Voir le détail des transactions, pour pointer 1 à 1"
                        >
                          <span className="flex items-center gap-2">
                            <Badge tone="soft">{PAYMENT_LABELS[p.method] ?? p.method}</Badge>
                            {tickedForMethod > 0 && (
                              <span className="text-xs text-ink-soft">{tickedForMethod}/{p.count} pointé{tickedForMethod > 1 ? 's' : ''}</span>
                            )}
                          </span>
                          <span className="text-sm">
                            <span className="text-ink-soft">Système : </span>
                            <span className="font-medium">{formatEUR(systemTotal)}</span>
                            <span className="text-ink-soft"> ({p.count} transaction{p.count > 1 ? 's' : ''}{isCash && settled > 0 ? `, dont ${formatEUR(settled)} de comptes clients soldés` : ''})</span>
                            <span className="ml-1.5 text-ink-soft">›</span>
                          </span>
                        </button>
                        {p.method !== 'cash' && (
                          <>
                            <div className="mt-2 flex items-center gap-2">
                              <label className="text-xs text-ink-soft w-24 shrink-0">Saisie réelle</label>
                              <input
                                type="number" step="0.01" min={0}
                                placeholder="0,00"
                                className="input h-9 flex-1"
                                value={declaredVal}
                                onChange={(e) => setDeclared({ ...declared, [p.method]: e.target.value })}
                                disabled={alreadySealed}
                              />
                              {variance !== null && (
                                <span className={`text-xs whitespace-nowrap font-medium ${
                                  variance === 0 ? 'text-success' : 'text-warning'}`}>
                                  Écart {variance >= 0 ? '+' : ''}{formatEUR(variance)}
                                </span>
                              )}
                            </div>
                            {/* Toggle "Montant conforme" — clic = saisie = total système */}
                            <button
                              type="button"
                              disabled={alreadySealed}
                              onClick={() => setDeclared({
                                ...declared,
                                [p.method]: variance === 0
                                  ? ''
                                  : String(p.total.toFixed(2)),
                              })}
                              className={`mt-2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium border transition-colors ${
                                variance === 0
                                  ? 'bg-success/10 text-success border-success/30'
                                  : 'bg-white text-ink-soft border-border hover:border-gray-300'
                              }`}
                            >
                              {variance === 0
                                ? <>✓ Montant conforme (cliquer pour réinitialiser)</>
                                : <>Valider le montant attendu : {formatEUR(p.total)}</>}
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              {preview.movements.length > 0 && (
                <section className="card p-5">
                  <h3 className="font-semibold">Mouvements caisse du jour</h3>
                  <ul className="mt-3 space-y-1 text-sm">
                    {preview.movements.map((m) => (
                      <li key={m.id} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 last:border-0">
                        <div className="flex items-center gap-2">
                          <Badge tone={m.movement_type === 'in' ? 'success' : 'warning'}>
                            {m.movement_type === 'in' ? 'Entrée' : 'Sortie'}
                          </Badge>
                          <span>{m.reason}</span>
                        </div>
                        <span className={`font-medium ${m.movement_type === 'in' ? 'text-success' : 'text-danger'}`}>
                          {m.movement_type === 'in' ? '+' : '-'}{formatEUR(m.amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {/* Notes : dans la colonne de gauche (demi-écran) et non plus en
                  bandeau pleine largeur, pour laisser toute la hauteur au
                  comptage des espèces. */}
              <section className="card p-4">
                <label className="block">
                  <span className="text-sm font-semibold">Notes</span>
                  <textarea
                    className="input mt-2 h-16"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Commentaire, écart justifié, événement particulier…"
                    disabled={alreadySealed}
                  />
                </label>
              </section>
            </div>

            {/* Colonne 2 : comptage espèces — pleine hauteur, résumé toujours visible */}
            <section className="card p-4 flex flex-col min-h-0">
              <div className="shrink-0">
                <h3 className="font-semibold">Comptage des espèces</h3>
                <p className="mt-0.5 text-xs text-ink-soft">
                  Touche une valeur = <strong>+1</strong>. Appui long = saisir le nombre exact.
                </p>
              </div>
              {/* Grille : seule zone qui peut défiler sur petit écran. Tuiles
                  FINES à hauteur bornée (pas d'étirement 1fr, qui les rendait
                  trop hautes et débordantes selon l'appareil) ; la zone défile
                  si tout ne tient pas. Padding intérieur : la pastille ✕ déborde
                  (-top-2 / -right-2) et serait rognée sans cette marge. */}
              <div className="mt-1 flex-1 min-h-0 overflow-auto p-2">
                <div
                  className="grid gap-2 grid-cols-3 sm:grid-cols-4 2xl:grid-cols-5"
                  style={{ gridAutoRows: 'clamp(3.65rem, 8.5vh, 5.25rem)' }}
                >
                  {DENOMINATIONS.map((d) => {
                    const qty = denomCount[String(d.value)] ?? 0;
                    return (
                      <button
                        key={d.value}
                        type="button"
                        disabled={alreadySealed}
                        onPointerDown={() => pressStart(d.value, d.label)}
                        onPointerUp={() => pressEnd(d.value)}
                        onPointerLeave={pressCancel}
                        onContextMenu={(e) => e.preventDefault()}
                        className={`relative rounded-lg border px-2 flex items-center justify-center select-none touch-none transition-colors disabled:opacity-50 ${
                          qty > 0 ? 'border-[color:var(--primary)] bg-primary-soft/40' : 'border-border hover:bg-gray-50'
                        }`}
                      >
                        {/* Valeur au centre ; nombre compté dans une bulle jaune,
                            coin bas droit. */}
                        <span className="font-semibold tabular-nums leading-none"
                              style={{ fontSize: 'clamp(0.85rem, 2vh, 1.1rem)' }}>{d.label}</span>
                        {qty > 0 && (
                          <span className="absolute bottom-1 right-1 grid place-items-center min-w-[1.4rem] h-5 px-1.5 rounded-full font-bold tabular-nums leading-none shadow-sm bg-[color:var(--primary-soft)] text-[color:var(--primary-deep)]"
                                style={{ fontSize: 'clamp(0.8rem, 1.9vh, 1.1rem)' }}>{qty}</span>
                        )}
                        {qty > 0 && !alreadySealed && (
                          <span
                            role="button"
                            aria-label="Supprimer ce comptage"
                            title="Supprimer ce comptage"
                            onPointerDown={(e) => { e.stopPropagation(); }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDenomCount((c) => { const n = { ...c }; delete n[String(d.value)]; return n; });
                            }}
                            className="absolute -top-2 -right-2 grid h-5 w-5 place-items-center rounded-full bg-danger text-white text-[10px] font-bold leading-none shadow-sm hover:opacity-90"
                          >
                            ✕
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Résumé — toujours visible (attendu / compté / écart / reste) */}
              <div className="shrink-0 mt-3 rounded-xl bg-gray-50 p-3">
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-ink-soft tabular-nums">
                  <span>Fonds {formatEUR(preview.cash_breakdown.opening_floats)}</span>
                  <span>+ Ventes {formatEUR(preview.cash_breakdown.cash_sales)}</span>
                  {preview.cash_breakdown.cash_in > 0 && <span>+ Entrées {formatEUR(preview.cash_breakdown.cash_in)}</span>}
                  {preview.cash_breakdown.bank_deposits > 0 && (
                    <span className="text-warning">− Banque {formatEUR(preview.cash_breakdown.bank_deposits)}</span>
                  )}
                  {/* Sorties hors banque : remboursements, annulations, prélèvements.
                      Sans cette ligne, le total attendu semblait sorti de nulle part. */}
                  {preview.cash_breakdown.cash_out - preview.cash_breakdown.bank_deposits > 0 && (
                    <span className="text-warning">
                      − Sorties {formatEUR(preview.cash_breakdown.cash_out - preview.cash_breakdown.bank_deposits)}
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex justify-between text-sm">
                  <span className="text-ink-soft">Espèces attendues</span>
                  <span className="font-medium tabular-nums">{formatEUR(displayExpected)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-ink-soft">Espèces comptées</span>
                  <span className="font-medium tabular-nums">{formatEUR(displayCounted)}</span>
                </div>
                <div className="mt-1.5 pt-1.5 border-t border-border/70 flex items-baseline justify-between">
                  <span className="font-semibold">Écart de caisse</span>
                  <span className={`text-2xl font-bold tabular-nums ${
                    displayVariance === 0 ? 'text-success' :
                    displayVariance > 0 ? 'text-warning' : 'text-danger'}`}>
                    {displayVariance >= 0 ? '+' : ''}{formatEUR(displayVariance)}
                  </span>
                </div>
                {!isSealedView && expectedCash > 0 && countedCash < expectedCash && (
                  <div className="mt-0.5 text-xs text-danger text-right">
                    Reste {formatEUR(expectedCash - countedCash)} à compter
                  </div>
                )}
              </div>
            </section>
          </div>

        </>
      )}

      {showDeposit && (
        <BankDepositModal
          registerId={registerId}
          maxAmount={Math.max(0, preview?.cash_breakdown.expected ?? 0)}
          onClose={() => setShowDeposit(false)}
          onSaved={() => { setShowDeposit(false); void loadPreview(); }}
        />
      )}

      {drillMethod && (() => {
        const p = preview?.payments.find((x) => x.method === drillMethod);
        if (!p) return null;
        return (
          <PaymentDrilldownModal
            storeId={storeId} date={date} method={drillMethod}
            methodTotal={p.total} methodCount={p.count}
            ticked={tickedByMethod[drillMethod] ?? new Set()}
            onToggleTicked={(id) => toggleTicked(drillMethod, id)}
            onClose={() => setDrillMethod(null)}
          />
        );
      })()}
    </div>
  );
}

type RecapIconName = 'calendar' | 'store' | 'user' | 'chart' | 'cash' | 'card' | 'receipt' | 'deposit';

/** Icônes fines (contour) de l'écran de validation de fermeture. */
function RecapIcon({ name }: { name: RecapIconName }) {
  const paths: Record<RecapIconName, ReactNode> = {
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 9h18M8 3v4M16 3v4" /></>,
    store: <><path d="M3 9l1.5-4h15L21 9" /><path d="M4 9v11h16V9" /><path d="M9 20v-6h6v6" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 20c0-4 3.6-6 8-6s8 2 8 6" /></>,
    chart: <><path d="M3 20h18" /><path d="M6 20v-6M12 20V6M18 20v-9" /></>,
    cash: <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 9v6M18 9v6" /></>,
    card: <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20M6 15h4" /></>,
    receipt: <><rect x="5" y="3" width="14" height="18" rx="1.5" /><path d="M9 8h6M9 12h6M9 16h4" /></>,
    deposit: <><path d="M3 10l9-6 9 6" /><path d="M5 10v9M19 10v9" /><path d="M3 19h18" /><path d="M9 19v-5h6v5" /></>,
  };
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
         strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}
