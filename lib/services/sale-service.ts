import { withTransaction } from '@/lib/db/client';
import { FiscalCore } from '@/lib/fiscal/core';
import { CashSessionService } from './cash-session-service';
import { isSharedFloat } from '@/lib/settings/cash-server';
import {
  computeLine,
  computeTotals,
  round2,
  type LineComputed,
} from './money';
import { generateEan13 } from './ean';
import { loyaltyGroupKey, type LoyaltySettings } from '@/lib/settings/pos-ui';
import { loyaltyGroupReady } from './loyalty-schema';
import { STOCK_TRACKED_SQL } from './stock-tracking';
import { recordAccountMovement } from './customer-account-ledger';
import type { PoolClient } from 'pg';

export interface SaleLineInput {
  product_id?: string | null;
  variant_id?: string | null;
  label: string;
  unit_price_ttc: number;
  quantity: number;
  discount_amount?: number;
  tax_rate: number;
  tax_rate_code: string;
  metadata?: Record<string, unknown>;
  /**
   * Catégorie résolue à l'origine pour une ligne SANS produit (commande
   * web/OGF — voir order-intake.ts/resolveCategoryId). À transmettre tel
   * quel à chaque resynchronisation : setLines REMPLACE toutes les lignes
   * de la vente à chaque appel (DELETE puis réinsertion), donc un appelant
   * qui omettrait ce champ effacerait silencieusement la catégorie déjà
   * résolue — c'est exactement le bug que ce champ corrige.
   */
  category_id?: string | null;
}

export interface SalePaymentInput {
  method:
    | 'cash'
    | 'card'
    | 'check'
    | 'transfer'
    | 'gift_card'
    | 'credit_note'
    | 'deferred'
    | 'other'
    | 'payment_link'
    | 'loyalty';
  amount: number;
  given_amount?: number;
  reference?: string;
  /** Libellé exact du mode de règlement choisi, figé pour cette vente. */
  label?: string;
}

export interface CreateDraftArgs {
  organizationId: string;
  storeId: string;
  registerId: string;
  userId: string;
  customerId?: string | null;
  /** Ventes hors-ligne : idempotence + horodatage réel de l'encaissement. */
  clientRef?: string | null;
  occurredAt?: string | null;
}

export class SaleService {
  /** Crée un panier brouillon. Une vente est rattachée à la session caisse ouverte. */
  static async createDraft(args: CreateDraftArgs): Promise<{ id: string }> {
    return withTransaction(async (client) => {
      // Session ouverte qui fait foi pour ce poste, en tenant compte du fonds
      // commun : en fonds commun c'est la session de la BOUTIQUE (ouverte par
      // n'importe quel poste), sinon celle du poste. Résolue exactement comme à
      // l'affichage de la caisse (GET /api/cash-sessions), pour qu'une caisse
      // affichée « ouverte » ne refuse jamais la création d'une vente.
      const shared = await isSharedFloat(args.organizationId, args.storeId, client);
      const openSessionId = await CashSessionService.resolveOpenSessionId({
        storeId: args.storeId,
        registerId: args.registerId,
        shared,
        client,
      });
      if (!openSessionId) {
        const err = new Error('NO_OPEN_CASH_SESSION');
        (err as Error & { status?: number }).status = 400;
        throw err;
      }

      const res = await client.query<{ id: string }>(
        `INSERT INTO sales
           (organization_id, store_id, register_id, cash_session_id, user_id, customer_id, status,
            client_ref, occurred_at)
         VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8)
         RETURNING id`,
        [
          args.organizationId,
          args.storeId,
          args.registerId,
          openSessionId,
          args.userId,
          args.customerId ?? null,
          args.clientRef ?? null,
          args.occurredAt ?? null,
        ],
      );
      return { id: res.rows[0]!.id };
    });
  }

