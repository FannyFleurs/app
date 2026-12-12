import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/guards';
import { jsonError } from '@/lib/validation/api';
import {
  type DashboardData, type KpiSet, type ProductRow, type CategoryRow,
} from '@/lib/analytics/dashboard';
import { paymentGroupLabel } from '@/lib/services/payment-labels';
import { EXCLUDE_GIFT_CARD_ISSUANCE_SQL } from '@/lib/analytics/gift-card-ca';
import { loadCaExclusions, excludeNonStoreSalesSql, pushExclusionParams } from '@/lib/analytics/store-ca-exclusions';

export const dynamic = 'force-dynamic';

const paramsSchema = z.object({
  store_id: z.string().uuid().optional().nullable(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const WEEKDAYS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

function shiftYear(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC((y as number) + delta, (m as number) - 1, d as number));
  return dt.toISOString().slice(0, 10);
}

function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  let cur = Date.UTC(fy as number, (fm as number) - 1, fd as number);
  const end = Date.UTC(ty as number, (tm as number) - 1, td as number);
  let guard = 0;
  while (cur <= end && guard < 800) {
    out.push(new Date(cur).toISOString().slice(0, 10));
    cur += 86400000;
    guard++;
  }
  return out;
}

function fmtRange(from: string, to: string): string {
  const opt: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
  const a = new Date(from + 'T00:00:00Z').toLocaleDateString('fr-FR', opt);
  const b = new Date(to + 'T00:00:00Z').toLocaleDateString('fr-FR', opt);
  return `${a} – ${b}`;
}

// La table d'historique de CA (migration 0076) peut ne pas encore exister sur
// une base non migrée : on la sonde une fois (cache module) pour ne pas casser
// le tableau de bord si elle manque.
let _hasRevHist: boolean | null = null;
async function hasRevenueHistoryTable(): Promise<boolean> {
  if (_hasRevHist !== null) return _hasRevHist;
  const r = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables WHERE table_name = 'revenue_history'
     ) AS exists`,
  );
  _hasRevHist = !!r.rows[0]?.exists;
  return _hasRevHist;
}

export async function GET(req: Request) {
  const g = await requireSession();
  if ('response' in g) return g.response;

  const url = new URL(req.url);
  const parsed = paramsSchema.safeParse({
    store_id: url.searchParams.get('store_id') || undefined,
    from: url.searchParams.get('from'),
    to:   url.searchParams.get('to'),
  });
  if (!parsed.success) return jsonError('INVALID_PARAMS', 400);
  const { store_id, from, to } = parsed.data;
  const org = g.user.organizationId;

  const pFrom = shiftYear(from, -1);
  const pTo = shiftYear(to, -1);

  // Filtre boutique optionnel. On construit deux jeux d'arguments (courant / N-1).
  const storeSql = store_id ? 'AND s.store_id = $4' : '';
  const argsCur: unknown[] = store_id ? [org, from, to, store_id] : [org, from, to];
  const argsPrev: unknown[] = store_id ? [org, pFrom, pTo, store_id] : [org, pFrom, pTo];

  // Exclusions du CA boutique (OGF, Web, Chorus, Mariage...). `excludeSql`
  // est généré à partir d'argsCur (qui reçoit les 3 tableaux d'exclusion) ;
  // argsPrev reçoit SÉPARÉMENT les mêmes 3 tableaux via pushExclusionParams,
  // sans regénérer le texte SQL — argsCur et argsPrev ont la même longueur
  // à cet instant (storeSql déjà appliqué aux deux ci-dessus), donc les
  // index $N générés pour argsCur restent valables pour argsPrev : une
  // seule chaîne SQL partagée par toutes les requêtes ci-dessous, qu'elles
  // utilisent argsCur ou argsPrev.
  const excludeNonStore = url.searchParams.get('exclude_non_store') === '1';
  const exclusions = excludeNonStore
    ? await loadCaExclusions(org)
    : { customerIds: [], paymentLabels: [], categoryIds: [] };
  const excludeSql = excludeNonStoreSalesSql(exclusions, argsCur, { alias: 's' });
  pushExclusionParams(exclusions, argsPrev);

  // ---- KPIs (courant + N-1) ------------------------------------------------
  // CA/TVA/marge calculés depuis sale_lines (PAS sales.total_ttc/ht/tva) pour
  // pouvoir EXCLURE les lignes d'émission de carte cadeau / bon d'achat :
  // leur vente est un encaissement, pas du chiffre d'affaires, tant qu'elles
  // ne sont pas dépensées (voir lib/analytics/gift-card-ca.ts). Le nombre de
  // tickets/clients reste lui au niveau VENTE, sans ce filtre : un ticket
  // contenant (ou constitué uniquement d') une carte cadeau reste un ticket,
  // même si sa contribution au CA est nulle — même règle que /api/ca/summary.
  async function kpis(args: unknown[]): Promise<KpiSet & { creditNotes: number }> {
    const s = (await query<{ tickets: number; customers: number }>(
      `SELECT COUNT(*)::int AS tickets,
              COUNT(DISTINCT customer_id)::int AS customers
         FROM sales s
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          ${excludeSql}`,
      args,
    )).rows[0]!;
    const ca = (await query<{ ca_ttc: string; ca_ht: string; tva: string }>(
      `SELECT COALESCE(SUM(sl.line_ttc),0)::text AS ca_ttc,
              COALESCE(SUM(sl.line_ht),0)::text  AS ca_ht,
              COALESCE(SUM(sl.line_tva),0)::text AS tva
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}`,
      args,
    )).rows[0]!;
    const m = (await query<{ revenue_ht: string; cost_ht: string }>(
      `SELECT COALESCE(SUM(sl.line_ht),0)::text AS revenue_ht,
              COALESCE(SUM(COALESCE(p.purchase_price_ht,0)*sl.quantity),0)::text AS cost_ht
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
         LEFT JOIN products p ON p.id = sl.product_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}`,
      args,
    )).rows[0]!;
    // Avoirs à défalquer — uniquement ceux d'un retour PARTIEL : un retour
    // TOTAL bascule sa vente d'origine en 'cancelled_by_credit_note' (quel
    // que soit son jour de validation), déjà hors du calcul `ca` ci-dessus
    // (status='validated' seulement) — le déduire ici aussi soustrairait
    // deux fois. Sans ce filtre, un avoir émis sur une vente d'une période
    // antérieure puis reconduit en nouvelle vente gonflait le CA de cette
    // nouvelle vente sans jamais déduire l'ancienne.
    const cn = (await query<{ total: string }>(
      `SELECT COALESCE(SUM(cn.amount),0)::text AS total
         FROM credit_notes cn JOIN sales s2 ON s2.id = cn.sale_id
        WHERE cn.organization_id = $1
          AND cn.status <> 'cancelled'
          AND s2.status <> 'cancelled_by_credit_note'
          AND (cn.created_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date
          ${store_id ? 'AND s2.store_id = $4' : ''}`,
      args.slice(0, store_id ? 4 : 3),
    )).rows[0]!;
    const creditNotes = Number(cn.total);
    const ca_ttc = Number(ca.ca_ttc) - creditNotes, ca_ht = Number(ca.ca_ht), tickets = Number(s.tickets);
    const marge = Number((Number(m.revenue_ht) - Number(m.cost_ht)).toFixed(2));
    return {
      ca_ttc, ca_ht, tva: Number(ca.tva), tickets, customers: Number(s.customers),
      marge,
      avg_ttc: tickets > 0 ? Number((ca_ttc / tickets).toFixed(2)) : 0,
      avg_ht:  tickets > 0 ? Number((ca_ht / tickets).toFixed(2)) : 0,
      ca_ht_real: ca_ht,
      creditNotes,
    };
  }

  // ---- Séries journalières (revenu + marge) --------------------------------
  // LEFT JOIN (pas INNER) sur sale_lines : une vente 100% carte cadeau doit
  // rester comptée dans `n` (nombre de tickets) même si elle ne contribue
  // plus rien à ttc/ht une fois ses lignes exclues — sinon elle disparaîtrait
  // du jour au lieu d'y apparaître avec un CA nul.
  async function dailyRevenue(args: unknown[]) {
    return (await query<{ d: string; ttc: string; ht: string; n: number }>(
      `SELECT (s.validated_at AT TIME ZONE 'Europe/Paris')::date::text AS d,
              COALESCE(SUM(sl.line_ttc),0)::text AS ttc,
              COALESCE(SUM(sl.line_ht),0)::text  AS ht,
              COUNT(DISTINCT s.id)::int AS n
         FROM sales s
         LEFT JOIN sale_lines sl ON sl.sale_id = s.id AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          ${excludeSql}
        GROUP BY 1`,
      args,
    )).rows;
  }
  async function dailyMarge(args: unknown[]) {
    return (await query<{ d: string; marge: string }>(
      `SELECT (s.validated_at AT TIME ZONE 'Europe/Paris')::date::text AS d,
              COALESCE(SUM(sl.line_ht - COALESCE(p.purchase_price_ht,0)*sl.quantity),0)::text AS marge
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
         LEFT JOIN products p ON p.id = sl.product_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}
        GROUP BY 1`,
      args,
    )).rows;
  }

  // ---- CA par heure --------------------------------------------------------
  async function hourly(args: unknown[]) {
    return (await query<{ h: number; ttc: string; ht: string }>(
      `SELECT EXTRACT(HOUR FROM (s.validated_at AT TIME ZONE 'Europe/Paris'))::int AS h,
              COALESCE(SUM(sl.line_ttc),0)::text AS ttc,
              COALESCE(SUM(sl.line_ht),0)::text  AS ht
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}
        GROUP BY 1`,
      args,
    )).rows;
  }

  // ---- CA par jour de semaine ---------------------------------------------
  async function weekday(args: unknown[]) {
    return (await query<{ dow: number; ttc: string; ht: string }>(
      `SELECT EXTRACT(DOW FROM (s.validated_at AT TIME ZONE 'Europe/Paris'))::int AS dow,
              COALESCE(SUM(sl.line_ttc),0)::text AS ttc,
              COALESCE(SUM(sl.line_ht),0)::text  AS ht
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}
        GROUP BY 1`,
      args,
    )).rows;
  }

  // ---- CA journalier « mélangé » pour le N-1 -------------------------------
  // Par boutique et par jour : on garde la VENTE RÉELLE si elle existe, sinon
  // la valeur importée NON additive dans revenue_history (comble les trous).
  // Un import marqué `additive` (migration 0090 — ex. CA boutique physique
  // d'une migration en plusieurs étapes, à additionner au CA web/OGF déjà
  // réel) s'ajoute lui TOUJOURS, qu'il y ait ou non déjà une vente ce jour-là.
  // Puis on somme par jour (toutes boutiques du périmètre). Sert au
  // comparatif N-1 même avant HelloPos, et quelle que soit la caisse (donnée
  // au niveau organisation / boutique).
  async function blendedDaily(args: unknown[]) {
    const storeSales = store_id ? 'AND s.store_id = $4' : '';
    const storeHist = store_id ? 'AND rh.store_id = $4' : '';
    return (await query<{ d: string; ttc: string; ht: string; n: number }>(
      `WITH r AS (
         SELECT s.store_id AS store_id,
                (s.validated_at AT TIME ZONE 'Europe/Paris')::date AS d,
                COALESCE(SUM(sl.line_ttc), 0) AS ttc, COALESCE(SUM(sl.line_ht), 0) AS ht,
                COUNT(DISTINCT s.id) AS n
           FROM sales s
           LEFT JOIN sale_lines sl ON sl.sale_id = s.id AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          WHERE s.organization_id = $1 AND s.status = 'validated'
            AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSales}
            -- L'historique importé (h_fill/h_add ci-dessous) n'a pas la
            -- granularité client/paiement/catégorie : il n'est PAS filtré
            -- par les exclusions, seules les vraies ventes le sont ici.
            ${excludeSql}
          GROUP BY 1, 2
       ),
       h_fill AS (
         SELECT rh.store_id AS store_id, rh.day AS d,
                rh.ca_ttc AS ttc, rh.ca_ht AS ht, rh.tickets AS n
           FROM revenue_history rh
          WHERE rh.organization_id = $1
            AND rh.day BETWEEN $2::date AND $3::date ${storeHist}
            AND rh.additive = FALSE
       ),
       h_add AS (
         SELECT rh.store_id AS store_id, rh.day AS d,
                rh.ca_ttc AS ttc, rh.ca_ht AS ht, rh.tickets AS n
           FROM revenue_history rh
          WHERE rh.organization_id = $1
            AND rh.day BETWEEN $2::date AND $3::date ${storeHist}
            AND rh.additive = TRUE
       ),
       base AS (
         SELECT COALESCE(r.d, h_fill.d) AS d,
                CASE WHEN r.store_id IS NOT NULL THEN r.ttc ELSE h_fill.ttc END AS ttc,
                CASE WHEN r.store_id IS NOT NULL THEN r.ht  ELSE h_fill.ht  END AS ht,
                CASE WHEN r.store_id IS NOT NULL THEN r.n   ELSE h_fill.n   END AS n
           FROM r FULL OUTER JOIN h_fill ON r.store_id = h_fill.store_id AND r.d = h_fill.d
       ),
       combined AS (
         SELECT d, ttc, ht, n FROM base
         UNION ALL
         SELECT d, ttc, ht, n FROM h_add
       )
       SELECT d::text AS d,
              COALESCE(SUM(ttc), 0)::text AS ttc,
              COALESCE(SUM(ht), 0)::text  AS ht,
              COALESCE(SUM(n), 0)::int    AS n
         FROM combined
        GROUP BY d`,
      args,
    )).rows;
  }

  // Exécution (courant + N-1 en parallèle par bloc).
  const [
    curKpi, prevKpiSales,
    curRev, prevRev, curMarge, prevMarge,
    curHour, prevHour, curWd, prevWd,
    payRows, tvaRows, prodRows, catRows,
  ] = await Promise.all([
    kpis(argsCur), kpis(argsPrev),
    dailyRevenue(argsCur), dailyRevenue(argsPrev), dailyMarge(argsCur), dailyMarge(argsPrev),
    hourly(argsCur), hourly(argsPrev), weekday(argsCur), weekday(argsPrev),
    // Moyens de paiement (encaissé, TTC) — période courante.
    query<{ method: string; label: string | null; amount: string }>(
      `SELECT pay.method, pay.label, COALESCE(SUM(pay.amount),0)::text AS amount
         FROM payments pay JOIN sales s ON s.id = pay.sale_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          ${excludeSql}
        GROUP BY pay.method, pay.label
        ORDER BY 3 DESC`,
      argsCur,
    ),
    // Détail TVA (courant). Exclut les lignes carte cadeau : sans ça, leur
    // valeur faciale (TVA 0%, voir gift-card-ca.ts) gonflerait la tranche
    // « 0 % » avec un montant qui n'est pas une vente détaxée réelle.
    query<{ rate: string; base_ht: string; tva: string; ttc: string }>(
      `SELECT sl.tax_rate::text AS rate,
              COALESCE(SUM(sl.line_ht),0)::text  AS base_ht,
              COALESCE(SUM(sl.line_tva),0)::text AS tva,
              COALESCE(SUM(sl.line_ttc),0)::text AS ttc
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}
        GROUP BY sl.tax_rate ORDER BY sl.tax_rate`,
      argsCur,
    ),
    // Produits (courant) — triés par CA TTC décroissant. Exclut les lignes
    // carte cadeau : ce n'est pas un produit vendu, sa valeur faciale n'est
    // pas du CA tant qu'elle n'est pas dépensée.
    query<{ label: string; qty: string; ttc: string; ht: string }>(
      `SELECT sl.label,
              COALESCE(SUM(sl.quantity),0)::text AS qty,
              COALESCE(SUM(sl.line_ttc),0)::text AS ttc,
              COALESCE(SUM(sl.line_ht),0)::text  AS ht
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}
        GROUP BY sl.label ORDER BY SUM(sl.line_ttc) DESC`,
      argsCur,
    ),
    // Ventes par catégorie (courant) — via le produit rattaché à la ligne,
    // ou sl.category_id pour une ligne sans produit (commande web/OGF —
    // order-intake.ts). Une ligne sans aucune des deux tombe dans
    // « Sans catégorie ». Exclut les lignes carte cadeau (pas du CA).
    query<{ label: string; ttc: string; ht: string }>(
      `SELECT COALESCE(c.name, 'Sans catégorie') AS label,
              COALESCE(SUM(sl.line_ttc),0)::text AS ttc,
              COALESCE(SUM(sl.line_ht),0)::text  AS ht
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
         LEFT JOIN products p ON p.id = sl.product_id
         LEFT JOIN product_categories c ON c.id = COALESCE(p.category_id, sl.category_id)
        WHERE s.organization_id = $1 AND s.status = 'validated'
          AND (s.validated_at AT TIME ZONE 'Europe/Paris')::date BETWEEN $2::date AND $3::date ${storeSql}
          AND ${EXCLUDE_GIFT_CARD_ISSUANCE_SQL}
          ${excludeSql}
        GROUP BY COALESCE(c.name, 'Sans catégorie') ORDER BY SUM(sl.line_ttc) DESC`,
      argsCur,
    ),
  ]);

  // ---- Assemblage des séries journalières (alignées par index de jour) -----
  const curDays = eachDay(from, to);
  const prevDays = eachDay(pFrom, pTo);
  const n = curDays.length;

  const revMap = (rows: { d: string; ttc: string; ht: string; n: number }[]) =>
    new Map(rows.map((r) => [r.d, r]));
  const margeMap = (rows: { d: string; marge: string }[]) =>
    new Map(rows.map((r) => [r.d, Number(r.marge)]));

  const cr = revMap(curRev), pr = revMap(prevRev);
  const cm = margeMap(curMarge), pm = margeMap(prevMarge);

  // N-1 enrichi par l'historique importé (si la table existe). On remplace la
  // série journalière N-1 et les totaux CA / tickets / ticket moyen par la
  // version « mélangée » (ventes réelles prioritaires, import pour les trous).
  // La marge et le nombre de clients N-1 restent issus des ventes réelles :
  // l'historique importé ne les contient pas.
  let prevKpi = prevKpiSales;
  let prevByDay = pr;
  if (await hasRevenueHistoryTable()) {
    const blended = await blendedDaily(argsPrev);
    if (blended.length > 0) {
      prevByDay = new Map(blended.map((b) => [b.d, { d: b.d, ttc: b.ttc, ht: b.ht, n: b.n }]));
      const tot = blended.reduce(
        (a, b) => ({ ttc: a.ttc + Number(b.ttc), ht: a.ht + Number(b.ht), n: a.n + Number(b.n) }),
        { ttc: 0, ht: 0, n: 0 },
      );
      // tot.ttc vient de dailyRevenue()/revenue_history, qui ne connaît pas
      // les avoirs — reconduire la déduction de prevKpiSales.creditNotes ici,
      // sous peine de la perdre (même raison que ci-dessous pour curKpiFinal).
      const ttcNet = tot.ttc - prevKpiSales.creditNotes;
      prevKpi = {
        ...prevKpiSales,
        ca_ttc: Number(ttcNet.toFixed(2)),
        ca_ht: Number(tot.ht.toFixed(2)),
        tickets: tot.n,
        avg_ttc: tot.n > 0 ? Number((ttcNet / tot.n).toFixed(2)) : 0,
        avg_ht: tot.n > 0 ? Number((tot.ht / tot.n).toFixed(2)) : 0,
      };
    }
  }

  // CA COURANT enrichi de l'historique importé : pour les mois ANTÉRIEURS au
  // déploiement (aucune vente POS), le CA importé compte comme réel. Même règle
  // que le N-1 : ventes réelles prioritaires, import pour les jours sans vente.
  // Seul le CA (TTC/HT/tickets/ticket moyen) est concerné ; marge, TVA,
  // paiements, clients restent issus des ventes réelles (absents de l'import).
  let curKpiFinal = curKpi;
  let curByDay = cr;
  if (await hasRevenueHistoryTable()) {
    const blendedCur = await blendedDaily(argsCur);
    if (blendedCur.length > 0) {
      curByDay = new Map(blendedCur.map((b) => [b.d, { d: b.d, ttc: b.ttc, ht: b.ht, n: b.n }]));
      const tot = blendedCur.reduce(
        (a, b) => ({ ttc: a.ttc + Number(b.ttc), ht: a.ht + Number(b.ht), n: a.n + Number(b.n) }),
        { ttc: 0, ht: 0, n: 0 },
      );
      // tot.ttc vient de dailyRevenue()/revenue_history, qui ne connaît pas
      // les avoirs — sans reconduire ici la déduction déjà faite dans
      // curKpi.ca_ttc, ce blocage l'écrase silencieusement et fait
      // réapparaître le CA d'un avoir pourtant déjà défalqué.
      const ttcNet = tot.ttc - curKpi.creditNotes;
      curKpiFinal = {
        ...curKpi,
        ca_ttc: Number(ttcNet.toFixed(2)),
        ca_ht: Number(tot.ht.toFixed(2)),
        tickets: tot.n,
        avg_ttc: tot.n > 0 ? Number((ttcNet / tot.n).toFixed(2)) : 0,
        avg_ht: tot.n > 0 ? Number((tot.ht / tot.n).toFixed(2)) : 0,
      };
    }
  }

  const labels: string[] = [];
  const ca_ttc: number[] = [], ca_ht: number[] = [];
  const ticket_ttc: number[] = [], ticket_ht: number[] = [];
  const marge: number[] = [];
  const prev_ca_ttc: number[] = [], prev_ca_ht: number[] = [];
  const prev_ticket_ttc: number[] = [], prev_ticket_ht: number[] = [];
  const prev_marge: number[] = [];

  for (let i = 0; i < n; i++) {
    const cd = curDays[i]!;
    const pd = prevDays[i] ?? '';
    labels.push(new Date(cd + 'T00:00:00Z').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' }));
    const c = curByDay.get(cd); const p = prevByDay.get(pd);
    const cTtc = c ? Number(c.ttc) : 0, cHt = c ? Number(c.ht) : 0, cN = c ? c.n : 0;
    const pTtc = p ? Number(p.ttc) : 0, pHt = p ? Number(p.ht) : 0, pN = p ? p.n : 0;
    ca_ttc.push(cTtc); ca_ht.push(cHt);
    ticket_ttc.push(cN > 0 ? Number((cTtc / cN).toFixed(2)) : 0);
    ticket_ht.push(cN > 0 ? Number((cHt / cN).toFixed(2)) : 0);
    marge.push(cm.get(cd) ?? 0);
    prev_ca_ttc.push(pTtc); prev_ca_ht.push(pHt);
    prev_ticket_ttc.push(pN > 0 ? Number((pTtc / pN).toFixed(2)) : 0);
    prev_ticket_ht.push(pN > 0 ? Number((pHt / pN).toFixed(2)) : 0);
    prev_marge.push(pm.get(pd) ?? 0);
  }

  // ---- Heures (0..23) ------------------------------------------------------
  const curH = new Map(curHour.map((r) => [r.h, r]));
  const prevH = new Map(prevHour.map((r) => [r.h, r]));
  const hourlyOut = Array.from({ length: 24 }, (_, h) => {
    const c = curH.get(h); const p = prevH.get(h);
    return {
      hour: h,
      ca_ttc: c ? Number(c.ttc) : 0, ca_ht: c ? Number(c.ht) : 0,
      prev_ca_ttc: p ? Number(p.ttc) : 0, prev_ca_ht: p ? Number(p.ht) : 0,
    };
  });

  // ---- Jours de semaine (Dim..Sam) ----------------------------------------
  const curW = new Map(curWd.map((r) => [r.dow, r]));
  const prevW = new Map(prevWd.map((r) => [r.dow, r]));
  const weekdayOut = Array.from({ length: 7 }, (_, dow) => {
    const c = curW.get(dow); const p = prevW.get(dow);
    return {
      dow, label: WEEKDAYS[dow]!,
      ca_ttc: c ? Number(c.ttc) : 0, ca_ht: c ? Number(c.ht) : 0,
      prev_ca_ttc: p ? Number(p.ttc) : 0, prev_ca_ht: p ? Number(p.ht) : 0,
    };
  });

  // Regroupe par libellé AFFICHÉ (pas la seule valeur brute de payments.label
  // en base) : sinon une période à cheval sur l'introduction de
  // payments.label (certaines lignes label=NULL) affichait "Espèces" deux
  // fois, et un avoir/une carte cadeau par paiement individuel (le ticket
  // suffixe le libellé de sa référence, ex. "Avoir A3F821") ne se regroupait
  // jamais sous un seul total — voir lib/services/payment-labels.ts.
  const paymentsByKey = new Map<string, { method: string; label: string; amount: number }>();
  for (const r of payRows.rows) {
    const amount = Number(r.amount);
    if (amount === 0) continue;
    const label = paymentGroupLabel(r.method, r.label);
    const key = `${r.method}\u0000${label}`;
    const cur = paymentsByKey.get(key);
    if (cur) cur.amount += amount;
    else paymentsByKey.set(key, { method: r.method, label, amount });
  }
  const payments = Array.from(paymentsByKey.values()).sort((a, b) => b.amount - a.amount);

  const tva = tvaRows.rows.map((r) => ({
    rate: Number(r.rate), base_ht: Number(r.base_ht), tva: Number(r.tva), ttc: Number(r.ttc),
  }));

  const products: ProductRow[] = prodRows.rows.map((r) => ({
    label: r.label, qty: Number(r.qty), ca_ttc: Number(r.ttc), ca_ht: Number(r.ht),
  }));

  const categories: CategoryRow[] = catRows.rows
    .filter((r) => Number(r.ttc) !== 0 || Number(r.ht) !== 0)
    .map((r) => ({ label: r.label, ca_ttc: Number(r.ttc), ca_ht: Number(r.ht) }));

  const data: DashboardData = {
    period: { from, to },
    prevPeriod: { from: pFrom, to: pTo },
    periodLabel: fmtRange(from, to),
    prevLabel: fmtRange(pFrom, pTo),
    summary: {
      current: (({ creditNotes, ...rest }) => rest)(curKpiFinal),
      prev: (({ creditNotes, ...rest }) => rest)(prevKpi),
    },
    daily: {
      labels, ca_ttc, ca_ht, ticket_ttc, ticket_ht, marge,
      prev_ca_ttc, prev_ca_ht, prev_ticket_ttc, prev_ticket_ht, prev_marge,
    },
    hourly: hourlyOut,
    weekday: weekdayOut,
    payments,
    tva,
    products,
    categories,
  };

  return NextResponse.json(data);
}
