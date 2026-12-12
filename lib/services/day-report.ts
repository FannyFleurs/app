import { query } from '@/lib/db/client';
import { loadReceiptSettings } from '@/lib/settings/receipt-server';
import { depositReasonSql } from '@/lib/services/cash-deposit';
import { paymentMethodLabel } from '@/lib/services/payment-labels';
import { loadOpeningFloat } from '@/lib/settings/opening-float-server';

/**
 * Rapport de journée (Z scellé ou X en cours), au format « Récapitulatif ».
 * Une seule agrégation partagée pour garantir un Z et un X identiques.
 * Tous les chiffres issus des ventes sont calculés en direct pour la
 * boutique + date ; le comptage espèces (Z) provient de la clôture scellée.
 */

export interface DayReportIdentity {
  name: string;
  legal_name: string | null;
  line1: string | null;
  line2: string | null;
  zip: string | null;
  city: string | null;
  country: string | null;
  phone: string | null;
  siret: string | null;
  siren: string | null;
  vat_number: string | null;
  website: string | null;
}

export interface DayReport {
  kind: 'Z' | 'X';
  identity: DayReportIdentity;
  store_name: string;
  journee_number: number | null;
  opened_at: string | null;
  closed_at: string | null;
  printed_at: string;
  closed_by: string | null;
  fiscal_hash: string | null;
  totals: {
    ca_ttc: number;
    ca_ht: number;
    ca_tva: number;
    ticket_count: number;
    ticket_moyen_ttc: number;
    marge_brute_ht: number | null;
    discounts_total: number;
    offerts_count: number;
    offerts_total: number;
  };
  tva_by_rate: { rate: number; tva: number; ttc: number; ht: number }[];
  /** `label` : libellé exact du mode de règlement figé à l'encaissement, ou
   *  null pour une ligne antérieure à son introduction (retombe alors sur
   *  la catégorie générique du `method` à l'affichage). */
  payments: { method: string; label: string | null; count: number; amount: number }[];
  /** Règlements de soldes « en compte » encaissés en caisse (hors CA). */
  settlements: { method: string; label: string | null; count: number; amount: number }[];
  cash: {
    fonds_de_caisse: number;
    entrees_argent: number;
    /** Remboursements espèces (retours) sortis du tiroir ce jour — montant
     *  déjà déduit du total espèces de fermeture ci-dessous, mais jamais des
     *  ventes espèces (CA, toujours brut) : cette ligne rend l'écart visible
     *  plutôt que de le laisser invisible dans le calcul. */
    remboursements_especes: number;
    /** Prélèvement réellement enregistré (BankDepositModal) ce jour ; à
     *  défaut et pour une boutique au fond de caisse FIXE, estimation
     *  automatique du surplus à prélever (espèces au-delà du fond fixe). */
    remise_banque: number;
    /** true si `remise_banque` est une remise RÉELLEMENT enregistrée ce jour
     *  (BankDepositModal, déjà reçue à l'écran) ; false si c'est l'estimation
     *  automatique (fond de caisse fixe, aucune remise réelle ce jour) — ce
     *  second cas est celui qui déclenche le ticket de prélèvement
     *  automatique à la clôture (voir cloudprnt/print-report.ts). */
    remise_banque_recorded: boolean;
    total_espece_fermeture: number;
    tiroir_sans_ticket: number;
    counted: number | null;
    variance: number | null;
  };
  by_vendor: { name: string; ca_ttc: number }[];
  by_category: { name: string; ca_ttc: number }[];
  by_mode: { mode: string; ca_ttc: number }[];
  tickets: { normal_count: number; normal_total: number };
  /**
   * ENCAISSEMENTS hors CA : vente de cartes cadeaux/bons d'achat (caisse et
   * en ligne/Stripe). Distinct du CA (ci-dessus, qui les exclut désormais)
   * et du paiement PAR carte cadeau à l'usage (visible dans `payments`,
   * method='gift_card').
   */
  encaissements_hors_ca: { gift_card_sales_ttc: number; online_gift_card_ttc: number };
}

const MODE_LABELS: Record<string, string> = {
  delivery: 'Livraison',
  pickup: 'À emporter',
  sur_place: 'Sur place',
};

/**
 * Regroupe des lignes de règlement par libellé AFFICHÉ (label ?? catégorie
 * générique du method), pas par la seule valeur brute de `label` en base.
 * Sans ça, une journée à cheval sur l'introduction de payments.label (ou
 * tout autre cas où une ligne a label=NULL) scinde "Espèces"/"Carte
 * bancaire" en deux lignes identiques à l'écran — et, plus grave, fausse le
 * total espèces attendu en caisse (calculé plus bas via .find() sur une
 * seule de ces lignes dupliquées).
 */
