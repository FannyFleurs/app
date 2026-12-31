'use client';
import { confirmThemed } from '@/lib/ui/dialog';

import { useEffect, useRef, useState } from 'react';
import { generateEan13 } from '@/lib/services/ean';
import { round2 } from '@/lib/services/money';
import { getOrCreateDeviceId } from '@/lib/device';
import ProductHistory from './ProductHistory';
import ProductStock from './ProductStock';
import ProductSalesStats from './ProductSalesStats';
import ProductStockTile from './ProductStockTile';
import ProductMovement from './ProductMovement';
import LabelPrintModal from './LabelPrintModal';
import DateRangePicker from '@/components/DateRangePicker';

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y!, m! - 1, d! + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}
function frDateCourt(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

interface Product {
  id: string; name: string; short_description: string | null;
  sku: string | null; barcode: string | null;
  extra_barcodes?: string[] | null;
  sale_price_ttc: number; price_is_free: boolean; track_stock?: boolean;
  purchase_price_ht?: number | null;
  transport_cost_ht?: number | null;
  tax_rate_id: string; category_id: string | null;
  supplier_id?: string | null;
  discount_type?: 'percent' | 'amount' | null;
  discount_value?: number | null;
  discount_starts_at?: string | null;
  discount_ends_at?: string | null;
  visible_in_pos: boolean; is_active: boolean;
  is_seasonal: boolean; is_customizable: boolean;
  is_top_product?: boolean;
  no_discount?: boolean;
  color?: string | null;
  image_url?: string | null;
  store_ids?: string[];
}

// Palette de couleurs pré-définies pour les tuiles caisse — cohérente
// avec celle utilisée pour les catégories.
// Parse un montant saisi à la française (virgule ou point décimal).
function parseAmount(s: string): number {
  const n = Number(String(s).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Coefficient multiplicateur = prix de vente HT / coût (achat HT + transport
 * HT) — même formule que le « Coefficient » affiché dans l'encart Marge
 * estimée, pour que la saisie et l'affichage ne se contredisent jamais.
 */
function computeCoefFromPrices(purchaseHt: number, transportHt: number, saleTtc: number, taxRate: number): number {
  const cost = purchaseHt + transportHt;
  if (cost <= 0) return 0;
  const saleHt = saleTtc / (1 + taxRate / 100);
  return saleHt / cost;
}

/** Inverse : prix de vente TTC à partir du coefficient et du coût. */
function computeSaleTtcFromCoef(purchaseHt: number, transportHt: number, coef: number, taxRate: number): number {
  const cost = purchaseHt + transportHt;
  const saleHt = cost * coef;
  return saleHt * (1 + taxRate / 100);
}

const PRODUCT_COLORS = [
  { value: null,      label: 'Aucune' },
  { value: '#F4D7D7', label: 'Rose pâle' },
  { value: '#F8E0CC', label: 'Pêche' },
  { value: '#F6E6B8', label: 'Crème' },
  { value: '#D9E7C1', label: 'Vert clair' },
  { value: '#C7E5DD', label: 'Menthe' },
  { value: '#C6D8E8', label: 'Bleu ciel' },
  { value: '#DCD2E6', label: 'Lavande' },
  { value: '#F0CFD5', label: 'Vieux rose' },
  { value: '#E8E0D0', label: 'Beige' },
  { value: '#D6D6D6', label: 'Gris clair' },
];

export default function ProductFormModal({
  product, taxRates, categories, onClose, onSaved, inline = false, backOffice = false,
  prefillBarcode, posteStoreOverride,
}: {
  product: Product | null;
  taxRates: { id: string; code: string; rate: number; label: string; is_default: boolean }[];
  categories: { id: string; name: string; default_tax_rate_id?: string | null }[];
  onClose: () => void;
  onSaved: (savedId?: string) => void;
  /** true = panneau intégré (page Produits), false = modale superposée. */
  inline?: boolean;
  /** true = back-office : sélection multi-boutiques. Sinon l'article est
   *  rattaché automatiquement à la boutique de l'utilisateur. */
  backOffice?: boolean;
  /** Code-barres pré-rempli (ex : scan PDA d'un article inconnu). */
  prefillBarcode?: string;
  /** Boutique du poste forcée (PDA : l'appareil n'est pas une caisse). */
  posteStoreOverride?: string | null;
}) {
  const defaultTax = taxRates.find((t) => t.is_default) ?? taxRates[0];
  const [liveCategories, setLiveCategories] = useState(categories);
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);
  // Boutique du POSTE (caisse liée à cet appareil) : sert à scoper un nouvel
  // article à la boutique où il est créé, même pour un owner/admin — sinon il
  // serait « toutes boutiques » et apparaîtrait sur toutes les caisses.
  const [posteStoreId, setPosteStoreId] = useState<string | null>(posteStoreOverride ?? null);
  // Recharge la liste des catégories + fournisseurs + boutiques à l'ouverture.
  async function refetchCategories() {
    const r = await fetch('/api/categories');
    if (r.ok) setLiveCategories((await r.json()).categories);
  }
  async function refetchSuppliers() {
    const r = await fetch('/api/suppliers');
    if (r.ok) setSuppliers((await r.json()).suppliers);
  }
  useEffect(() => {
    void (async () => {
      const [rC, rSup, rS] = await Promise.all([
        fetch('/api/categories'),
        fetch('/api/suppliers'),
        fetch('/api/me'),
      ]);
      if (rC.ok) setLiveCategories((await rC.json()).categories);
      if (rSup.ok) setSuppliers((await rSup.json()).suppliers);
      if (rS.ok) setStores((await rS.json()).stores ?? []);
    })();
  }, []);
  // Hors back-office : détecte la boutique du poste (caisse liée à l'appareil).
  // Si une boutique est imposée (PDA), on l'utilise directement.
  useEffect(() => {
    if (backOffice || posteStoreOverride) return;
    void (async () => {
      try {
        const id = getOrCreateDeviceId();
        const r = await fetch(`/api/registers/mine?device_id=${encodeURIComponent(id)}`);
        if (r.ok) {
          const reg = (await r.json()).register as { store_id?: string } | null;
          if (reg?.store_id) setPosteStoreId(reg.store_id);
        }
      } catch { /* pas de poste lié : comportement par défaut */ }
    })();
  }, [backOffice]);
  // Coefficient initial (édition d'un article existant) : dérivé des prix
  // déjà enregistrés, même formule que le calcul live plus bas.
  const initialTaxRateId = product?.tax_rate_id ?? (defaultTax?.id ?? '');
  const initialTaxRate = taxRates.find((t) => t.id === initialTaxRateId)?.rate ?? 0;
  const initialCoef = computeCoefFromPrices(
    product?.purchase_price_ht ?? 0,
    product?.transport_cost_ht ?? 0,
    product?.sale_price_ttc ?? 0,
    initialTaxRate,
  );

  const [form, setForm] = useState({
    name: product?.name ?? '',
    short_description: product?.short_description ?? '',
    sku: product?.sku ?? '',
    barcode: product?.barcode ?? prefillBarcode ?? '',
    extra_barcodes: (product?.extra_barcodes ?? []) as string[],
    sale_price_ttc: product?.sale_price_ttc != null ? String(product.sale_price_ttc) : '',
    purchase_price_ht: product?.purchase_price_ht != null ? String(product.purchase_price_ht) : '',
    transport_cost_ht: product?.transport_cost_ht != null ? String(product.transport_cost_ht) : '',
    sale_coef: initialCoef > 0 ? String(round2(initialCoef)) : '',
    price_is_free: product?.price_is_free ?? false,
    // Par défaut activé pour un NOUVEL article (la plupart des articles d'un
    // commerce physique ont un stock à suivre) ; jamais modifié pour un
    // article existant, qui garde le choix déjà fait sur sa fiche — voir
    // migrations/0066 et 0103_track_stock_backfill.sql pour la correction
    // des articles créés avant ce changement de défaut.
    track_stock: product?.track_stock ?? !product,
    tax_rate_id: product?.tax_rate_id ?? (defaultTax?.id ?? ''),
    category_id: product?.category_id ?? '',
    supplier_id: product?.supplier_id ?? '',
    discount_type: (product?.discount_type ?? '') as '' | 'percent' | 'amount',
    // round2(Number(...)) : la colonne est numeric(12,4), renvoyée en CHAÎNE
    // par pg ("30.0000") — round2 attend un number, lui passer la chaîne
    // telle quelle fait une concaténation (`+` sur une chaîne), pas une
    // addition, d'où un Math.round(NaN). Sans ce correctif, le champ
    // affichait aussi ces zéros inutiles dès le rechargement de la fiche.
    discount_value: product?.discount_value != null ? String(round2(Number(product.discount_value))) : '',
    discount_starts_at: product?.discount_starts_at ?? '',
    discount_ends_at: product?.discount_ends_at ?? '',
    visible_in_pos: product?.visible_in_pos ?? true,
    is_active: product?.is_active ?? true,
    is_seasonal: product?.is_seasonal ?? false,
    is_customizable: product?.is_customizable ?? false,
    is_top_product: product?.is_top_product ?? false,
    no_discount: product?.no_discount ?? false,
    color: product?.color ?? null,
    store_ids: product?.store_ids ?? [],
    price_change_reason: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [tab, setTab] = useState<'details' | 'stock' | 'movement' | 'history'>('details');
  const [showLabel, setShowLabel] = useState(false);
  const [duplicateMode, setDuplicateMode] = useState(false);
  // Catégorie et fournisseur obligatoires uniquement À LA CRÉATION (limite les
  // erreurs de saisie sans bloquer la modification d'articles existants créés
  // avant cette règle).
  const isCreating = !product || duplicateMode;

  // Création rapide en ligne (catégorie / fournisseur inexistant).
  const [newCat, setNewCat] = useState<string | null>(null);   // null = fermé
  const [newSup, setNewSup] = useState<string | null>(null);
  const [inlineBusy, setInlineBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);

  // Remise liée à une opération commerciale (Soldes…) : si la remise en
  // cours provient d'un lot préparé via Opérations commerciales, on
  // retrouve ce lot pour proposer de réimprimer l'étiquette À BANDEAU (avec
  // le nom de l'opération) — distincte de l'étiquette classique imprimée
  // par ailleurs sur cette fiche. Jamais à la création (pas encore d'id).
  const [linkedBatch, setLinkedBatch] = useState<{
    id: string; op_name: string; starts_at: string; ends_at: string; printed: boolean; store_id: string;
  } | null>(null);
  // Imprimante CloudPRNT étiquettes de LA BOUTIQUE DE L'OPÉRATION (pas celle
  // du poste, absente en back-office) : si connue, l'impression est directe,
  // sinon repli sur l'ancien comportement (file d'attente à la caisse).
  const [promoCloudPrinter, setPromoCloudPrinter] = useState<string | null>(null);
  const [reprinting, setReprinting] = useState(false);
  const [reprintMsg, setReprintMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!product?.id) return;
    void (async () => {
      const r = await fetch(`/api/products/promo/history?product_id=${product.id}`);
      if (!r.ok) return;
      const j = await r.json().catch(() => null) as {
        batches?: { id: string; op_name: string; starts_at: string; ends_at: string; store_id: string;
          items: { product_id: string; printed: boolean }[] }[];
      } | null;
      // Le plus récent en premier (tri serveur) : c'est la dernière opération
      // ayant concerné cet article, qu'elle soit déjà imprimée ou non.
      const b = j?.batches?.[0];
      const item = b?.items.find((i) => i.product_id === product.id);
      if (!b || !item) { setLinkedBatch(null); return; }
      setLinkedBatch({ id: b.id, op_name: b.op_name, starts_at: b.starts_at, ends_at: b.ends_at, printed: item.printed, store_id: b.store_id });
      const rc = await fetch(`/api/cloudprnt/printers/label?store_id=${encodeURIComponent(b.store_id)}`);
      if (rc.ok) {
        const pc = (await rc.json().catch(() => null))?.printer as { label: string } | null;
        setPromoCloudPrinter(pc?.label ?? null);
      }
    })();
  }, [product?.id]);

  async function reprintPromoLabel() {
    if (!linkedBatch || !product?.id) return;
    setReprinting(true); setReprintMsg(null);
    const pct = parseAmount(form.discount_value);

    if (promoCloudPrinter) {
      // Impression directe : même imprimante/file que la page Étiquettes
      // (/api/cloudprnt/print-promo-labels), pour CET article seul.
      const resPrint = await fetch('/api/cloudprnt/print-promo-labels', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries: [{
            product: { name: form.name, barcode: form.barcode || null, sale_price_ttc: parseAmount(form.sale_price_ttc), discountPct: pct },
            qty: 1,
          }],
          store_id: linkedBatch.store_id,
          settings: {
            opName: linkedBatch.op_name,
            dateLabel: `Du ${frDateCourt(linkedBatch.starts_at).slice(0, 5)} au ${frDateCourt(linkedBatch.ends_at).slice(0, 5)}`,
            codeKind: 'qr',
          },
        }),
      });
      if (resPrint.ok) {
        const rMark = await fetch(`/api/products/promo/history/${linkedBatch.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ product_id: product.id, discount_pct: pct, mark_printed: true }),
        });
        if (rMark.ok) {
          setLinkedBatch({ ...linkedBatch, printed: true });
          setReprintMsg(`Étiquette "${linkedBatch.op_name}" imprimée directement sur « ${promoCloudPrinter} ».`);
          setReprinting(false);
          return;
        }
      }
      setReprintMsg("Échec de l'impression directe — réessayez, ou imprimez depuis la caisse (page Étiquettes).");
      setReprinting(false);
      return;
    }

    // Pas d'imprimante CloudPRNT connue pour cette boutique : repli sur le
    // comportement existant (file d'attente, à imprimer depuis la caisse).
    const r = await fetch(`/api/products/promo/history/${linkedBatch.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: product.id, discount_pct: pct }),
    });
    if (r.ok) {
      setLinkedBatch({ ...linkedBatch, printed: false });
      setReprintMsg(
        `Aucune imprimante CloudPRNT connue pour cette boutique — étiquette "${linkedBatch.op_name}" repassée en attente d'impression (période du ${frDateCourt(linkedBatch.starts_at)} au ${frDateCourt(linkedBatch.ends_at)}), à reprendre depuis la caisse, page Étiquettes.`,
      );
    } else {
      setReprintMsg('Échec de la demande de réimpression.');
    }
    setReprinting(false);
  }

  // Photo de l'article : capturée (appareil) ou existante. Enregistrée via
  // l'endpoint dédié après la sauvegarde (la data URL est trop grande pour le
  // POST /api/products). `photo` : data URL locale ; `existingPhoto` : URL déjà
  // stockée sur le produit.
  const [photo, setPhoto] = useState<string | null>(null);
  const [existingPhoto, setExistingPhoto] = useState<string | null>(product?.image_url ?? null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // À chaque ouverture de la fiche, repartir en haut.
  // En création, placer immédiatement le curseur dans le nom de l'article.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });

    if (!product) {
      requestAnimationFrame(() => {
        nameInputRef.current?.focus();
        nameInputRef.current?.select();
      });
    }
  }, [product]);

  /**
   * Archive l'article, ou le remet en service.
   *
   * Archivé, il quitte la caisse : plus de tuile, plus de résultat de
   * recherche, plus de scan. Il n'est pas supprimé pour autant — les ventes
   * passées y renvoient, et l'article se retrouve dans « Produits archivés »
   * (page Stock) d'où un clic le remet en rayon.
   *
   * Enregistré immédiatement, sans passer par « Enregistrer » : c'est une
   * décision à part, pas un champ de la fiche.
   */
  async function toggleArchive() {
    if (!product) return;
    const suivant = !form.is_active;   // true = on remet en service
    if (!suivant && !(await confirmThemed({
      title: `Archiver « ${product.name} »`,
      confirmLabel: 'Archiver',
      message: "L'article disparaîtra de la caisse (tuiles, recherche, scan). "
        + 'Son historique de ventes est conservé, et vous pourrez le remettre en rayon '
        + 'depuis Stock › Produits archivés.',
    }))) return;
    setArchiving(true); setError(null);
    const r = await fetch(`/api/products/${product.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: suivant, visible_in_pos: suivant }),
    });
    setArchiving(false);
    if (!r.ok) { setError("Archivage impossible."); return; }
    setForm((f) => ({ ...f, is_active: suivant, visible_in_pos: suivant }));
    onSaved(product.id);
  }

  async function remove() {
    if (!product) return;
    if (!(await confirmThemed({ title: `Supprimer « ${product.name} »`, danger: true, confirmLabel: 'Supprimer',
      message: "S'il a déjà été vendu, il sera archivé (retiré des listes) pour préserver "
      + "l'historique. Sinon, il sera supprimé définitivement.",
    }))) return;
    setDeleting(true); setError(null);
    const r = await fetch(`/api/products/${product.id}`, { method: 'DELETE' });
    setDeleting(false);
    if (r.ok) { onSaved(); onClose(); }
    else { setError('Suppression impossible.'); }
  }

  async function addCategory() {
    const name = (newCat ?? '').trim();
    if (!name) return;
    setInlineBusy(true);
    try {
      const r = await fetch('/api/categories', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, position: 0, visible_in_pos: true }),
      });
      if (r.ok) {
        const { id } = await r.json();
        await refetchCategories();
        setForm((f) => ({ ...f, category_id: id }));
        setNewCat(null);
      } else {
        const j = await r.json().catch(() => ({}));
        setError(j.message ?? 'Création catégorie impossible');
      }
    } finally { setInlineBusy(false); }
  }

  async function addSupplier() {
    const name = (newSup ?? '').trim();
    if (!name) return;
    setInlineBusy(true);
    try {
      const r = await fetch('/api/suppliers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (r.ok) {
        const { id } = await r.json();
        await refetchSuppliers();
        setForm((f) => ({ ...f, supplier_id: id }));
        setNewSup(null);
      } else {
        const j = await r.json().catch(() => ({}));
        setError(j.message ?? 'Création fournisseur impossible');
      }
    } finally { setInlineBusy(false); }
  }

  function duplicateProduct() {
    if (!product) return;

    setDuplicateMode(true);
    setTab('details');
    setError(null);
    setSavedAt(null);

    setForm((f) => ({
      ...f,

      // Champs volontairement vidés pour le nouvel article
      purchase_price_ht: '',
      sale_price_ttc: '',
      sale_coef: '',
      barcode: '',
      extra_barcodes: [],

      // Le SKU doit également être unique en base
      sku: '',

      // Ce champ ne concerne que les modifications d'un produit existant
      price_change_reason: '',
    }));

    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });

    requestAnimationFrame(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    });
  }

  async function submit() {
    setSaving(true); setError(null);
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      short_description: form.short_description || null,
      sku: form.sku || null,
      barcode: form.barcode || null,
      extra_barcodes: form.extra_barcodes.map((c) => c.trim()).filter(Boolean),
      sale_price_ttc: parseAmount(form.sale_price_ttc),
      purchase_price_ht: parseAmount(form.purchase_price_ht) > 0 ? parseAmount(form.purchase_price_ht) : null,
      transport_cost_ht: form.transport_cost_ht.trim() ? parseAmount(form.transport_cost_ht) : null,
      price_is_free: form.price_is_free,
      track_stock: form.track_stock,
      tax_rate_id: form.tax_rate_id,
      category_id: form.category_id || null,
      supplier_id: form.supplier_id || null,
      discount_type: form.discount_type || null,
      discount_value: form.discount_type ? parseAmount(form.discount_value) : null,
      discount_starts_at: form.discount_type ? (form.discount_starts_at || null) : null,
      discount_ends_at: form.discount_type ? (form.discount_ends_at || null) : null,
      visible_in_pos: form.visible_in_pos,
      is_active: form.is_active,
      is_seasonal: form.is_seasonal,
      is_customizable: form.is_customizable,
      is_top_product: form.is_top_product,
      no_discount: form.no_discount,
      color: form.color,
    };
    // Boutiques :
    //  - back-office : sélection multi-boutiques explicite. « Toutes les
    //    boutiques » (aucune cochée) est traduit en la liste EXPLICITE de
    //    toutes les boutiques : sur la caisse le filtre est strict (un article
    //    sans boutique n'apparaît sur AUCUNE caisse), donc « toutes » doit
    //    réellement rattacher chaque boutique ;
    //  - app, NOUVEL article sur un poste lié : on le scope à la boutique du
    //    poste ;
    //  - app, modification : on ne touche pas au périmètre existant.
    if (backOffice) {
      payload.store_ids = form.store_ids.length > 0 ? form.store_ids : stores.map((s) => s.id);
    } else if ((!product || duplicateMode) && posteStoreId) {
      payload.store_ids = [posteStoreId];
    }
    if (product && !duplicateMode && form.price_change_reason) {
      payload.price_change_reason = form.price_change_reason;
    }
    const res = !isCreating
      ? await fetch(`/api/products/${product.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      : await fetch('/api/products', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
    if (!res.ok) {
      setSaving(false);
      const j = await res.json().catch(() => ({}));
      setError(j.message ?? j.error ?? 'Erreur');
      return;
    }
    // Photo prise depuis l'appareil : enregistrée via l'endpoint dédié (la
    // data URL compressée dépasse la limite du POST produit). Retrait pris en
    // charge (image_url vidée) si une photo existante a été retirée.
    let nouvelId: string | undefined;
    if (!product || duplicateMode) {
      try { nouvelId = (await res.json()).id as string; } catch { /* ignore */ }
    }
    const photoRemoved = !photo && !existingPhoto && !!product?.image_url;

    if (duplicateMode && nouvelId && (photo || existingPhoto)) {
      await fetch(`/api/products/${nouvelId}/photo`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_url: photo ?? existingPhoto ?? '' }),
      }).catch(() => { /* non bloquant */ });
    } else if (photo || photoRemoved) {
      const id = product?.id ?? nouvelId;
      if (id) {
        await fetch(`/api/products/${id}/photo`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image_url: photo ?? '' }),
        }).catch(() => { /* non bloquant */ });
      }
    }
    setSaving(false);
    setSavedAt(Date.now());
    onSaved(nouvelId ?? product?.id);
  }

  useEffect(() => {
    if (savedAt === null) return;
    const t = setTimeout(() => setSavedAt(null), 2500);
    return () => clearTimeout(t);
  }, [savedAt]);

  function onPhotoFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    compressImageFile(file, 900, 0.7).then(setPhoto).catch(() => setError('Photo illisible.'));
  }

  return (
    <div className={inline
      ? 'p-2'
      : 'fixed inset-0 z-50 grid place-items-center bg-ink/30 backdrop-blur-sm p-2 sm:p-4 overflow-auto'}>
      <div className={inline
        ? 'card w-full p-3'
        : 'card w-full max-w-7xl p-4 sm:p-6 my-4 sm:my-8'}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-lg font-semibold">
              {duplicateMode ? 'Dupliquer le produit' : product ? 'Modifier produit' : 'Nouveau produit'}
            </h2>
            {product && !form.is_active && (
              <span className="rounded-full bg-warning/15 text-warning px-2 py-0.5 text-xs font-medium">
                Archivé — hors caisse
              </span>
            )}
          </div>
          <button onClick={onClose} className="text-ink-soft hover:text-ink text-xl leading-none"
                  title={inline ? 'Fermer la fiche' : 'Fermer'}>✕</button>
        </div>

        {/* Onglets Détails / Historique (l'historique n'existe que pour un
            produit déjà créé). */}
        {product && !duplicateMode && (
          <div className="mb-3 flex gap-1 border-b border-border">
            {(['details', 'stock', 'movement', 'history'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`-mb-px px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                  tab === t
                    ? 'border-[color:var(--primary)] text-ink'
                    : 'border-transparent text-ink-soft hover:text-ink'
                }`}
              >
                {t === 'details' ? 'Détails'
                  : t === 'stock' ? 'Stock'
                  : t === 'movement' ? 'Mouvement de stock'
                  : 'Historique'}
              </button>
            ))}
          </div>
        )}

        {tab === 'history' && product ? (
          <ProductHistory productId={product.id} />
        ) : tab === 'stock' && product ? (
          <ProductStock productId={product.id} storeId={posteStoreOverride ?? undefined} />
        ) : tab === 'movement' && product ? (
          <ProductMovement
            productId={product.id}
            productName={form.name || product.name}
            sku={form.sku || null}
            storeId={posteStoreId ?? undefined}
            stores={stores}
          />
        ) : (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.55fr)_minmax(360px,0.85fr)] gap-3">

          {/* COLONNE PRINCIPALE */}
          <div className="space-y-3">

            {/* 1. INFORMATIONS PRODUIT */}
            <section className="rounded-xl border border-border bg-white p-3 sm:p-4">
              <div className="mb-3 flex items-start gap-3">
                <div>
                  <h3 className="font-semibold text-ink">1. Informations produit</h3>
                  <p className="text-sm text-ink-soft">
                    Identifiez l&apos;article et renseignez ses informations principales.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <Field label="Nom de l'article">
                  <input
                    ref={nameInputRef}
                    className="input h-11 text-base"
                    value={form.name}
                    placeholder="Ex. Monstera Deliciosa"
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </Field>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Field label={isCreating ? 'Catégorie *' : 'Catégorie'}>
                    {newCat === null ? (
                      <div className="flex gap-2">
                        <select
                          required={isCreating}
                          className="input h-11 text-base flex-1"
                          value={form.category_id ?? ''}
                          onChange={(e) => {
                            const categoryId = e.target.value;
                            // Pré-remplit le taux de TVA selon le taux par défaut
                            // de la catégorie choisie, s'il en a un — évite les
                            // erreurs de saisie. Reste modifiable ensuite.
                            const cat = liveCategories.find((c) => c.id === categoryId);
                            setForm((f) => ({
                              ...f,
                              category_id: categoryId,
                              tax_rate_id: cat?.default_tax_rate_id || f.tax_rate_id,
                            }));
                          }}
                        >
                          {isCreating
                            ? <option value="" disabled>— Choisir une catégorie —</option>
                            : <option value="">— Aucune catégorie —</option>}
                          {liveCategories.map((c) => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn-soft whitespace-nowrap"
                          onClick={() => setNewCat('')}
                        >
                          + Créer
                        </button>
                      </div>
                    ) : (
                      <div className="flex gap-2">
                        <input
                          className="input h-11 flex-1"
                          autoFocus
                          value={newCat}
                          placeholder="Nom de la catégorie"
                          onChange={(e) => setNewCat(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void addCategory();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn-primary whitespace-nowrap"
                          disabled={inlineBusy || !newCat.trim()}
                          onClick={() => void addCategory()}
                        >
                          Ajouter
                        </button>
                        <button type="button" className="btn-ghost" onClick={() => setNewCat(null)}>✕</button>
                      </div>
                    )}
                  </Field>

                  <Field label={isCreating ? 'Fournisseur *' : 'Fournisseur'}>
                    {newSup === null ? (
                      <div className="flex gap-2">
                        <select
                          required={isCreating}
                          className="input h-11 text-base flex-1"
                          value={form.supplier_id ?? ''}
                          onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}
                        >
                          {isCreating
                            ? <option value="" disabled>— Choisir un fournisseur —</option>
                            : <option value="">— Aucun fournisseur —</option>}
                          {suppliers.map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn-soft whitespace-nowrap"
                          onClick={() => setNewSup('')}
                        >
                          + Créer
                        </button>
                      </div>
                    ) : (
                      <div className="flex gap-2">
                        <input
                          className="input h-11 flex-1"
                          autoFocus
                          value={newSup}
                          placeholder="Nom du fournisseur"
                          onChange={(e) => setNewSup(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void addSupplier();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn-primary whitespace-nowrap"
                          disabled={inlineBusy || !newSup.trim()}
                          onClick={() => void addSupplier()}
                        >
                          Ajouter
                        </button>
                        <button type="button" className="btn-ghost" onClick={() => setNewSup(null)}>✕</button>
                      </div>
                    )}
                  </Field>
                </div>

                <Field label="Description courte">
                  <input
                    className="input h-11 text-base"
                    value={form.short_description}
                    placeholder="Ex. Plante d'intérieur facile d'entretien…"
                    onChange={(e) => setForm({ ...form, short_description: e.target.value })}
                  />
                </Field>
              </div>
            </section>

            {/* 2. PRIX ET MARGE */}
            <section className="rounded-xl border border-border bg-white p-3 sm:p-4">
              <div className="mb-3 flex items-start gap-3">
                <div>
                  <h3 className="font-semibold text-ink">2. Prix et marge</h3>
                  <p className="text-sm text-ink-soft">
                    Renseignez les prix pour calculer automatiquement la marge.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <Field label="Prix d'achat HT (€)">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="input h-11 text-base"
                    value={form.purchase_price_ht}
                    onChange={(e) => {
                      const purchase_price_ht = e.target.value.replace(/[^0-9.,]/g, '');
                      // Le prix de vente reste fixe ; le coefficient affiché
                      // se recalcule pour rester exact (même formule que
                      // l'encart Marge estimée plus bas).
                      const taxRate = taxRates.find((t) => t.id === form.tax_rate_id)?.rate ?? 0;
                      const coef = computeCoefFromPrices(
                        parseAmount(purchase_price_ht), parseAmount(form.transport_cost_ht),
                        parseAmount(form.sale_price_ttc), taxRate,
                      );
                      setForm({
                        ...form,
                        purchase_price_ht,
                        sale_coef: coef > 0 ? String(round2(coef)) : form.sale_coef,
                      });
                    }}
                    placeholder="0,00"
                  />
                </Field>

                <Field label="Taux TVA">
                  <select
                    className="input h-11 text-base"
                    value={form.tax_rate_id}
                    onChange={(e) => {
                      const tax_rate_id = e.target.value;
                      const taxRate = taxRates.find((t) => t.id === tax_rate_id)?.rate ?? 0;
                      // Le prix de vente TTC reste fixe ; le coefficient
                      // affiché se recalcule pour rester exact.
                      const coef = computeCoefFromPrices(
                        parseAmount(form.purchase_price_ht), parseAmount(form.transport_cost_ht),
                        parseAmount(form.sale_price_ttc), taxRate,
                      );
                      setForm({
                        ...form,
                        tax_rate_id,
                        sale_coef: coef > 0 ? String(round2(coef)) : form.sale_coef,
                      });
                    }}
                  >
                    {taxRates.map((t) => (
                      <option key={t.id} value={t.id}>{t.rate}%</option>
                    ))}
                  </select>
                </Field>

                <Field label="Coef. de vente">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="input h-11 text-base"
                    value={form.sale_coef}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^0-9.,]/g, '');
                      const coef = parseAmount(raw);
                      const taxRate = taxRates.find((t) => t.id === form.tax_rate_id)?.rate ?? 0;
                      const purchase = parseAmount(form.purchase_price_ht);
                      const transport = parseAmount(form.transport_cost_ht);
                      const saleTtc = coef > 0 && (purchase + transport) > 0
                        ? computeSaleTtcFromCoef(purchase, transport, coef, taxRate)
                        : null;
                      setForm({
                        ...form,
                        sale_coef: raw,
                        sale_price_ttc: saleTtc != null ? String(round2(saleTtc)) : form.sale_price_ttc,
                      });
                    }}
                    disabled={form.price_is_free}
                    placeholder="ex. 2,5"
                  />
                </Field>

                <Field label="Prix de vente TTC (€)">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="input h-11 text-base"
                    value={form.sale_price_ttc}
                    onChange={(e) => {
                      const sale_price_ttc = e.target.value.replace(/[^0-9.,]/g, '');
                      const taxRate = taxRates.find((t) => t.id === form.tax_rate_id)?.rate ?? 0;
                      const coef = computeCoefFromPrices(
                        parseAmount(form.purchase_price_ht), parseAmount(form.transport_cost_ht),
                        parseAmount(sale_price_ttc), taxRate,
                      );
                      setForm({
                        ...form,
                        sale_price_ttc,
                        sale_coef: coef > 0 ? String(round2(coef)) : form.sale_coef,
                      });
                    }}
                    disabled={form.price_is_free}
                    placeholder="0,00"
                  />
                </Field>
              </div>

              <div className="mt-3">
                {(() => {
                  const purchase = parseAmount(form.purchase_price_ht);
                  const transport = parseAmount(form.transport_cost_ht);
                  const sellTtc = parseAmount(form.sale_price_ttc);
                  const taxRate = taxRates.find((t) => t.id === form.tax_rate_id)?.rate ?? 0;
                  const sellHt = sellTtc / (1 + taxRate / 100);
                  const cost = purchase + transport;

                  if (purchase <= 0 || sellHt <= 0) {
                    return (
                      <div className="rounded-2xl bg-[color:var(--primary)]/5 px-4 py-4">
                        <div className="text-sm font-medium text-ink">Marge estimée</div>
                        <div className="mt-1 text-sm text-ink-soft">
                          Renseignez le prix d&apos;achat HT et le prix de vente TTC pour afficher la marge.
                        </div>
                      </div>
                    );
                  }

                  const margin = sellHt - cost;
                  const marginPct = (margin / sellHt) * 100;

                  return (
                    <div className="rounded-2xl bg-[color:var(--primary)]/5 px-4 py-4">
                      <div className="mb-3 text-sm font-medium text-ink">Marge estimée</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Stat
                          label="Marge brute"
                          value={`${margin.toFixed(2)} €`}
                          tone={margin > 0 ? 'success' : 'danger'}
                        />
                        <Stat
                          label="Taux de marge"
                          value={`${marginPct.toFixed(1)} %`}
                          tone={marginPct >= 50 ? 'success' : marginPct >= 30 ? 'warning' : 'danger'}
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="mt-3">
                <Field label="Coût transport HT (€)">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="input h-11 text-base"
                    value={form.transport_cost_ht}
                    onChange={(e) => {
                      const transport_cost_ht = e.target.value.replace(/[^0-9.,]/g, '');
                      const taxRate = taxRates.find((t) => t.id === form.tax_rate_id)?.rate ?? 0;
                      const coef = computeCoefFromPrices(
                        parseAmount(form.purchase_price_ht), parseAmount(transport_cost_ht),
                        parseAmount(form.sale_price_ttc), taxRate,
                      );
                      setForm({
                        ...form,
                        transport_cost_ht,
                        sale_coef: coef > 0 ? String(round2(coef)) : form.sale_coef,
                      });
                    }}
                    placeholder="Hérité de la catégorie"
                  />
                  <p className="mt-1 text-xs text-ink-soft">
                    Laissez vide pour utiliser le coût défini dans la catégorie.
                  </p>
                </Field>
              </div>
            </section>

            {/* 5. REFERENCES */}
            <details className="group rounded-xl border border-border bg-white">
              <summary className="flex cursor-pointer list-none items-center justify-between p-3 sm:p-4">
                <div className="flex items-start gap-3">
                  <div>
                    <h3 className="font-semibold text-ink">5. Références et codes-barres</h3>
                    <p className="text-sm text-ink-soft">
                      SKU, code-barres principal et codes additionnels.
                    </p>
                  </div>
                </div>
                <span className="text-xl text-ink-soft transition-transform group-open:rotate-180">⌄</span>
              </summary>

              <div className="border-t border-border px-3 pb-4 pt-3 sm:px-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Field label="SKU">
                    <input
                      className="input h-11"
                      value={form.sku}
                      onChange={(e) => setForm({ ...form, sku: e.target.value })}
                    />
                  </Field>

                  <Field label="Code-barres principal">
                    <div className="flex gap-2">
                      <input
                        className="input h-11 flex-1"
                        value={form.barcode}
                        onChange={(e) => setForm({ ...form, barcode: e.target.value })}
                        placeholder="EAN-13"
                        maxLength={13}
                      />
                      <button
                        type="button"
                        className="btn-soft whitespace-nowrap text-xs"
                        onClick={() => setForm({ ...form, barcode: generateEan13('20') })}
                      >
                        Générer EAN
                      </button>
                    </div>
                  </Field>
                </div>

                <div className="mt-3 space-y-2">
                  {form.extra_barcodes.map((code, idx) => (
                    <div key={idx} className="flex gap-2">
                      <input
                        className="input h-11 flex-1"
                        value={code}
                        onChange={(e) => {
                          const next = [...form.extra_barcodes];
                          next[idx] = e.target.value;
                          setForm({ ...form, extra_barcodes: next });
                        }}
                        placeholder="Code-barres supplémentaire"
                        maxLength={80}
                      />
                      <button
                        type="button"
                        className="btn-ghost px-3 text-danger"
                        onClick={() =>
                          setForm({
                            ...form,
                            extra_barcodes: form.extra_barcodes.filter((_, i) => i !== idx),
                          })
                        }
                      >
                        ✕
                      </button>
                    </div>
                  ))}

                  <button
                    type="button"
                    className="btn-soft text-xs"
                    onClick={() =>
                      setForm({
                        ...form,
                        extra_barcodes: [...form.extra_barcodes, ''],
                      })
                    }
                  >
                    + Ajouter un code-barres
                  </button>
                </div>
              </div>
            </details>

            {/* 6. REMISE ET PROMOTION — remise permanente ou programmée sur une
                période (même mécanisme que la page Opérations commerciales,
                ici à l'unité, depuis la fiche de l'article). Repliable comme
                les sections secondaires ci-dessous : un badge dans l'en-tête
                garde la remise visible même repliée. */}
            <details className="group rounded-xl border border-border bg-white">
              <summary className="flex cursor-pointer list-none items-center justify-between p-3 sm:p-4">
                <div className="flex items-start gap-3">
                  <div>
                    <h3 className="font-semibold text-ink">6. Remise et promotion</h3>
                    <p className="text-sm text-ink-soft">
                      Remise affichée sur l&apos;étiquette et appliquée en
                      caisse — en permanence, ou seulement sur une période
                      (ex. soldes).
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {form.discount_type && parseAmount(form.discount_value) > 0 && (
                    <span className="chip bg-success/10 text-success">
                      −{form.discount_value}{form.discount_type === 'percent' ? '\u00A0%' : '\u00A0€'}
                    </span>
                  )}
                  <span className="text-xl text-ink-soft transition-transform group-open:rotate-180">⌄</span>
                </div>
              </summary>

              <div className="border-t border-border px-3 pb-4 pt-3 sm:px-4">
                <div className="flex gap-2">
                  <select
                    className="input h-11 flex-1"
                    value={form.discount_type}
                    onChange={(e) => {
                      const discount_type = e.target.value as '' | 'percent' | 'amount';
                      setForm({
                        ...form,
                        discount_type,
                        // Pas de remise => pas de période à conserver non plus.
                        ...(discount_type ? {} : { discount_starts_at: '', discount_ends_at: '' }),
                      });
                    }}
                  >
                    <option value="">Aucune remise</option>
                    <option value="percent">Pourcentage (%)</option>
                    <option value="amount">Montant (€)</option>
                  </select>

                  {form.discount_type && (
                    <input
                      type="text"
                      inputMode="decimal"
                      className="input h-11 w-28"
                      value={form.discount_value}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          discount_value: e.target.value.replace(/[^0-9.,]/g, ''),
                        })
                      }
                      placeholder={form.discount_type === 'percent' ? '20' : '5,00'}
                    />
                  )}

                  {form.discount_type && (
                    <button
                      type="button"
                      className="btn-ghost text-danger whitespace-nowrap"
                      onClick={() => setForm({
                        ...form,
                        discount_type: '',
                        discount_value: '',
                        discount_starts_at: '',
                        discount_ends_at: '',
                      })}
                    >
                      Supprimer la remise
                    </button>
                  )}
                </div>

                {form.discount_type && parseAmount(form.discount_value) > 0 && (() => {
                  const price = parseAmount(form.sale_price_ttc);
                  const raw =
                    form.discount_type === 'percent'
                      ? price * (1 - parseAmount(form.discount_value) / 100)
                      : price - parseAmount(form.discount_value);
                  const discounted = Math.max(0, raw);

                  return (
                    <div className="mt-2 text-sm">
                      <span className="mr-2 text-ink-soft line-through">
                        {price.toFixed(2)} €
                      </span>
                      <span className="font-semibold text-success">
                        {discounted.toFixed(2)} €
                      </span>
                    </div>
                  );
                })()}

                {form.discount_type && (() => {
                  const hasPeriod = !!(form.discount_starts_at || form.discount_ends_at);
                  return (
                    <div className="mt-3 border-t border-border pt-3">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                            !hasPeriod ? 'border-accent-deep bg-accent-soft text-accent-deep' : 'border-border text-ink-soft hover:bg-gray-50'
                          }`}
                          onClick={() => setForm({ ...form, discount_starts_at: '', discount_ends_at: '' })}
                        >
                          Remise permanente
                        </button>
                        <button
                          type="button"
                          className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                            hasPeriod ? 'border-accent-deep bg-accent-soft text-accent-deep' : 'border-border text-ink-soft hover:bg-gray-50'
                          }`}
                          onClick={() => setForm({
                            ...form,
                            discount_starts_at: form.discount_starts_at || todayIso(),
                            discount_ends_at: form.discount_ends_at || addDaysIso(todayIso(), 30),
                          })}
                        >
                          Promotion (période définie)
                        </button>
                      </div>

                      {hasPeriod && (
                        <div className="mt-3">
                          <DateRangePicker
                            from={form.discount_starts_at || todayIso()}
                            to={form.discount_ends_at || todayIso()}
                            onChange={(from, to) => setForm({ ...form, discount_starts_at: from, discount_ends_at: to })}
                          />
                          {(() => {
                            const today = todayIso();
                            if (form.discount_starts_at && today < form.discount_starts_at) {
                              return <p className="mt-2 text-xs text-warning">Programmée — pas encore active.</p>;
                            }
                            if (form.discount_ends_at && today > form.discount_ends_at) {
                              return <p className="mt-2 text-xs text-danger">Terminée — n&apos;est plus appliquée.</p>;
                            }
                            return <p className="mt-2 text-xs text-success">Active en ce moment.</p>;
                          })()}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {linkedBatch && (
                  <div className="mt-3 border-t border-border pt-3">
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <div>
                        <span className="text-sm font-medium text-ink">
                          Liée à l&apos;opération « {linkedBatch.op_name} »
                        </span>
                        <p className="text-xs text-ink-soft">
                          Du {frDateCourt(linkedBatch.starts_at)} au {frDateCourt(linkedBatch.ends_at)} — étiquette{' '}
                          {linkedBatch.printed ? 'déjà imprimée' : 'pas encore imprimée'}.
                        </p>
                      </div>
                      {form.discount_type === 'percent' && parseAmount(form.discount_value) > 0 && (
                        <button
                          type="button"
                          className="btn-soft text-xs whitespace-nowrap"
                          disabled={reprinting}
                          onClick={() => void reprintPromoLabel()}
                        >
                          {reprinting ? 'Envoi…' : "🖨 Réimprimer l'étiquette"}
                        </button>
                      )}
                    </div>
                    {reprintMsg && <p className="mt-2 text-xs text-success">{reprintMsg}</p>}
                  </div>
                )}
              </div>
            </details>

            {/* OPTIONS AVANCEES */}
            <details className="group rounded-xl border border-border bg-white">
              <summary className="flex cursor-pointer list-none items-center justify-between p-3 sm:p-4">
                <div className="flex items-start gap-3">
                  <div>
                    <h3 className="font-semibold text-ink">Options avancées</h3>
                    <p className="text-sm text-ink-soft">
                      Réglages complémentaires de l&apos;article.
                    </p>
                  </div>
                </div>
                <span className="text-xl text-ink-soft transition-transform group-open:rotate-180">⌄</span>
              </summary>

              <div className="border-t border-border px-3 pb-4 pt-3 sm:px-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Check
                    label="Prix libre"
                    checked={form.price_is_free}
                    onChange={(v) =>
                      setForm({
                        ...form,
                        price_is_free: v,
                        sale_price_ttc: v ? '' : form.sale_price_ttc,
                        sale_coef: v ? '' : form.sale_coef,
                      })
                    }
                  />
                  <Check
                    label="Article saisonnier"
                    checked={form.is_seasonal}
                    onChange={(v) => setForm({ ...form, is_seasonal: v })}
                  />
                  <Check
                    label="Article personnalisable"
                    checked={form.is_customizable}
                    onChange={(v) => setForm({ ...form, is_customizable: v })}
                  />
                  <Check
                    label="Exclure des remises"
                    checked={form.no_discount}
                    onChange={(v) => setForm({ ...form, no_discount: v })}
                  />
                  <Check
                    label="Top produit (épinglé en caisse)"
                    checked={form.is_top_product}
                    onChange={(v) => setForm({ ...form, is_top_product: v })}
                  />
                </div>
                {form.is_top_product && (
                  <p className="mt-2 text-xs text-ink-soft">
                    Les produits épinglés sont affichés en priorité dans la grille caisse.
                  </p>
                )}

                {product && !duplicateMode && (
                  <div className="mt-3">
                    <Field label="Raison du changement de prix">
                      <input
                        className="input h-11"
                        value={form.price_change_reason}
                        onChange={(e) =>
                          setForm({ ...form, price_change_reason: e.target.value })
                        }
                        placeholder="Ex. hausse fournisseur, promotion…"
                      />
                      <p className="mt-1 text-xs text-ink-soft">
                        Le changement de prix est enregistré dans l&apos;historique de l&apos;article.
                      </p>
                    </Field>
                  </div>
                )}
              </div>
            </details>
          </div>

          {/* COLONNE DROITE */}
          <div className="space-y-3">

            {/* STOCK — consultation rapide sans ouvrir l'onglet Stock, avec
                un accès direct à l'onglet Mouvement pour le corriger. */}
            {product && !duplicateMode && (
              <ProductStockTile
                productId={product.id}
                storeId={posteStoreOverride ?? undefined}
                onOpenMovement={() => setTab('movement')}
              />
            )}

            {/* VENTES — quantité vendue par semaine/mois, sous la tuile Stock. */}
            {product && !duplicateMode && (
              <ProductSalesStats productId={product.id} />
            )}

            {/* PHOTO */}
            <section className="rounded-xl border border-border bg-white p-3 sm:p-4">
              <h3 className="mb-3 font-semibold text-ink">Photo de l&apos;article</h3>

              <div className="flex flex-wrap items-center gap-3">
                <div className="grid h-36 w-36 shrink-0 place-items-center overflow-hidden rounded-2xl border border-dashed border-border bg-gray-50">
                  {(photo || existingPhoto) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={(photo || existingPhoto)!}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="px-3 text-center text-xs text-ink-soft">
                      Aucune photo
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="btn-soft h-10 px-3 text-sm"
                  >
                    📷 {photo || existingPhoto ? 'Changer la photo' : 'Ajouter une photo'}
                  </button>

                  {(photo || existingPhoto) && (
                    <button
                      type="button"
                      onClick={() => {
                        setPhoto(null);
                        setExistingPhoto(null);
                      }}
                      className="block text-xs text-danger hover:underline"
                    >
                      Retirer la photo
                    </button>
                  )}
                </div>
              </div>

              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={onPhotoFile}
              />

              <p className="mt-3 text-xs text-ink-soft">
                Sert de vignette en caisse et sur le PDA.
              </p>
            </section>

            {/* 3. STOCK */}
            <section className="rounded-xl border border-border bg-white p-3 sm:p-4">
              <div className="mb-3 flex items-start gap-3">
                <div>
                  <h3 className="font-semibold text-ink">3. Stock et disponibilité</h3>
                  <p className="text-sm text-ink-soft">
                    Gérez le stock et choisissez où l&apos;article est disponible.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <Toggle
                  label="Gérer le stock"
                  description="Décompte automatiquement les ventes."
                  checked={form.track_stock}
                  onChange={(v) => setForm({ ...form, track_stock: v })}
                />

                <Toggle
                  label="Disponible en caisse"
                  description="Affiche l'article dans la caisse."
                  checked={form.visible_in_pos}
                  onChange={(v) => setForm({ ...form, visible_in_pos: v })}
                />
              </div>

              {backOffice && stores.length > 0 && (
                <div className="mt-5 border-t border-border pt-4">
                  <div className="mb-3 text-sm font-semibold text-ink">Boutiques concernées</div>

                  <div className="space-y-3">
                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="product-store-scope"
                        checked={
                          form.store_ids.length === 0 ||
                          stores.every((s) => form.store_ids.includes(s.id))
                        }
                        onChange={() => setForm({ ...form, store_ids: [] })}
                      />
                      <span>Toutes les boutiques</span>
                    </label>

                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="radio"
                        name="product-store-scope"
                        checked={
                          form.store_ids.length > 0 &&
                          !stores.every((s) => form.store_ids.includes(s.id))
                        }
                        onChange={() =>
                          setForm({
                            ...form,
                            store_ids: stores[0] ? [stores[0].id] : [],
                          })
                        }
                      />
                      <span>Certaines boutiques</span>
                    </label>

                    {form.store_ids.length > 0 &&
                      !stores.every((s) => form.store_ids.includes(s.id)) && (
                        <div className="ml-6 space-y-2 rounded-xl bg-gray-50 p-3">
                          {stores.map((s) => {
                            const checked = form.store_ids.includes(s.id);

                            return (
                              <label key={s.id} className="flex items-center gap-2 text-sm">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const next = e.target.checked
                                      ? [...form.store_ids, s.id]
                                      : form.store_ids.filter((x) => x !== s.id);

                                    setForm({ ...form, store_ids: next });
                                  }}
                                />
                                {s.name}
                              </label>
                            );
                          })}
                        </div>
                      )}
                  </div>
                </div>
              )}
            </section>

            {/* 4. AFFICHAGE CAISSE */}
            <section className="rounded-xl border border-border bg-white p-3 sm:p-4">
              <div className="mb-3 flex items-start gap-3">
                <div>
                  <h3 className="font-semibold text-ink">4. Affichage en caisse</h3>
                  <p className="text-sm text-ink-soft">
                    Personnalisez l&apos;apparence de l&apos;article sur la caisse.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3">
                <div>
                  <div className="mb-2 text-xs font-medium text-ink-soft">Aperçu de la tuile</div>
                  <div
                    className="overflow-hidden rounded-2xl border border-border p-2 shadow-sm"
                    style={{ backgroundColor: form.color ?? '#fff' }}
                  >
                    <div className="aspect-square overflow-hidden rounded-xl bg-white/70">
                      {(photo || existingPhoto) ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={(photo || existingPhoto)!}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="grid h-full place-items-center text-xs text-ink-soft">
                          Photo
                        </div>
                      )}
                    </div>
                    <div className="mt-2 truncate text-center text-sm font-medium">
                      {form.name || 'Nom article'}
                    </div>
                    <div className="text-center text-sm font-semibold">
                      {parseAmount(form.sale_price_ttc).toFixed(2)} €
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-2 text-xs font-medium text-ink-soft">Couleur de la tuile</div>
                  <div className="flex flex-wrap gap-2">
                    {PRODUCT_COLORS.map((c) => {
                      const selected = form.color === c.value;

                      return (
                        <button
                          key={c.label}
                          type="button"
                          onClick={() => setForm({ ...form, color: c.value })}
                          title={c.label}
                          className={`h-9 w-9 rounded-lg border transition-all ${
                            selected ? 'ring-2 shadow-sm' : 'hover:scale-105'
                          } ${
                            c.value === null
                              ? 'border-dashed border-border bg-white'
                              : 'border-border'
                          }`}
                          style={{
                            backgroundColor: c.value ?? '#fff',
                            ...(selected
                              ? { ['--tw-ring-color' as string]: 'var(--primary)' }
                              : {}),
                          }}
                        >
                          {c.value === null && (
                            <span className="text-xs text-ink-soft">—</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
        )}
        {error && tab === 'details' && <div className="mt-3 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</div>}
        {tab === 'details' ? (
          <div className="sticky bottom-0 z-10 mt-4 flex flex-wrap justify-between gap-2 border-t border-border bg-white/95 py-3 backdrop-blur">
            <div className="flex gap-2">
              <button type="button" onClick={() => setShowLabel(true)}
                      className="btn-soft" title="Imprimer une étiquette avec code-barres et prix">
                Imprimer étiquette
              </button>
              {product && !duplicateMode && (
                <button
                  type="button"
                  onClick={duplicateProduct}
                  className="btn-soft"
                  title="Créer un nouvel article à partir de celui-ci"
                >
                  Dupliquer
                </button>
              )}

              {product && !duplicateMode && (
                <button type="button" onClick={() => void toggleArchive()} disabled={archiving}
                        className="btn-soft"
                        title={form.is_active
                          ? 'Retirer cet article de la caisse (conserve son historique)'
                          : 'Remettre cet article en caisse'}>
                  {archiving ? '…' : form.is_active ? 'Archiver' : 'Désarchiver'}
                </button>
              )}
              {product && !duplicateMode && (
                <button type="button" onClick={() => void remove()} disabled={deleting}
                        className="btn-soft text-danger" title="Supprimer cet article">
                  {deleting ? 'Suppression…' : '🗑 Supprimer'}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              {savedAt !== null && (
                <span className="text-sm text-success font-medium">✓ Enregistré</span>
              )}
              <button onClick={onClose} className="btn-ghost">Fermer</button>
              <button
                disabled={saving || !form.name.trim() || (isCreating && (!form.category_id || !form.supplier_id))}
                onClick={() => void submit()}
                className="btn-primary"
              >
                {saving
                  ? 'Enregistrement…'
                  : duplicateMode
                    ? 'Créer la copie'
                    : product
                      ? 'Enregistrer'
                      : 'Créer'}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex justify-end">
            <button onClick={onClose} className="btn-ghost">Fermer</button>
          </div>
        )}
      </div>

      {showLabel && (
        <LabelPrintModal
          product={{
            name: form.name,
            barcode: form.barcode || null,
            sale_price_ttc: parseAmount(form.sale_price_ttc),
            discount_type: form.discount_type || null,
            discount_value: form.discount_type ? parseAmount(form.discount_value) : null,
          }}
          // Boutique du poste : sélectionne l'imprimante étiquettes de CETTE
          // boutique quand plusieurs sont déclarées. En back-office (pas de
          // poste apparié), repli sur la boutique de l'article s'il n'en a
          // qu'une seule — sans ambiguïté, pas la peine de rouvrir la page
          // Étiquettes pour un article qui n'est de toute façon rattaché
          // qu'à une seule boutique.
          storeId={posteStoreOverride ?? (form.store_ids.length === 1 ? form.store_ids[0]! : null)}
          onClose={() => setShowLabel(false)}
        />
      )}
    </div>
  );
}

function Field({ label, children, full }: { label: string; children: React.ReactNode; full?: boolean }) {
  return (
    <div className={full ? 'sm:col-span-2' : ''}>
      <label className="text-sm font-medium text-ink-soft">{label}</label>
      <div className="mt-1">{children}</div>
    </div>
  );
}
function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4">
      <div>
        <div className="text-sm font-medium text-ink">{label}</div>
        {description && (
          <div className="text-xs text-ink-soft">{description}</div>
        )}
      </div>

      <span className="relative inline-flex h-7 w-12 shrink-0 items-center">
        <input
          type="checkbox"
          className="sr-only"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-label={label}
        />
        <span
          className={`absolute inset-0 rounded-full transition-colors ${
            checked ? 'bg-[color:var(--primary)]' : 'bg-gray-300'
          }`}
        />
        <span
          className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </label>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  // Interrupteur (toggle) plutôt qu'une case à cocher, cohérent avec le reste
  // de la fiche. Même style que le composant Toggle ci-dessus.
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
      <span>{label}</span>
      <span className="relative inline-flex h-7 w-12 shrink-0 items-center">
        <input
          type="checkbox"
          className="sr-only"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-label={label}
        />
        <span
          className={`absolute inset-0 rounded-full transition-colors ${
            checked ? 'bg-[color:var(--primary)]' : 'bg-gray-300'
          }`}
        />
        <span
          className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </label>
  );
}
function Stat({ label, value, tone }: { label: string; value: string; tone?: 'success' | 'warning' | 'danger' }) {
  const cls = tone === 'success' ? 'text-success'
    : tone === 'warning' ? 'text-warning'
    : tone === 'danger' ? 'text-danger'
    : 'text-ink';
  return (
    <div className="rounded-xl border border-border bg-gray-50 px-3 py-2">
      <div className="text-[10px] uppercase tracking-widest text-ink-soft font-semibold">{label}</div>
      <div className={`mt-0.5 text-base font-semibold ${cls}`}>{value}</div>
    </div>
  );
}

/** Réduit une image (fichier) en data URL JPEG compressée (capture PDA/mobile). */
function compressImageFile(file: File, maxSize: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('no ctx')); return; }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('load error')); };
    img.src = url;
  });
}