  /** Remplace les lignes du panier (recalcule les totaux). */
  static async setLines(
    saleId: string,
    organizationId: string,
    lines: SaleLineInput[],
  ): Promise<{ totals: ReturnType<typeof computeTotals> }> {
    return withTransaction(async (client) => {
      const saleRes = await client.query<{ status: string }>(
        `SELECT status FROM sales WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [saleId, organizationId],
      );
      if (saleRes.rowCount === 0) throw new Error('SALE_NOT_FOUND');
      if (saleRes.rows[0]!.status !== 'draft' && saleRes.rows[0]!.status !== 'on_hold') {
        throw new Error('SALE_NOT_EDITABLE');
      }

      const computed: LineComputed[] = lines.map((l) =>
        computeLine({
          unitPriceTtc: l.unit_price_ttc,
          quantity: l.quantity,
          discountAmount: l.discount_amount,
          taxRate: l.tax_rate,
        }),
      );
      const totals = computeTotals(computed);

      await client.query(`DELETE FROM sale_lines WHERE sale_id = $1`, [saleId]);
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        const c = computed[i]!;
        await client.query(
          `INSERT INTO sale_lines
            (organization_id, sale_id, line_index, product_id, variant_id,
             label, unit_price_ttc, quantity, discount_amount,
             tax_rate, tax_rate_code, line_ht, line_tva, line_ttc, metadata,
             category_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            organizationId,
            saleId,
            i,
            l.product_id ?? null,
            l.variant_id ?? null,
            l.label,
            c.unit_price_ttc,
            c.quantity,
            c.discount_amount,
            c.tax_rate,
            l.tax_rate_code,
            c.line_ht,
            c.line_tva,
            c.line_ttc,
            JSON.stringify(l.metadata ?? {}),
            l.category_id ?? null,
          ],
        );
      }

      await client.query(
        `UPDATE sales SET
           total_ht = $2, total_tva = $3, total_ttc = $4,
           total_discount = $5, tva_breakdown = $6, updated_at = now()
         WHERE id = $1`,
        [
          saleId,
          totals.total_ht,
          totals.total_tva,
          totals.total_ttc,
          totals.total_discount,
          JSON.stringify(totals.tva_breakdown),
        ],
      );

      return { totals };
    });
  }

  /** Met le panier en attente avec un libellé. */
  static async hold(saleId: string, organizationId: string, label: string) {
    return withTransaction(async (client) => {
      await client.query(
        `UPDATE sales SET status = 'on_hold', held_label = $3, updated_at = now()
         WHERE id = $1 AND organization_id = $2 AND status IN ('draft','on_hold')`,
        [saleId, organizationId, label],
      );
    });
  }

  /**
   * Encaisse une vente :
   *   1. lock + validations
   *   2. insertion paiements (vérification somme = total_ttc)
   *   3. réservation du numéro de ticket
   *   4. FiscalCore.recordEvent (hash chain, grand total)
   *   5. snapshot ticket dans receipts
   *   6. passage status = validated
   */
  static async validate(args: {
    saleId: string;
    organizationId: string;
    userId: string;
    payments: SalePaymentInput[];
    /** Si > 0, somme en € débitée du compte fidélité du client */
    loyaltyRedemptionAmount?: number;
  }): Promise<{
    saleId: string;
    receiptNumber: string;
    fiscalHash: string;
    fiscalEventId: string;
    receiptId: string;
    snapshot: Record<string, unknown>;
    loyalty?: { earned: number; redeemed: number; new_balance: number } | null;
    stock_movements?: number;
    /** Cartes cadeaux / bons d'achat effectivement émis par cette vente. */
    gift_cards_issued: Array<{ id: string; code: string; amount: number; kind: string }>;
  }> {
    return withTransaction(async (client) => {
      // 1. Lock vente + sanity checks
      const saleRes = await client.query<{
        id: string;
        organization_id: string;
        store_id: string;
        register_id: string;
        cash_session_id: string;
        customer_id: string | null;
        status: string;
        total_ttc: string;
        total_ht: string;
        total_tva: string;
        total_discount: string;
        tva_breakdown: unknown;
      }>(
        `SELECT * FROM sales WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [args.saleId, args.organizationId],
      );
      if (saleRes.rowCount === 0) throw new Error('SALE_NOT_FOUND');
      const sale = saleRes.rows[0]!;
      if (sale.status === 'validated') {
        throw new Error('SALE_ALREADY_VALIDATED');
      }
      if (sale.status !== 'draft' && sale.status !== 'on_hold') {
        throw new Error('SALE_NOT_VALIDATABLE');
      }

      // La session de caisse doit être OUVERTE pour sceller. Si la journée a
      // été clôturée entre la création du brouillon et l'encaissement :
      //   - si le poste a été ROUVERT (nouvelle session), on y rattache la
      //     vente (le brouillon survit à la clôture) ;
      //   - sinon on refuse : il faut rouvrir la caisse avant d'encaisser.
      const sess = await client.query<{ status: string }>(
        `SELECT status FROM cash_sessions WHERE id = $1`,
        [sale.cash_session_id],
      );
      if (!sess.rows[0] || sess.rows[0].status !== 'open') {
        // Rattachement à la session ROUVERTE, résolue comme partout ailleurs
        // (fonds commun => session de la boutique, sinon session du poste) :
        // une caisse rouverte sur un autre poste de la même boutique doit
        // pouvoir sceller ce brouillon.
        const shared = await isSharedFloat(args.organizationId, sale.store_id, client);
        const reopenId = await CashSessionService.resolveOpenSessionId({
          storeId: sale.store_id,
          registerId: sale.register_id,
          shared,
          client,
        });
        if (!reopenId) {
          const err = new Error('CASH_SESSION_CLOSED');
          (err as Error & { status?: number }).status = 409;
          throw err;
        }
        await client.query(
          `UPDATE sales SET cash_session_id = $1 WHERE id = $2`,
          [reopenId, sale.id],
        );
        sale.cash_session_id = reopenId;
      }

      const totalTtc = Number(sale.total_ttc);
      // Un total NÉGATIF n'a pas de sens ici. En revanche une vente à 0 €
      // (entièrement remisée / offerte) est légitime : elle est scellée sans
      // règlement. On distingue « panier vide » (aucune ligne → SALE_EMPTY,
      // vérifié plus bas) d'un « total 0 € avec des lignes ».
      if (totalTtc < 0) throw new Error('SALE_EMPTY');

      // Vérifie la somme des paiements. Pour une vente à 0 €, aucun règlement
      // n'est requis (tableau de paiements vide autorisé).
      if (totalTtc > 0) {
        const sumPayments = args.payments.reduce((s, p) => s + Number(p.amount), 0);
        if (Math.abs(sumPayments - totalTtc) > 0.005) {
          throw new Error('PAYMENTS_MISMATCH');
        }
      }

      // Règlement « Fidélité » : c'est un moyen de paiement adossé au compte du
      // client. Sans client rattaché, impossible d'en débiter le solde.
      const loyaltyTendered = round2(
        args.payments.filter((p) => p.method === 'loyalty').reduce((s, p) => s + Number(p.amount), 0),
      );
      if (loyaltyTendered > 0 && !sale.customer_id) {
        throw new Error('LOYALTY_NO_CUSTOMER');
      }

      const linesRes = await client.query(
        `SELECT line_index, product_id, variant_id, label,
                unit_price_ttc, quantity, discount_amount, tax_rate, tax_rate_code,
                line_ht, line_tva, line_ttc, metadata
           FROM sale_lines WHERE sale_id = $1 ORDER BY line_index`,
        [sale.id],
      );
      // Panier réellement vide : rien à sceller.
      if (linesRes.rowCount === 0) throw new Error('SALE_EMPTY');

      // 2. Paiements
      for (const p of args.payments) {
        // Pré-validation et débit des avoirs et cartes cadeaux
        if (p.method === 'credit_note') {
          if (!p.reference) throw new Error('CREDIT_NOTE_REFERENCE_REQUIRED');
          const cnRes = await client.query<{
            id: string; amount: string; used_amount: string; status: string;
          }>(
            `SELECT id, amount::text, used_amount::text, status
               FROM credit_notes
              WHERE organization_id = $1 AND number = $2 FOR UPDATE`,
            [args.organizationId, p.reference],
          );
          if (cnRes.rowCount === 0) throw new Error('CREDIT_NOTE_NOT_FOUND');
          const cn = cnRes.rows[0]!;
          if (cn.status === 'used' || cn.status === 'cancelled') {
            throw new Error('CREDIT_NOTE_NOT_USABLE');
          }
          const remaining = Number(cn.amount) - Number(cn.used_amount);
          if (p.amount > remaining + 0.005) throw new Error('CREDIT_NOTE_INSUFFICIENT');
          const newUsed = Number((Number(cn.used_amount) + p.amount).toFixed(2));
          const newStatus = newUsed >= Number(cn.amount) - 0.005 ? 'used' : 'partially_used';
          await client.query(
            `UPDATE credit_notes SET used_amount = $1, status = $2
              WHERE id = $3`,
            [newUsed, newStatus, cn.id],
          );
        } else if (p.method === 'gift_card') {
          if (!p.reference) throw new Error('GIFT_CARD_REFERENCE_REQUIRED');
          const gcRes = await client.query<{
            id: string; balance: string; status: string; expires_at: string | null;
          }>(
            `SELECT id, balance::text, status, expires_at
               FROM gift_cards
              WHERE organization_id = $1 AND code = $2 FOR UPDATE`,
            [args.organizationId, p.reference],
          );
          if (gcRes.rowCount === 0) throw new Error('GIFT_CARD_NOT_FOUND');
          const gc = gcRes.rows[0]!;
          if (gc.status !== 'active' && gc.status !== 'partially_used') {
            throw new Error('GIFT_CARD_NOT_USABLE');
          }
          if (gc.expires_at && new Date(gc.expires_at).getTime() < Date.now()) {
            throw new Error('GIFT_CARD_EXPIRED');
          }
          const balance = Number(gc.balance);
          if (p.amount > balance + 0.005) throw new Error('GIFT_CARD_INSUFFICIENT');
          const newBalance = Number((balance - p.amount).toFixed(2));
          const newStatus = newBalance <= 0.005 ? 'used' : 'partially_used';
          await client.query(
            `UPDATE gift_cards SET balance = $1, status = $2 WHERE id = $3`,
            [newBalance, newStatus, gc.id],
          );
          await client.query(
            `INSERT INTO gift_card_movements
               (organization_id, gift_card_id, movement_type, amount_delta,
                balance_after, sale_id, user_id)
             VALUES ($1,$2,'use',$3,$4,$5,$6)`,
            [
              args.organizationId, gc.id, -p.amount, newBalance,
              sale.id, args.userId,
            ],
          );
        }

        const change = p.given_amount != null ? Number((p.given_amount - p.amount).toFixed(2)) : null;
        await client.query(
          `INSERT INTO payments
             (organization_id, sale_id, method, amount, given_amount, change_amount, reference, user_id, label)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            args.organizationId,
            sale.id,
            p.method,
            p.amount,
            p.given_amount ?? null,
            change,
            p.reference ?? null,
            args.userId,
            p.label ?? null,
          ],
        );

        // "En compte" (deferred) → débite le solde du client (négatif).
        // Le solde devient positif quand le client règle son ardoise plus tard.
        // Interdit sur une vente anonyme : sans client, la créance n'a pas de
        // porteur (sinon la vente serait scellée « payée » sans dette).
        if (p.method === 'deferred' && !sale.customer_id) {
          throw new Error('DEFERRED_REQUIRES_CUSTOMER');
        }
        if (p.method === 'deferred' && sale.customer_id) {
          try {
            const bal = await client.query<{ account_balance: string }>(
              `UPDATE customers
                  SET account_balance = COALESCE(account_balance, 0) - $2,
                      updated_at = now()
                WHERE id = $1
              RETURNING account_balance::text`,
              [sale.customer_id, p.amount],
            );
            await recordAccountMovement(client, {
              organizationId: args.organizationId, customerId: sale.customer_id, storeId: sale.store_id,
              movementType: 'sale_deferred', amountDelta: -p.amount,
              balanceAfter: Number(bal.rows[0]?.account_balance ?? 0),
              saleId: sale.id, userId: args.userId,
            });
          } catch (e) {
            // On ne tolère QUE le cas « colonne absente » (migration 0012 pas
            // appliquée, code 42703). Toute autre erreur doit faire échouer
            // la transaction — sinon la vente serait scellée « payée » sans
            // que l'ardoise du client soit débitée (dette non enregistrée).
            if ((e as { code?: string }).code !== '42703') throw e;
          }
        }
      }

      // 2.b Émission des cartes cadeaux VENDUES dans ce panier.
      //   Une ligne « carte cadeau » (metadata.gift_card === true, product_id
      //   null) matérialise l'ACHAT d'une carte : on crée ici la carte réelle
      //   (code EAN-13 interne, solde = montant), rattachée à la vente, DANS LA
      //   MÊME transaction que le scellement fiscal. On inline la création (au
      //   lieu d'appeler GiftCardService.create qui ouvrirait sa propre
      //   transaction) pour rester atomique avec la vente. Le code émis est
      //   réinjecté dans la metadata de la ligne, donc dans le snapshot/ticket.
      //   Aucun impact sur les totaux ni sur le calcul fiscal (déjà figés).
      const giftCardsIssued: Array<{ id: string; code: string; amount: number; kind: string }> = [];
      // Détection runtime des colonnes acheteur optionnelles (migration 0006) :
      // on ne la fait qu'une fois, et seulement s'il y a au moins une carte.
      let giftBuyerColsChecked = false;
      let hasBuyerCols = false;
      // Détection runtime de la colonne `kind` (migration 0054), même principe :
      // une seule vérification, mise en cache. Si absente, on n'insère pas la
      // colonne (le code reste fonctionnel avant l'application de la migration).
      let giftKindColChecked = false;
      let hasKindCol = false;
      for (const row of linesRes.rows as Array<{
        line_index: number;
        unit_price_ttc: string | number;
        quantity: string | number;
        metadata: Record<string, unknown> | null;
      }>) {
        const meta = (row.metadata ?? {}) as Record<string, unknown>;
        if (meta.gift_card !== true) continue;
        // Carte cadeau (défaut) vs bon d'achat (voucher). Les deux types de
        // lignes portent gift_card:true ; seul `kind` les distingue.
        const kind = meta.kind === 'voucher' ? 'voucher' : 'gift_card';
        const face = round2(Number(row.unit_price_ttc) * Number(row.quantity));
        if (face <= 0) continue;

        // Code EAN-13 unique (préfixe interne 29), avec quelques essais.
        let code = '';
        for (let i = 0; i < 6; i++) {
          const candidate = generateEan13('29');
          const exists = await client.query(
            `SELECT 1 FROM gift_cards WHERE code = $1`,
            [candidate],
          );
          if (exists.rowCount === 0) { code = candidate; break; }
        }
        if (!code) throw new Error('GIFT_CARD_CODE_FAILED');

        if (!giftBuyerColsChecked) {
          const colsRes = await client.query<{ column_name: string }>(
            `SELECT column_name FROM information_schema.columns
              WHERE table_name = 'gift_cards'
                AND column_name IN ('buyer_name','buyer_phone','buyer_email')`,
          );
          hasBuyerCols = colsRes.rowCount === 3;
          giftBuyerColsChecked = true;
        }
        if (!giftKindColChecked) {
          const kindColRes = await client.query<{ column_name: string }>(
            `SELECT column_name FROM information_schema.columns
              WHERE table_name = 'gift_cards' AND column_name = 'kind'`,
          );
          hasKindCol = (kindColRes.rowCount ?? 0) > 0;
          giftKindColChecked = true;
        }

        // Validité par défaut : 1 an à compter de l'émission (cf. GiftCardService).
        const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
        let gcIns;
        if (hasBuyerCols) {
          gcIns = hasKindCol
            ? await client.query<{ id: string }>(
                `INSERT INTO gift_cards
                   (organization_id, code, initial_amount, balance,
                    expires_at, buyer_id, beneficiary_id,
                    buyer_name, buyer_phone, buyer_email, status, sale_id, kind)
                 VALUES ($1,$2,$3,$3,$4,$5,$6,NULL,NULL,NULL,'active',$7,$8)
                 RETURNING id`,
                [
                  args.organizationId, code, face,
                  expiresAt, sale.customer_id, sale.customer_id, sale.id, kind,
                ],
              )
            : await client.query<{ id: string }>(
                `INSERT INTO gift_cards
                   (organization_id, code, initial_amount, balance,
                    expires_at, buyer_id, beneficiary_id,
                    buyer_name, buyer_phone, buyer_email, status, sale_id)
                 VALUES ($1,$2,$3,$3,$4,$5,$6,NULL,NULL,NULL,'active',$7)
                 RETURNING id`,
                [
                  args.organizationId, code, face,
                  expiresAt, sale.customer_id, sale.customer_id, sale.id,
                ],
              );
        } else {
          gcIns = hasKindCol
            ? await client.query<{ id: string }>(
                `INSERT INTO gift_cards
                   (organization_id, code, initial_amount, balance,
                    expires_at, buyer_id, beneficiary_id, status, sale_id, kind)
                 VALUES ($1,$2,$3,$3,$4,$5,$6,'active',$7,$8)
                 RETURNING id`,
                [
                  args.organizationId, code, face,
                  expiresAt, sale.customer_id, sale.customer_id, sale.id, kind,
                ],
              )
            : await client.query<{ id: string }>(
                `INSERT INTO gift_cards
                   (organization_id, code, initial_amount, balance,
                    expires_at, buyer_id, beneficiary_id, status, sale_id)
                 VALUES ($1,$2,$3,$3,$4,$5,$6,'active',$7)
                 RETURNING id`,
                [
                  args.organizationId, code, face,
                  expiresAt, sale.customer_id, sale.customer_id, sale.id,
                ],
              );
        }
        const gcId = gcIns.rows[0]!.id;

        // Mouvement d'émission (ledger append-only, cohérent avec la création
        // via l'admin — cf. GiftCardService.create).
        await client.query(
          `INSERT INTO gift_card_movements
             (organization_id, gift_card_id, movement_type, amount_delta,
              balance_after, sale_id, user_id)
           VALUES ($1,$2,'issue',$3,$3,$4,$5)`,
          [args.organizationId, gcId, face, sale.id, args.userId],
        );

        // CORRECTION COMPTABLE : l'émission d'une carte cadeau (ou d'un bon
        // d'achat) est un ENCAISSEMENT, pas du chiffre d'affaires — le CA
        // sera reconnu plus tard, quand la carte sera RÉELLEMENT utilisée
        // pour régler un achat de produits/services (cette vente-là suit
        // déjà le circuit normal, inchangé). Avant cette correction, le CA
        // comptait deux fois le même argent (à l'émission, puis à
        // l'utilisation) — voir docs/architecture-multi-store-stripe.md.
        //
        // `gift_card_ca_deferred: true` marque cette ligne pour exclusion du
        // CA dans les agrégations (ClosingService.sealDaily, day-report.ts,
        // /api/ca/summary) — SANS jamais toucher `sales.total_ht/tva/ttc`
        // (déjà figés plus haut, AVANT ce bloc) ni les paiements réellement
        // encaissés : la caisse continue de réconcilier le VRAI argent
        // reçu, seule la classification "CA" change. Écrit explicitement en
        // base (pas seulement en mémoire) : une vente historique, déjà
        // validée AVANT cette correction, ne porte jamais ce marqueur et
        // continue donc d'être comptée en CA exactement comme avant —
        // aucune vente historique n'est recalculée ni modifiée.
        const persistedMetadata = { ...meta, gift_card_ca_deferred: true };
        await client.query(
          `UPDATE sale_lines SET metadata = $1 WHERE sale_id = $2 AND line_index = $3`,
          [JSON.stringify(persistedMetadata), sale.id, row.line_index],
        );

        // Le code doit voyager dans le snapshot/ticket : on mute la metadata de
        // la ligne AVANT la construction du snapshot ci-dessous.
        row.metadata = { ...persistedMetadata, gift_card_code: code };
        giftCardsIssued.push({ id: gcId, code, amount: face, kind });
      }

      // 3. Réservation du numéro de ticket
      const fiscal = new FiscalCore(client);
      const year = new Date().getUTCFullYear();
      const { value: seqValue, formatted: receiptNumber } =
        await fiscal.nextDocumentNumber({
          organizationId: args.organizationId,
          kind: 'receipt',
          year,
          prefix: 'T',
        });

      // 4. Snapshot ticket + fiscal event
      const validatedAt = new Date().toISOString();
      const snapshot = {
        receipt_number: receiptNumber,
        validated_at: validatedAt,
        organization_id: sale.organization_id,
        store_id: sale.store_id,
        register_id: sale.register_id,
        customer_id: sale.customer_id,
        user_id: args.userId,
        totals: {
          total_ht: Number(sale.total_ht),
          total_tva: Number(sale.total_tva),
          total_ttc: Number(sale.total_ttc),
          total_discount: Number(sale.total_discount),
        },
        tva_breakdown: sale.tva_breakdown,
        lines: linesRes.rows.map((r) => ({
          line_index: r.line_index,
          product_id: r.product_id,
          variant_id: r.variant_id,
          label: r.label,
          unit_price_ttc: Number(r.unit_price_ttc),
          quantity: Number(r.quantity),
          discount_amount: Number(r.discount_amount),
          tax_rate: Number(r.tax_rate),
          tax_rate_code: r.tax_rate_code,
          line_ht: Number(r.line_ht),
          line_tva: Number(r.line_tva),
          line_ttc: Number(r.line_ttc),
          metadata: r.metadata,
        })),
        payments: args.payments.map((p) => ({
          method: p.method,
          amount: p.amount,
          // Montant donné (espèces) : permet d'imprimer le rendu monnaie sur
          // le ticket. Null si non renseigné (paiement au montant exact).
          given_amount: p.given_amount ?? null,
          reference: p.reference ?? null,
          // Libellé exact du mode de règlement (ex. "Paiement Web") : le
          // ticket imprimé l'affiche tel quel plutôt que la catégorie
          // générique "Autre" partagée par plusieurs modes personnalisés.
          label: p.label ?? null,
        })),
        // Commentaire du ticket (sales.notes) : imprimé sur le ticket.
        comment: (sale as { notes?: string | null }).notes ?? null,
      };

      const event = await fiscal.recordEvent({
        organizationId: args.organizationId,
        storeId: sale.store_id,
        registerId: sale.register_id,
        userId: args.userId,
        eventType: 'SALE_VALIDATED',
        entityType: 'sale',
        entityId: sale.id,
        payload: snapshot,
        amountTtcDelta: totalTtc,
      });

      // 5. Insertion receipts (snapshot immuable)
      const receiptRes = await client.query<{ id: string }>(
        `INSERT INTO receipts
           (organization_id, sale_id, number, sequence_value, snapshot, fiscal_hash)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id`,
        [
          args.organizationId,
          sale.id,
          receiptNumber,
          seqValue.toString(),
          JSON.stringify(snapshot),
          event.currentHash,
        ],
      );

      // 6. Maj vente -> validated
      await client.query(
        `UPDATE sales SET
           status = 'validated',
           receipt_number = $2,
           receipt_sequence = $3,
           validated_at = $4,
           fiscal_event_id = $5,
           fiscal_hash = $6,
           updated_at = now()
         WHERE id = $1`,
        [
          sale.id,
          receiptNumber,
          seqValue.toString(),
          validatedAt,
          event.id,
          event.currentHash,
        ],
      );

      // 7. Fidélité (auto-earn + redemption éventuelle)
      let loyaltyResult: { earned: number; redeemed: number; new_balance: number } | null = null;
      if (sale.customer_id) {
        // Le client peut être exclu de la fidélité (case décochée sur sa
        // fiche) : aucun point gagné ni utilisé. Défensif si la migration 0055
        // n'est pas encore appliquée (colonne absente => considéré opté-in).
        let customerOptedIn = true;
        try {
          const custLoy = await client.query<{ loyalty_enabled: boolean }>(
            `SELECT loyalty_enabled FROM customers WHERE id = $1`,
            [sale.customer_id],
          );
          customerOptedIn = custLoy.rows[0]?.loyalty_enabled !== false;
        } catch { /* colonne 0055 absente : opté-in par défaut */ }
        const cfgRes = await client.query<{ value: { loyalty?: LoyaltySettings } & Partial<LoyaltySettings> }>(
          `SELECT value FROM settings WHERE organization_id = $1 AND key = 'pos_ui'`,
          [args.organizationId],
        );
        // Compat : ancien format où loyalty était au niveau racine.
        const rawVal = cfgRes.rows[0]?.value;
        const loyaltyCfg = (rawVal?.enabled !== undefined ? rawVal : rawVal?.loyalty) as Partial<LoyaltySettings> | undefined;
        const enabled = loyaltyCfg?.enabled === true;
        const earnedPer = Number(loyaltyCfg?.euros_earned ?? 0);
        const perSpent = Number(loyaltyCfg?.per_euros_spent ?? 0);
        // Montant de fidélité utilisé = le règlement « Fidélité » du ticket
        // (nouveau modèle : moyen de paiement). Repli sur l'ancien champ
        // `loyaltyRedemptionAmount` pour les ventes hors-ligne mises en file
        // AVANT ce changement (où la fidélité était une remise).
        const redeemed = loyaltyTendered > 0
          ? loyaltyTendered
          : Number(args.loyaltyRedemptionAmount ?? 0);
        // Groupe fidélité selon le périmètre configuré + boutique de la vente.
        // Repli sur le modèle historique tant que la migration 0034 (colonne
        // group_key) n'est pas appliquée : on ne casse jamais l'encaissement.
        const grouped = await loyaltyGroupReady(client);
        const groupKey = loyaltyGroupKey(loyaltyCfg, sale.store_id);

        if (customerOptedIn && (enabled || redeemed > 0)) {
          // S'assure que le compte fidélité (du bon groupe) existe.
          let accId: string | null = null;
          const accSel = grouped
            ? await client.query<{ id: string; points_balance: number }>(
                `SELECT id, points_balance FROM loyalty_accounts
                  WHERE customer_id = $1 AND group_key = $2 FOR UPDATE`,
                [sale.customer_id, groupKey],
              )
            : await client.query<{ id: string; points_balance: number }>(
                `SELECT id, points_balance FROM loyalty_accounts
                  WHERE customer_id = $1 FOR UPDATE`,
                [sale.customer_id],
              );
          let currentBalance = 0;
          if (accSel.rowCount === 0) {
            const accIns = grouped
              ? await client.query<{ id: string }>(
                  `INSERT INTO loyalty_accounts (organization_id, customer_id, points_balance, group_key)
                   VALUES ($1,$2,0,$3) RETURNING id`,
                  [args.organizationId, sale.customer_id, groupKey],
                )
              : await client.query<{ id: string }>(
                  `INSERT INTO loyalty_accounts (organization_id, customer_id, points_balance)
                   VALUES ($1,$2,0) RETURNING id`,
                  [args.organizationId, sale.customer_id],
                );
            accId = accIns.rows[0]!.id;
          } else {
            accId = accSel.rows[0]!.id;
            currentBalance = Number(accSel.rows[0]!.points_balance);
          }

          // Débit (redeem) en premier — solde stocké en € (1 point = 1 €),
          // avec centimes (ex. 3,40 €) depuis la migration 0062.
          let balanceAfter = currentBalance;
          if (redeemed > 0) {
            const redeemedAmt = round2(redeemed);
            if (redeemedAmt > currentBalance) {
              throw new Error('LOYALTY_INSUFFICIENT_BALANCE');
            }
            balanceAfter = round2(currentBalance - redeemedAmt);
            await client.query(
              `INSERT INTO loyalty_movements
                 (organization_id, account_id, movement_type, points_delta,
                  balance_after, reason, source_type, source_id, user_id)
               VALUES ($1,$2,'redeem',$3,$4,$5,'sale',$6,$7)`,
              [
                args.organizationId, accId, -redeemedAmt, balanceAfter,
                `Utilisation fidélité sur ticket ${receiptNumber}`,
                sale.id, args.userId,
              ],
            );
          }

          // Crédit (earn) basé sur la règle.
          // Les lignes de produits no_discount (cartes cadeaux notamment) ne
          // génèrent PAS de fidélité (pas de double-rémunération : la fidélité
          // sera générée à l'utilisation de la carte cadeau, comme un paiement
          // normal).
          let earnedInt = 0;
          if (enabled && earnedPer > 0 && perSpent > 0) {
            const productIds = linesRes.rows
              .map((l: { product_id: string | null }) => l.product_id)
              .filter(Boolean) as string[];
            let noLoyaltyIds = new Set<string>();
            if (productIds.length > 0) {
              try {
                const ndRes = await client.query<{ id: string }>(
                  `SELECT id FROM products
                    WHERE id = ANY($1::uuid[]) AND COALESCE(no_discount, FALSE) = TRUE`,
                  [productIds],
                );
                noLoyaltyIds = new Set(ndRes.rows.map((r) => r.id));
              } catch { /* colonne no_discount absente : ignore */ }
              // Catégorie marquée « hors fidélité » : ses articles ne rapportent
              // pas de points (migration 0074). Les articles sans catégorie
              // restent éligibles.
              try {
                const catRes = await client.query<{ id: string }>(
                  `SELECT p.id FROM products p
                     JOIN product_categories c ON c.id = p.category_id
                    WHERE p.id = ANY($1::uuid[])
                      AND COALESCE(c.loyalty_eligible, TRUE) = FALSE`,
                  [productIds],
                );
                for (const r of catRes.rows) noLoyaltyIds.add(r.id);
              } catch { /* colonne loyalty_eligible absente : tout éligible */ }
            }
            const eligibleTtc = linesRes.rows.reduce((s: number, l: {
              product_id: string | null; line_ttc: string;
            }) => {
              if (l.product_id && noLoyaltyIds.has(l.product_id)) return s;
              return s + Number(l.line_ttc);
            }, 0);
            earnedInt = Math.floor((eligibleTtc / perSpent) * earnedPer);
            if (earnedInt > 0) {
              balanceAfter = round2(balanceAfter + earnedInt);
              await client.query(
                `INSERT INTO loyalty_movements
                   (organization_id, account_id, movement_type, points_delta,
                    balance_after, reason, source_type, source_id, user_id)
                 VALUES ($1,$2,'earn',$3,$4,$5,'sale',$6,$7)`,
                [
                  args.organizationId, accId, earnedInt, balanceAfter,
                  `Achat ticket ${receiptNumber}`,
                  sale.id, args.userId,
                ],
              );
            }
          }

          if (redeemed > 0 || earnedInt > 0) {
            await client.query(
              `UPDATE loyalty_accounts SET points_balance = $1, updated_at = now()
                WHERE id = $2`,
              [balanceAfter, accId],
            );
            loyaltyResult = {
              earned: earnedInt,
              redeemed: round2(redeemed),
              new_balance: balanceAfter,
            };
          }
        }
      }

      // 8. Décrément stock pour les produits « suivis en stock ».
      //    Règle (cf. stock-tracking.ts) : produit avec EAN et hors catégorie
      //    « Livraison ». Un tel produit sans stock informatique passe en
      //    négatif (ex. -1) au lieu d'être ignoré ; le niveau est créé à 0 si
      //    absent. Cartes cadeaux / services (sans EAN) sont exclus de fait.
      let stockMovementCount = 0;
      const lineProductRes = await client.query<{
        product_id: string; variant_id: string | null; quantity: string;
      }>(
        `SELECT sl.product_id, sl.variant_id, sl.quantity
           FROM sale_lines sl
           JOIN products p ON p.id = sl.product_id
           LEFT JOIN product_categories c ON c.id = p.category_id
          WHERE sl.sale_id = $1 AND sl.product_id IS NOT NULL
            AND ${STOCK_TRACKED_SQL}`,
        [sale.id],
      );
      for (const line of lineProductRes.rows) {
        const qty = Number(line.quantity);
        // Lit (avec verrou) ou crée le niveau de stock pour ce store / produit
        // / variant. IMPORTANT : `variant_id` peut être NULL et un ON CONFLICT
        // sur (store_id, product_id, variant_id) ne matche JAMAIS quand
        // variant_id est NULL (les NULL SQL sont distincts) — ce qui créait un
        // nouveau niveau à 0 à chaque vente et ne débitait jamais le vrai
        // stock. On utilise donc `IS NOT DISTINCT FROM` + FOR UPDATE.
        const existing = await client.query<{ id: string; quantity: string }>(
          `SELECT id, quantity FROM stock_levels
            WHERE store_id = $1 AND product_id = $2
              AND variant_id IS NOT DISTINCT FROM $3
            FOR UPDATE`,
          [sale.store_id, line.product_id, line.variant_id],
        );
        let levelId: string;
        let prev: number;
        if (existing.rows[0]) {
          levelId = existing.rows[0].id;
          prev = Number(existing.rows[0].quantity);
        } else {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO stock_levels (organization_id, store_id, product_id, variant_id, quantity)
             VALUES ($1,$2,$3,$4,0) RETURNING id`,
            [args.organizationId, sale.store_id, line.product_id, line.variant_id],
          );
          levelId = ins.rows[0]!.id;
          prev = 0;
        }
        const next = prev - qty;
        await client.query(
          `UPDATE stock_levels SET quantity = $1, updated_at = now() WHERE id = $2`,
          [next, levelId],
        );
        await client.query(
          `INSERT INTO stock_movements
             (organization_id, store_id, product_id, variant_id,
              movement_type, quantity_delta, previous_quantity, new_quantity,
              reason, source_type, source_id, user_id)
           VALUES ($1,$2,$3,$4,'sale',$5,$6,$7,$8,'sale',$9,$10)`,
          [
            args.organizationId, sale.store_id, line.product_id, line.variant_id,
            -qty, prev, next, `Vente ticket ${receiptNumber}`,
            sale.id, args.userId,
          ],
        );
        stockMovementCount++;
      }

      return {
        saleId: sale.id,
        receiptNumber,
        fiscalHash: event.currentHash,
        fiscalEventId: event.id,
        receiptId: receiptRes.rows[0]!.id,
        snapshot,
        loyalty: loyaltyResult,
        stock_movements: stockMovementCount,
        gift_cards_issued: giftCardsIssued,
      };
    });
  }

  /**
   * Tickets en attente d'une BOUTIQUE (et non d'une caisse) : toutes les
   * caisses d'une même boutique partagent les mêmes tickets en attente. On
   * peut donc commencer une vente sur une caisse et la reprendre sur une autre
   * — de la même boutique uniquement.
   */
  static async listHeld(organizationId: string, storeId: string) {
    const { rows } = await withTransaction(async (client: PoolClient) =>
      client.query(
        // delivery_info lu via to_jsonb : ne casse pas la liste si la colonne
        // (migration 0019) n'est pas présente sur une organisation ancienne.
        `SELECT id, held_label, total_ttc, created_at,
                to_jsonb(sales) -> 'delivery_info' AS delivery_info
           FROM sales
          WHERE organization_id = $1 AND store_id = $2 AND status = 'on_hold'
          ORDER BY created_at DESC`,
        [organizationId, storeId],
      ),
    );
    return rows;
  }
}