function mergePaymentRows(
  rows: { method: string; label: string | null; cnt: string; total: string }[],
): { method: string; label: string | null; count: number; amount: number }[] {
  const merged = new Map<string, { method: string; label: string | null; count: number; amount: number }>();
  for (const r of rows) {
    const effective = r.label ?? paymentMethodLabel(r.method);
    const key = `${r.method}\u0000${effective}`;
    const cur = merged.get(key);
    if (cur) {
      cur.count += Number(r.cnt);
      cur.amount += Number(r.total);
      if (cur.label == null && r.label != null) cur.label = r.label;
    } else {
      merged.set(key, { method: r.method, label: r.label, count: Number(r.cnt), amount: Number(r.total) });
    }
  }
  return Array.from(merged.values()).sort((a, b) => b.amount - a.amount);
}

export async function computeDayReport(opts: {
  organizationId: string;
  storeId: string;
  businessDate: string; // YYYY-MM-DD
  kind: 'Z' | 'X';
  printedAt: string; // ISO
  sealed?: {
    closed_by: string | null;
    sealed_at: string | null;
    fiscal_hash: string | null;
    cash_counted: number | null;
    cash_variance: number | null;
    cash_expected: number | null;
  };
}): Promise<DayReport> {
  const { organizationId: org, storeId: store, businessDate: date } = opts;
  const P = [org, store, date] as const;

  const [ident, totalsR, creditNotesR, tvaR, payR, vendorR, catR, modeR, marginR, floatsR, sessR, jnR, settleR, onlineGcR, openingFloatSettings] =
    await Promise.all([
      query<{ name: string; legal_name: string | null; siret: string | null; siren: string | null; vat_number: string | null; address: Record<string, string> | null; contact: Record<string, string> | null; store_name: string }>(
        `SELECT o.name, o.legal_name, o.siret, o.siren, o.vat_number, o.address, o.contact,
                s.name AS store_name
           FROM organizations o JOIN stores s ON s.id = $2
          WHERE o.id = $1`, [org, store]),
      // CORRECTION COMPTABLE : sourcé sur sale_lines (pas sales.total_*) pour
      // EXCLURE du CA les lignes d'émission de carte cadeau/bon d'achat
      // (metadata.gift_card_ca_deferred = true) — voir SaleService.validate
      // et ClosingService.sealDaily pour le détail du raisonnement.
      query<{ cnt: string; ht: string; tva: string; ttc: string; disc: string; gift_card_issuance_ttc: string }>(
        `SELECT COUNT(DISTINCT s.id)::text cnt,
                COALESCE(SUM(sl.line_ht)  FILTER (WHERE COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'),0)::text ht,
                COALESCE(SUM(sl.line_tva) FILTER (WHERE COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'),0)::text tva,
                COALESCE(SUM(sl.line_ttc) FILTER (WHERE COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'),0)::text ttc,
                COALESCE(SUM(sl.discount_amount) FILTER (WHERE COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'),0)::text disc,
                COALESCE(SUM(sl.line_ttc) FILTER (WHERE COALESCE(sl.metadata->>'gift_card_ca_deferred','') = 'true'),0)::text gift_card_issuance_ttc
           FROM sale_lines sl JOIN sales s ON s.id=sl.sale_id
          WHERE s.store_id=$2 AND s.organization_id=$1
            AND s.status='validated' AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date=$3::date`, [...P]),
      // Avoirs émis ce jour, à défalquer du CA — uniquement ceux d'un retour
      // PARTIEL : un retour TOTAL bascule sa vente d'origine en
      // 'cancelled_by_credit_note' (quel que soit son jour de validation —
      // voir ReturnService.createCreditNote), déjà hors du calcul ci-dessus
      // (status='validated' seulement) ; la déduire ICI AUSSI soustrairait
      // deux fois ce qui a déjà disparu du calcul.
      query<{ total: string }>(
        `SELECT COALESCE(SUM(cn.amount),0)::text total
           FROM credit_notes cn JOIN sales s2 ON s2.id=cn.sale_id
          WHERE s2.store_id=$2 AND cn.organization_id=$1
            AND cn.status <> 'cancelled' AND s2.status <> 'cancelled_by_credit_note'
            AND (cn.created_at AT TIME ZONE 'Europe/Paris')::date=$3::date`, [...P]),
      query<{ tax_rate: string; ht: string; tva: string; ttc: string }>(
        `SELECT sl.tax_rate::text, SUM(sl.line_ht)::text ht, SUM(sl.line_tva)::text tva, SUM(sl.line_ttc)::text ttc
           FROM sale_lines sl JOIN sales s ON s.id=sl.sale_id
          WHERE s.store_id=$2 AND s.organization_id=$1 AND s.status='validated' AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date=$3::date
            AND COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'
          GROUP BY sl.tax_rate ORDER BY sl.tax_rate`, [...P]),
      query<{ method: string; label: string | null; cnt: string; total: string }>(
        `SELECT p.method, p.label, COUNT(*)::text cnt, SUM(p.amount)::text total
           FROM payments p JOIN sales s ON s.id=p.sale_id
          WHERE s.store_id=$2 AND s.organization_id=$1 AND s.status='validated' AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date=$3::date
          GROUP BY p.method, p.label ORDER BY SUM(p.amount) DESC`, [...P]),
      query<{ name: string; ttc: string }>(
        // Sourcé sur sale_lines (pas sales.total_ttc), même raison que `totals`
        // ci-dessus : sales.total_ttc inclut l'émission de carte cadeau, hors CA.
        `SELECT COALESCE(u.full_name,'—') name, SUM(sl.line_ttc)::text ttc
           FROM sale_lines sl JOIN sales s ON s.id=sl.sale_id LEFT JOIN users u ON u.id=s.user_id
          WHERE s.store_id=$2 AND s.organization_id=$1 AND s.status='validated' AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date=$3::date
            AND COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'
          GROUP BY u.full_name ORDER BY SUM(sl.line_ttc) DESC`, [...P]),
      query<{ name: string; ttc: string }>(
        `SELECT COALESCE(c.name,'Sans catégorie') name, SUM(sl.line_ttc)::text ttc
           FROM sale_lines sl JOIN sales s ON s.id=sl.sale_id
           LEFT JOIN products p ON p.id=sl.product_id
           -- Ligne sans produit (encaissement à distance, commande web/OGF) : catégorie sl.category_id.
           LEFT JOIN product_categories c ON c.id=COALESCE(p.category_id, sl.category_id)
          WHERE s.store_id=$2 AND s.organization_id=$1 AND s.status='validated' AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date=$3::date
            AND COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'
          GROUP BY COALESCE(c.name,'Sans catégorie') ORDER BY name`, [...P]),
      query<{ mode: string | null; ttc: string }>(
        // Même correction que `by_vendor` ci-dessus : exclut l'émission de
        // carte cadeau, qui gonflerait ce total au-delà du CA réel.
        `SELECT s.delivery_info->>'pickup_or_delivery' mode, SUM(sl.line_ttc)::text ttc
           FROM sale_lines sl JOIN sales s ON s.id=sl.sale_id
          WHERE s.store_id=$2 AND s.organization_id=$1 AND s.status='validated' AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date=$3::date
            AND COALESCE(sl.metadata->>'gift_card_ca_deferred','') <> 'true'
          GROUP BY s.delivery_info->>'pickup_or_delivery'`, [...P]),
      query<{ revenue: string; cost: string; lines_with_cost: string }>(
        `SELECT COALESCE(SUM(CASE WHEN p.purchase_price_ht>0 THEN sl.line_ht ELSE 0 END),0)::text revenue,
                COALESCE(SUM(CASE WHEN p.purchase_price_ht>0 THEN p.purchase_price_ht*sl.quantity ELSE 0 END),0)::text cost,
                COUNT(*) FILTER (WHERE p.purchase_price_ht>0)::text lines_with_cost
           FROM sale_lines sl JOIN sales s ON s.id=sl.sale_id
           LEFT JOIN products p ON p.id=sl.product_id
          WHERE s.store_id=$2 AND s.organization_id=$1 AND s.status='validated' AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date=$3::date`, [...P]),
      query<{ opening: string; ins: string; outs: string; deposits: string; refunds: string }>(
        `SELECT COALESCE(SUM(cs.opening_float),0)::text opening,
                COALESCE((SELECT SUM(cm.amount) FROM cash_movements cm WHERE cm.cash_session_id IN
                          (SELECT id FROM cash_sessions WHERE store_id=$2 AND (opened_at AT TIME ZONE 'Europe/Paris')::date=$3::date) AND cm.movement_type='in'),0)::text ins,
                COALESCE((SELECT SUM(cm.amount) FROM cash_movements cm WHERE cm.cash_session_id IN
                          (SELECT id FROM cash_sessions WHERE store_id=$2 AND (opened_at AT TIME ZONE 'Europe/Paris')::date=$3::date) AND cm.movement_type='out'),0)::text outs,
                COALESCE((SELECT SUM(cm.amount) FROM cash_movements cm WHERE cm.cash_session_id IN
                          (SELECT id FROM cash_sessions WHERE store_id=$2 AND (opened_at AT TIME ZONE 'Europe/Paris')::date=$3::date) AND cm.movement_type='out' AND ${depositReasonSql('cm.reason')}),0)::text deposits,
                -- Remboursements espèces (retours) : même règle que Ma Journée
                -- (sales/today/route.ts) pour que les deux écrans s'accordent.
                COALESCE((SELECT SUM(cm.amount) FROM cash_movements cm WHERE cm.cash_session_id IN
                          (SELECT id FROM cash_sessions WHERE store_id=$2 AND (opened_at AT TIME ZONE 'Europe/Paris')::date=$3::date) AND cm.movement_type='out' AND cm.reason ILIKE 'Remboursement%'),0)::text refunds
           FROM cash_sessions cs WHERE cs.organization_id=$1 AND cs.store_id=$2 AND (cs.opened_at AT TIME ZONE 'Europe/Paris')::date=$3::date`, [...P]),
      query<{ opened_at: string | null; closed_at: string | null }>(
        `SELECT MIN(opened_at)::text opened_at, MAX(closed_at)::text closed_at
           FROM cash_sessions WHERE organization_id=$1 AND store_id=$2 AND (opened_at AT TIME ZONE 'Europe/Paris')::date=$3::date`, [...P]),
      query<{ n: string }>(
        `SELECT COUNT(*)::text n FROM daily_closures WHERE organization_id=$1 AND store_id=$2 AND business_date < $3::date`, [...P]),
      // Règlements de soldes « en compte » encaissés en caisse (par mode).
      query<{ method: string; label: string | null; cnt: string; total: string }>(
        `SELECT method, label, COUNT(*)::text cnt, SUM(amount)::text total
           FROM account_settlement_payments
          WHERE store_id=$2 AND organization_id=$1 AND (created_at AT TIME ZONE 'Europe/Paris')::date=$3::date
          GROUP BY method, label ORDER BY SUM(amount) DESC`, [...P],
      ).catch(() => ({ rows: [] as { method: string; label: string | null; cnt: string; total: string }[] })),
      // Carte cadeau/bon d'achat achetée en ligne (Stripe), encaissement
      // rattaché à une session de caisse de cette boutique — voir
      // pending-store-operations.ts. Purement informatif, hors CA.
      query<{ total_cents: string }>(
        `SELECT COALESCE(SUM(pso.amount_cents),0)::text total_cents
           FROM pending_store_operations pso
          WHERE pso.organization_id=$1 AND pso.store_id=$2 AND pso.kind='online_gift_card'
            AND pso.cash_session_id IN (
              SELECT id FROM cash_sessions WHERE store_id=$2 AND (opened_at AT TIME ZONE 'Europe/Paris')::date=$3::date
            )`, [...P],
      ).catch(() => ({ rows: [] as { total_cents: string }[] })),
      loadOpeningFloat(org, store),
    ]);

  const idRow = ident.rows[0];
  const addr = idRow?.address ?? {};
  const contact = idRow?.contact ?? {};
  // En-tête = coordonnées de la BOUTIQUE (paramétrage ticket de la boutique :
  // nom commercial, adresse, téléphone), comme le ticket et la facture — et non
  // celles de l'organisation. Le pied légal (raison sociale, SIRET, TVA) reste
  // celui de l'organisation.
  const rs = await loadReceiptSettings(org, store);
  const zipCity = rs.address_zip_city?.trim()
    || [addr.zip, addr.city].filter(Boolean).join(' ')
    || null;
  const identity: DayReportIdentity = {
    name: rs.shop_name?.trim() || idRow?.store_name || idRow?.name || '',
    legal_name: idRow?.legal_name ?? null,
    line1: rs.address_line1?.trim() || addr.line1 || null,
    line2: null,
    zip: null,
    city: zipCity,
    country: addr.country ?? null,
    phone: rs.phone?.trim() || contact.phone || null,
    siret: idRow?.siret ?? null,
    siren: idRow?.siren ?? null,
    vat_number: idRow?.vat_number ?? null,
    website: contact.website ?? null,
  };

  const t = totalsR.rows[0]!;
  const ticketCount = Number(t.cnt);
  const caTtc = Number(t.ttc) - Number(creditNotesR.rows[0]?.total ?? 0);
  const revenue = Number(marginR.rows[0]?.revenue ?? 0);
  const cost = Number(marginR.rows[0]?.cost ?? 0);
  const linesWithCost = Number(marginR.rows[0]?.lines_with_cost ?? 0);

  const payments = mergePaymentRows(payR.rows);
  const settlements = mergePaymentRows(settleR.rows);

  const openingFloats = Number(floatsR.rows[0]?.opening ?? 0);
  const cashIns = Number(floatsR.rows[0]?.ins ?? 0);
  const cashOuts = Number(floatsR.rows[0]?.outs ?? 0);
  const cashSales = payments.find((p) => p.method === 'cash')?.amount ?? 0;
  const cashExpected = opts.sealed?.cash_expected != null
    ? opts.sealed.cash_expected
    : Number((openingFloats + cashSales + cashIns - cashOuts).toFixed(2));

  // Remise en banque : boutiques au fond de caisse FIXE (« toujours le même
  // montant ») — le surplus par rapport à ce montant est prélevé chaque soir,
  // sans forcément passer par le mouvement de caisse « Prélèvement » (voir
  // BankDepositModal). Si aucun prélèvement n'a été réellement enregistré ce
  // jour, on affiche quand même ce surplus sur la ligne Remise banque, et on
  // le déduit des espèces de fermeture affichées (qui redeviennent alors le
  // fond de caisse fixe) — pour que le ticket reste arithmétiquement cohérent.
  // Un prélèvement réellement enregistré prime toujours sur cette estimation.
  const recordedDeposits = Number(floatsR.rows[0]?.deposits ?? 0);
  const impliedDeposit = openingFloatSettings.mode === 'fixed'
    ? Math.max(0, Number((cashExpected - openingFloats).toFixed(2)))
    : 0;
  const remiseBanque = recordedDeposits > 0 ? recordedDeposits : impliedDeposit;
  const espacesFermeture = recordedDeposits > 0 ? cashExpected : Number((cashExpected - remiseBanque).toFixed(2));

  // Modes de vente : regroupe null → sur_place.
  const modeMap = new Map<string, number>();
  for (const r of modeR.rows) {
    const key = r.mode || 'sur_place';
    modeMap.set(key, (modeMap.get(key) ?? 0) + Number(r.ttc));
  }

  return {
    kind: opts.kind,
    identity,
    store_name: idRow?.store_name ?? '',
    journee_number: Number(jnR.rows[0]?.n ?? 0) + 1,
    opened_at: sessR.rows[0]?.opened_at ?? null,
    closed_at: opts.kind === 'Z' ? (opts.sealed?.sealed_at ?? sessR.rows[0]?.closed_at ?? null) : null,
    printed_at: opts.printedAt,
    closed_by: opts.sealed?.closed_by ?? null,
    fiscal_hash: opts.sealed?.fiscal_hash ?? null,
    totals: {
      ca_ttc: caTtc,
      ca_ht: Number(t.ht),
      ca_tva: Number(t.tva),
      ticket_count: ticketCount,
      ticket_moyen_ttc: ticketCount > 0 ? Number((caTtc / ticketCount).toFixed(2)) : 0,
      marge_brute_ht: linesWithCost > 0 ? Number((revenue - cost).toFixed(2)) : null,
      discounts_total: Number(t.disc),
      offerts_count: 0,
      offerts_total: 0,
    },
    tva_by_rate: tvaR.rows.map((r) => ({
      rate: Number(r.tax_rate), ht: Number(r.ht), tva: Number(r.tva), ttc: Number(r.ttc),
    })),
    payments,
    settlements,
    cash: {
      fonds_de_caisse: openingFloats,
      entrees_argent: cashIns,
      remboursements_especes: Number(floatsR.rows[0]?.refunds ?? 0),
      remise_banque: remiseBanque,
      remise_banque_recorded: recordedDeposits > 0,
      total_espece_fermeture: espacesFermeture,
      tiroir_sans_ticket: 0,
      counted: opts.sealed?.cash_counted ?? null,
      variance: opts.sealed?.cash_variance ?? null,
    },
    by_vendor: vendorR.rows.map((r) => ({ name: r.name, ca_ttc: Number(r.ttc) })),
    by_category: catR.rows.map((r) => ({ name: r.name, ca_ttc: Number(r.ttc) })),
    by_mode: Array.from(modeMap.entries())
      .map(([mode, ttc]) => ({ mode: MODE_LABELS[mode] ?? 'Sur place', ca_ttc: ttc }))
      .sort((a, b) => b.ca_ttc - a.ca_ttc),
    tickets: { normal_count: ticketCount, normal_total: caTtc },
    encaissements_hors_ca: {
      gift_card_sales_ttc: Number(t.gift_card_issuance_ttc),
      online_gift_card_ttc: Number(onlineGcR.rows[0]?.total_cents ?? 0) / 100,
    },
  };
}
