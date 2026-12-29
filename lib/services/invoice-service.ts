import { withTransaction } from '@/lib/db/client';
import { FiscalCore } from '@/lib/fiscal/core';
import { loadInvoiceSettings } from '@/lib/settings/invoice-server';
import { paymentTermLabel, computeDueDate } from '@/lib/settings/payment-terms';
import { joinPaymentMethods, paymentMethodLabel } from './payment-labels';
import { lineDiscountPct } from './invoice-discount';
import { recordAccountMovement } from './customer-account-ledger';

const round4 = (n: number) => Math.round(n * 10000) / 10000;
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Normalisation pour COMPARER le RIB de deux boutiques (voir
 * createFromAccountSales) : un même IBAN/BIC ressaisi dans deux formulaires
 * de réglages distincts diffère souvent par des espaces ou la casse (IBAN
 * affiché/collé avec espaces tous les 4 caractères, BIC en minuscules…) sans
 * être un RIB réellement différent. On compare la VALEUR, pas le texte brut.
 */
const normalizeIban = (s: string) => s.normalize('NFC').replace(/\s+/g, '').toUpperCase();
const normalizeBic = (s: string) => s.normalize('NFC').trim().toUpperCase();
const normalizeBankText = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Service de facturation.
 * Une facture validée est immuable (trigger fn_protect_validated_invoice) et
 * inscrit un événement fiscal INVOICE_VALIDATED dans la chaîne.
 *
 * Lorsqu'on facture une vente déjà validée, on n'incrémente pas le cumul
 * perpétuel TTC (amountTtcDelta = 0) — la vente l'a déjà fait.
 */
export class InvoiceService {
  /**
   * Génère une facture à partir d'une vente validée.
   * Le client peut être fourni en argument ou repris depuis la vente.
   */
  static async createFromSale(args: {
    organizationId: string;
    userId: string;
    saleId: string;
    customerId?: string;
    paymentTerms?: string | null;
  }): Promise<{ invoice_id: string; number: string; fiscal_hash: string }> {
    return withTransaction(async (client) => {
      // Verrouille la vente
      const sale = await client.query<{
        id: string; store_id: string; customer_id: string | null;
        status: string;
        total_ht: string; total_tva: string; total_ttc: string;
        tva_breakdown: { rate: number; base_ht: number; tva: number; ttc: number }[];
        validated_at: string;
        notes: string | null;
        account_invoice_id: string | null;
      }>(
        `SELECT id, store_id, customer_id, status,
                total_ht, total_tva, total_ttc, tva_breakdown, validated_at, notes,
                account_invoice_id
           FROM sales WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [args.saleId, args.organizationId],
      );
      if (sale.rowCount === 0) throw new Error('SALE_NOT_FOUND');
      const s = sale.rows[0]!;
      if (s.status !== 'validated') throw new Error('SALE_NOT_VALIDATED');

      const customerId = args.customerId ?? s.customer_id;
      if (!customerId) throw new Error('CUSTOMER_REQUIRED');

      // Refuse double facturation pour la même vente : soit une facture
      // individuelle existe déjà (ce check), soit la vente est déjà incluse
      // dans une facture de PÉRIODE (sales.account_invoice_id — regroupement
      // « Facturation » du back-office, voir createFromAccountSales plus bas
      // qui applique le même garde-fou en sens inverse). Sans ce 2nd check,
      // un ticket déjà facturé en période restait facturable individuellement.
      const existing = await client.query(
        `SELECT id FROM invoices WHERE sale_id = $1 AND status <> 'cancelled'`,
        [s.id],
      );
      if (existing.rowCount && existing.rowCount > 0) throw new Error('INVOICE_ALREADY_EXISTS');
      if (s.account_invoice_id) throw new Error('SALE_ALREADY_INVOICED');

      // Récupère les lignes (snapshot)
      const linesRes = await client.query<{
        line_index: number; label: string;
        unit_price_ttc: string; quantity: string;
        discount_amount: string; tax_rate: string; tax_rate_code: string;
        line_ht: string; line_tva: string; line_ttc: string;
      }>(
        `SELECT line_index, label, unit_price_ttc, quantity,
                discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc
           FROM sale_lines WHERE sale_id = $1 ORDER BY line_index`,
        [s.id],
      );

      // Numérotation séquentielle
      const fiscal = new FiscalCore(client);
      const year = new Date().getUTCFullYear();
      const { value: seq, formatted: number } = await fiscal.nextDocumentNumber({
        organizationId: args.organizationId,
        kind: 'invoice',
        year,
        prefix: 'F',
      });

      const issueDate = new Date().toISOString().slice(0, 10);
      // validated_at est renvoyé par node-postgres comme un Date (TIMESTAMPTZ),
      // pas une string — d'où le passage par new Date(...).toISOString().
      const serviceDate = new Date(s.validated_at).toISOString().slice(0, 10);
      const paidAt = new Date(s.validated_at).toISOString();

      // Conditions de règlement : code du client, sinon défaut boutique.
      const cust = await client.query<{ payment_terms: string | null }>(
        `SELECT payment_terms FROM customers WHERE id = $1`,
        [customerId],
      );
      const invSettings = await loadInvoiceSettings(args.organizationId, s.store_id);
      const termCode = cust.rows[0]?.payment_terms || invSettings.default_payment_terms;
      // Libellé explicite fourni par l'appelant sinon dérivé du code.
      const paymentTermsText = args.paymentTerms ?? paymentTermLabel(termCode);
      const dueDate = computeDueDate(issueDate, termCode);

      // Mode de règlement : dérivé des paiements de la vente (déjà encaissée).
      const payMethods = await client.query<{ method: string }>(
        `SELECT method FROM payments WHERE sale_id = $1 AND amount > 0`,
        [s.id],
      );
      const paymentMethod = payMethods.rows.length
        ? joinPaymentMethods(payMethods.rows.map((p) => p.method))
        : null;

      // Statut initial : « payée » seulement si la vente est RÉELLEMENT
      // encaissée (aucun règlement « en compte »). Une vente mise en compte,
      // même facturée à l'unité (hors facture de période), reste une dette :
      // la facture part « envoyée », comme pour createFromAccountSales — sans
      // quoi elle s'affichait « FACTURE ACQUITTÉE » alors que le client doit
      // encore régler.
      const hasDeferredPayment = payMethods.rows.some((p) => p.method === 'deferred');
      const invoiceStatus = hasDeferredPayment ? 'sent' : 'paid';
      const invoicePaidAt = hasDeferredPayment ? null : paidAt;

      const inv = await client.query<{ id: string }>(
        `INSERT INTO invoices
           (organization_id, store_id, customer_id, sale_id, invoice_type,
            number, sequence_value, status,
            issue_date, service_date, due_date,
            total_ht, total_tva, total_ttc, tva_breakdown,
            payment_terms, payment_method, paid_at, notes, validated_at)
         VALUES ($1,$2,$3,$4,'standard',
                 $5,$6,$18,
                 $7,$8,$9,
                 $10,$11,$12,$13,
                 $14,$15,$16,$17, now())
         RETURNING id`,
        [
          args.organizationId, s.store_id, customerId, s.id,
          number, seq.toString(),
          issueDate, serviceDate, dueDate,
          s.total_ht, s.total_tva, s.total_ttc, JSON.stringify(s.tva_breakdown),
          paymentTermsText, paymentMethod, invoicePaidAt, s.notes ?? null,
          invoiceStatus,
        ],
      );

      // Lignes facture (PU HT calculé à partir du PU TTC)
      for (const l of linesRes.rows) {
        const ttc = Number(l.unit_price_ttc);
        const rate = Number(l.tax_rate);
        const unitHt = Number((ttc / (1 + rate / 100)).toFixed(4));
        const discount = Number(l.discount_amount);
        await client.query(
          `INSERT INTO invoice_lines
             (organization_id, invoice_id, line_index, label, quantity,
              unit_price_ht, discount_pct, discount_amount, tax_rate, tax_rate_code,
              line_ht, line_tva, line_ttc, sale_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            args.organizationId, inv.rows[0]!.id, l.line_index, l.label, l.quantity,
            unitHt, lineDiscountPct(ttc, Number(l.quantity), discount), discount, rate, l.tax_rate_code,
            l.line_ht, l.line_tva, l.line_ttc, s.id,
          ],
        );
      }

      // Snapshot pour l'événement fiscal
      const payload = {
        invoice_id: inv.rows[0]!.id,
        invoice_number: number,
        sale_id: s.id,
        customer_id: customerId,
        issue_date: issueDate,
        totals: {
          ht: Number(s.total_ht),
          tva: Number(s.total_tva),
          ttc: Number(s.total_ttc),
        },
        tva_breakdown: s.tva_breakdown,
      };

      const event = await fiscal.recordEvent({
        organizationId: args.organizationId,
        storeId: s.store_id,
        userId: args.userId,
        eventType: 'INVOICE_VALIDATED',
        entityType: 'invoice',
        entityId: inv.rows[0]!.id,
        payload,
        amountTtcDelta: 0, // la vente a déjà cumulé le montant
      });

      // Pose le hash sur la facture
      await client.query(
        `UPDATE invoices SET fiscal_hash = $1, fiscal_event_id = $2
          WHERE id = $3`,
        [event.currentHash, event.id, inv.rows[0]!.id],
      );

      return {
        invoice_id: inv.rows[0]!.id,
        number,
        fiscal_hash: event.currentHash,
      };
    });
  }

  /**
   * Facture de période « en compte » : regroupe PLUSIEURS ventes validées d'un
   * même client (non encore facturées) en une seule facture non soldée
   * (status='sent', échéance), et marque les ventes comme facturées. Événement
   * fiscal INVOICE_VALIDATED unique (amountTtcDelta=0 : les ventes ont déjà
   * cumulé leur montant).
   */
  static async createFromAccountSales(args: {
    organizationId: string;
    userId: string;
    customerId: string;
    saleIds: string[];
    dueDays?: number;
  }): Promise<{ invoice_id: string; number: string; total_ttc: number }> {
    return withTransaction(async (client) => {
      const salesRes = await client.query<{
        id: string; store_id: string; customer_id: string | null; status: string;
        total_ht: string; total_tva: string; total_ttc: string;
        tva_breakdown: { rate: number; base_ht: number; tva: number }[];
        account_invoice_id: string | null; receipt_number: string | null;
      }>(
        `SELECT id, store_id, customer_id, status, total_ht, total_tva, total_ttc,
                tva_breakdown, account_invoice_id, receipt_number
           FROM sales WHERE id = ANY($1::uuid[]) AND organization_id = $2 FOR UPDATE`,
        [args.saleIds, args.organizationId],
      );
      const sales = salesRes.rows;
      if (sales.length === 0) throw new Error('NO_SALES');
      for (const s of sales) {
        if (s.status !== 'validated') throw new Error('SALE_NOT_VALIDATED');
        if (s.customer_id !== args.customerId) throw new Error('CUSTOMER_MISMATCH');
        if (s.account_invoice_id) throw new Error('SALE_ALREADY_INVOICED');
      }
      // Symétrique du check account_invoice_id ci-dessus : une vente peut
      // aussi avoir déjà été facturée INDIVIDUELLEMENT (createFromSale,
      // facture isolée depuis Ma journée/caisse), qui ne pose pas
      // account_invoice_id sur la vente — seulement invoices.sale_id. Sans ce
      // check, un ticket déjà facturé isolément restait regroupable dans une
      // facture de période, doublant la facturation du même ticket.
      const alreadyMono = await client.query<{ sale_id: string }>(
        `SELECT sale_id FROM invoices
          WHERE sale_id = ANY($1::uuid[]) AND status <> 'cancelled'`,
        [sales.map((s) => s.id)],
      );
      if (alreadyMono.rowCount && alreadyMono.rowCount > 0) throw new Error('SALE_ALREADY_INVOICED');
      const storeId = sales[0]!.store_id;
      // Une facture de période porte le RIB d'UNE boutique (paramétrage par
      // boutique — voir loadInvoiceSettings). Mélanger des tickets de
      // boutiques différentes n'est refusé QUE si leurs coordonnées
      // bancaires sont RÉELLEMENT différentes — sinon (cas courant : un seul
      // RIB au niveau organisation, aucune boutique n'a de réglage propre),
      // les regrouper est sûr et nécessaire pour une facturation mensuelle
      // consolidée d'un client multi-boutiques (ex. une franchise réglant
      // une seule facture pour plusieurs points de vente). La facture porte
      // alors l'en-tête de la PREMIÈRE boutique du lot (RIB déjà vérifié
      // identique entre toutes).
      const distinctStoreIds = Array.from(new Set(sales.map((s) => s.store_id)));
      if (distinctStoreIds.length > 1) {
        const settingsByStore = await Promise.all(
          distinctStoreIds.map((id) => loadInvoiceSettings(args.organizationId, id)),
        );
        const [first, ...rest] = settingsByStore;
        const sameBankDetails = rest.every((s) =>
          s.show_bank_details === first!.show_bank_details
          && normalizeBankText(s.bank_holder) === normalizeBankText(first!.bank_holder)
          && normalizeBankText(s.bank_name) === normalizeBankText(first!.bank_name)
          && normalizeIban(s.bank_iban) === normalizeIban(first!.bank_iban)
          && normalizeBic(s.bank_bic) === normalizeBic(first!.bank_bic),
        );
        if (!sameBankDetails) throw new Error('STORE_MISMATCH');
      }
      const totalHt = round4(sales.reduce((a, s) => a + Number(s.total_ht), 0));
      const totalTva = round4(sales.reduce((a, s) => a + Number(s.total_tva), 0));
      const totalTtc = round4(sales.reduce((a, s) => a + Number(s.total_ttc), 0));

      const tvaMap = new Map<number, { rate: number; base_ht: number; tva: number }>();
      for (const s of sales) for (const b of s.tva_breakdown ?? []) {
        const e = tvaMap.get(b.rate) ?? { rate: b.rate, base_ht: 0, tva: 0 };
        e.base_ht += Number(b.base_ht); e.tva += Number(b.tva);
        tvaMap.set(b.rate, e);
      }
      const tvaBreakdown = Array.from(tvaMap.values()).map((e) => ({
        rate: e.rate, base_ht: round4(e.base_ht), tva: round4(e.tva), ttc: round4(e.base_ht + e.tva),
      }));

      const fiscal = new FiscalCore(client);
      const year = new Date().getUTCFullYear();
      const { value: seq, formatted: number } = await fiscal.nextDocumentNumber({
        organizationId: args.organizationId, kind: 'invoice', year, prefix: 'F',
      });
      const issueDate = new Date().toISOString().slice(0, 10);
      // Conditions de règlement : code du client, sinon défaut boutique. Si
      // l'appelant impose un délai (dueDays), il prime sur le calcul par code.
      const cust = await client.query<{ payment_terms: string | null }>(
        `SELECT payment_terms FROM customers WHERE id = $1`,
        [args.customerId],
      );
      const invSettings = await loadInvoiceSettings(args.organizationId, storeId);
      const termCode = cust.rows[0]?.payment_terms || invSettings.default_payment_terms;
      const paymentTermsText = paymentTermLabel(termCode);
      const dueDate = args.dueDays != null
        ? new Date(Date.now() + args.dueDays * 86400000).toISOString().slice(0, 10)
        : computeDueDate(issueDate, termCode);

      const inv = await client.query<{ id: string }>(
        `INSERT INTO invoices
           (organization_id, store_id, customer_id, sale_id, invoice_type,
            number, sequence_value, status, issue_date, service_date, due_date,
            total_ht, total_tva, total_ttc, tva_breakdown,
            payment_terms, payment_method, metadata, validated_at)
         VALUES ($1,$2,$3,NULL,'standard',$4,$5,'sent',$6,$6,$7,$8,$9,$10,$11,$12,$13,$14,now())
         RETURNING id`,
        [
          args.organizationId, storeId, args.customerId, number, seq.toString(),
          issueDate, dueDate, totalHt.toFixed(4), totalTva.toFixed(4), totalTtc.toFixed(4),
          JSON.stringify(tvaBreakdown),
          paymentTermsText, 'En compte',
          JSON.stringify({ period_invoice: true, sale_ids: sales.map((s) => s.id) }),
        ],
      );
      const invoiceId = inv.rows[0]!.id;

      const linesRes = await client.query<{
        sale_id: string; label: string; unit_price_ttc: string; quantity: string; discount_amount: string;
        tax_rate: string; tax_rate_code: string; line_ht: string; line_tva: string; line_ttc: string;
      }>(
        `SELECT sale_id, label, unit_price_ttc, quantity, discount_amount, tax_rate, tax_rate_code,
                line_ht, line_tva, line_ttc
           FROM sale_lines WHERE sale_id = ANY($1::uuid[]) ORDER BY sale_id, line_index`,
        [args.saleIds],
      );
      // Le numéro de ticket de chaque vente est désormais porté par l'en-tête
      // de groupe sur la facture (regroupement par vente) : on garde le libellé
      // d'article « propre », sans suffixe « · ticket ».
      let idx = 0;
      for (const l of linesRes.rows) {
        const rate = Number(l.tax_rate);
        const unitHt = round4(Number(l.unit_price_ttc) / (1 + rate / 100));
        const discount = Number(l.discount_amount);
        await client.query(
          `INSERT INTO invoice_lines
             (organization_id, invoice_id, line_index, label, quantity,
              unit_price_ht, discount_pct, discount_amount, tax_rate, tax_rate_code, line_ht, line_tva, line_ttc, sale_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            args.organizationId, invoiceId, idx++, l.label, l.quantity, unitHt,
            lineDiscountPct(Number(l.unit_price_ttc), Number(l.quantity), discount), discount,
            rate, l.tax_rate_code, l.line_ht, l.line_tva, l.line_ttc, l.sale_id,
          ],
        );
      }

      const event = await fiscal.recordEvent({
        organizationId: args.organizationId, storeId, userId: args.userId,
        eventType: 'INVOICE_VALIDATED', entityType: 'invoice', entityId: invoiceId,
        payload: {
          invoice_id: invoiceId, invoice_number: number, sale_ids: sales.map((s) => s.id),
          customer_id: args.customerId, issue_date: issueDate,
          totals: { ht: totalHt, tva: totalTva, ttc: totalTtc }, tva_breakdown: tvaBreakdown,
        },
        amountTtcDelta: 0,
      });
      await client.query(`UPDATE invoices SET fiscal_hash = $1, fiscal_event_id = $2 WHERE id = $3`,
        [event.currentHash, event.id, invoiceId]);
      await client.query(`UPDATE sales SET account_invoice_id = $1 WHERE id = ANY($2::uuid[])`,
        [invoiceId, args.saleIds]);

      return { invoice_id: invoiceId, number, total_ttc: round2(totalTtc) };
    });
  }

  /**
   * Annule une facture de PÉRIODE (générée par `createFromAccountSales`,
   * typiquement la facturation mensuelle) — ex. générée par erreur, pas
   * encore réglée. Contrairement à `SaleCancelService.cancelSale`, aucune
   * vente n'est contre-passée : une facture de période ne fait que
   * REGROUPER des ventes déjà validées (dont le CA est déjà acquis), elle
   * n'a elle-même aucune incidence CA/stock/fidélité à sa création — sa
   * simple annulation n'en a donc pas non plus (amountTtcDelta = 0).
   *
   * Passe la facture en `cancelled` (jamais supprimée : la numérotation
   * séquentielle reste intacte — `fn_protect_validated_invoice` l'exige)
   * et libère les ventes qu'elle regroupait (`account_invoice_id` remis à
   * NULL) pour qu'elles redeviennent facturables correctement.
   *
   * Refusée si la facture n'est pas une facture de période, est déjà
   * annulée, ou déjà réglée (totalement ou partiellement) — un règlement
   * déjà enregistré ne doit jamais être laissé « en l'air ».
   */
  static async cancelPeriodInvoice(args: {
    organizationId: string;
    userId: string;
    invoiceId: string;
    reason: string;
  }): Promise<{ invoice_id: string; number: string | null; released_sale_count: number }> {
    if (!args.reason.trim()) throw new Error('REASON_REQUIRED');

    return withTransaction(async (client) => {
      const invRes = await client.query<{
        id: string; number: string | null; status: string; sale_id: string | null;
        metadata: { period_invoice?: boolean; sale_ids?: string[] } | null;
        store_id: string; total_ttc: string;
      }>(
        `SELECT id, number, status, sale_id, metadata, store_id, total_ttc
           FROM invoices WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [args.invoiceId, args.organizationId],
      );
      if (invRes.rowCount === 0) throw new Error('INVOICE_NOT_FOUND');
      const inv = invRes.rows[0]!;
      if (inv.sale_id || !inv.metadata?.period_invoice) throw new Error('NOT_A_PERIOD_INVOICE');
      if (inv.status === 'cancelled') throw new Error('INVOICE_ALREADY_CANCELLED');
      if (inv.status === 'paid' || inv.status === 'partially_paid') throw new Error('INVOICE_ALREADY_SETTLED');

      const saleIds = inv.metadata.sale_ids ?? [];

      // Événement fiscal — propre chaînon, n'écrase JAMAIS invoices.fiscal_hash
      // (le trigger fn_protect_validated_invoice l'interdit une fois posé, et
      // ce n'est pas souhaitable : ce hash prouve le contenu d'ORIGINE de la
      // facture, l'annulation est un événement À PART dans fiscal_events).
      const fiscal = new FiscalCore(client);
      await fiscal.recordEvent({
        organizationId: args.organizationId,
        storeId: inv.store_id,
        userId: args.userId,
        eventType: 'INVOICE_CANCELLED',
        entityType: 'invoice',
        entityId: inv.id,
        payload: {
          invoice_id: inv.id, invoice_number: inv.number,
          reason: args.reason.trim(), sale_ids: saleIds, total_ttc: Number(inv.total_ttc),
        },
        amountTtcDelta: 0,
      });

      await client.query(`UPDATE invoices SET status = 'cancelled', updated_at = now() WHERE id = $1`, [inv.id]);

      if (saleIds.length > 0) {
        await client.query(
          `UPDATE sales SET account_invoice_id = NULL
            WHERE id = ANY($1::uuid[]) AND organization_id = $2 AND account_invoice_id = $3`,
          [saleIds, args.organizationId, inv.id],
        );
      }

      return { invoice_id: inv.id, number: inv.number, released_sale_count: saleIds.length };
    });
  }

  /**
   * Solde une facture « en compte » (Facturation → « Solder la facture ») :
   * passe la facture en `paid` et crédite le solde en compte du client du
   * montant réglé (le solde était négatif car la vente différée l'avait
   * débité ; le règlement le ramène vers zéro). Le montant peut différer du
   * total de la facture (règlement partiel/arrondi). Trace un événement
   * fiscal PAYMENT_REGISTERED (amountTtcDelta = 0 : la vente a déjà cumulé le
   * CA).
   *
   * Comme les autres chemins de règlement de solde (settleAccount,
   * settleAccountWithPayments), le règlement est aussi tracé dans
   * account_settlement_payments (réconciliation de clôture + ligne « Règlements
   * en compte » du Z) et, en espèces, dans cash_movements (argent réellement
   * entré dans le tiroir) — sans quoi une facture soldée en carte ou en
   * espèces restait invisible de la clôture du jour, l'argent étant pourtant
   * bien encaissé.
   */
  static async settleInvoice(args: {
    organizationId: string;
    userId: string;
    invoiceId: string;
    amount: number;
    method: string;
  }): Promise<{ invoice_id: string; number: string | null; new_balance: number }> {
    return withTransaction(async (client) => {
      const invRes = await client.query<{
        id: string; store_id: string; customer_id: string; number: string | null;
        status: string; total_ttc: string;
      }>(
        `SELECT id, store_id, customer_id, number, status, total_ttc
           FROM invoices WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [args.invoiceId, args.organizationId],
      );
      if (invRes.rowCount === 0) throw new Error('INVOICE_NOT_FOUND');
      const inv = invRes.rows[0]!;
      if (inv.status === 'paid') throw new Error('INVOICE_ALREADY_PAID');
      if (inv.status === 'cancelled') throw new Error('INVOICE_CANCELLED');

      const amount = round2(args.amount);
      if (!(amount > 0)) throw new Error('INVALID_AMOUNT');

      // ESPÈCES = opération de caisse : interdite si aucune caisse n'est
      // ouverte pour la boutique de la facture (même garde que settleAccount).
      let cashSessionId: string | null = null;
      if (args.method === 'cash') {
        const sess = await client.query<{ id: string }>(
          `SELECT id FROM cash_sessions
            WHERE store_id = $1 AND organization_id = $2 AND status = 'open'
            ORDER BY opened_at DESC LIMIT 1`,
          [inv.store_id, args.organizationId],
        );
        cashSessionId = sess.rows[0]?.id ?? null;
        if (!cashSessionId) throw new Error('NO_OPEN_SESSION');
      }

      await client.query(
        `UPDATE invoices SET status = 'paid', paid_at = now(), payment_method = $2, updated_at = now() WHERE id = $1`,
        // Libellé (« Virement »), pas le code brut (« transfer ») : c'est ce
        // champ qui est imprimé en « Mode de règlement » sur la facture.
        [inv.id, paymentMethodLabel(args.method)],
      );

      // Crédite le solde en compte (le règlement réduit la dette du client).
      const balRes = await client.query<{ account_balance: string }>(
        `UPDATE customers
            SET account_balance = COALESCE(account_balance, 0) + $2,
                updated_at = now()
          WHERE id = $1
        RETURNING account_balance::text`,
        [inv.customer_id, amount],
      );
      const newBalance = Number(balRes.rows[0]?.account_balance ?? 0);
      await recordAccountMovement(client, {
        organizationId: args.organizationId, customerId: inv.customer_id, storeId: inv.store_id,
        movementType: 'settlement', amountDelta: amount, balanceAfter: newBalance,
        method: args.method, reference: inv.number, invoiceId: inv.id, userId: args.userId,
      });

      await client.query(
        `INSERT INTO account_settlement_payments
           (organization_id, customer_id, store_id, cash_session_id, user_id, method, amount, reference)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [args.organizationId, inv.customer_id, inv.store_id, cashSessionId, args.userId, args.method, amount, inv.number],
      );

      // Règlement EN ESPÈCES : l'argent entre dans le tiroir → entrée de caisse
      // ('in') sur la session ouverte, pour être compté à la clôture et au X.
      if (cashSessionId) {
        await client.query(
          `INSERT INTO cash_movements
             (organization_id, cash_session_id, movement_type, amount, reason, user_id)
           VALUES ($1, $2, 'in', $3, $4, $5)`,
          [args.organizationId, cashSessionId, amount, 'Règlement facture', args.userId],
        );
      }

      const fiscal = new FiscalCore(client);
      const event = await fiscal.recordEvent({
        organizationId: args.organizationId,
        storeId: inv.store_id,
        userId: args.userId,
        eventType: 'PAYMENT_REGISTERED',
        entityType: 'invoice',
        entityId: inv.id,
        payload: {
          invoice_id: inv.id,
          invoice_number: inv.number,
          customer_id: inv.customer_id,
          amount,
          method: args.method,
          invoice_total_ttc: Number(inv.total_ttc),
          new_account_balance: newBalance,
        },
        amountTtcDelta: 0,
      });
      // Conserve la trace de l'événement de règlement sur la facture.
      await client.query(
        `UPDATE invoices SET metadata = COALESCE(metadata, '{}'::jsonb)
             || jsonb_build_object('settled_event_id', $2::text, 'settled_amount', $3::numeric)
          WHERE id = $1`,
        [inv.id, event.id, amount],
      );

      return { invoice_id: inv.id, number: inv.number, new_balance: newBalance };
    });
  }

  /**
   * Règlement direct du solde « en compte » d'un client (depuis la fiche
   * client, caisse). Crédite le solde du montant réglé et solde au passage les
   * éventuelles factures de période en attente (les plus anciennes d'abord,
   * intégralement). Trace un unique événement fiscal PAYMENT_REGISTERED.
   *
   * Un seul montant / un seul mode, SANS référence : ne débite jamais une
   * carte cadeau ou un avoir réel (contrairement à settleAccountWithPayments,
   * qui prend un tableau de paiements avec référence). gift_card/credit_note
   * sont donc refusés ici — utiliser settleAccountWithPayments (écran de
   * paiement de la caisse) pour régler avec ces moyens-là.
   */
  static async settleAccount(args: {
    organizationId: string;
    userId: string;
    customerId: string;
    amount: number;
    method?: string;
    storeId?: string | null;
  }): Promise<{ new_balance: number; settled_invoice_ids: string[] }> {
    if (args.method === 'gift_card' || args.method === 'credit_note') {
      throw new Error('METHOD_REQUIRES_REFERENCE');
    }
    return withTransaction(async (client) => {
      const custRes = await client.query<{ id: string; account_balance: string }>(
        `SELECT id, COALESCE(account_balance, 0)::text AS account_balance
           FROM customers WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [args.customerId, args.organizationId],
      );
      if (custRes.rowCount === 0) throw new Error('CUSTOMER_NOT_FOUND');

      const amount = round2(args.amount);
      if (!(amount > 0)) throw new Error('INVALID_AMOUNT');

      // ESPÈCES = opération de caisse : interdite si aucune caisse n'est
      // ouverte pour la boutique. On vérifie AVANT toute écriture (le throw
      // annule proprement la transaction : le compte n'est PAS soldé).
      let cashSessionId: string | null = null;
      if (args.method === 'cash') {
        if (args.storeId) {
          const sess = await client.query<{ id: string }>(
            `SELECT id FROM cash_sessions
              WHERE store_id = $1 AND organization_id = $2 AND status = 'open'
              ORDER BY opened_at DESC LIMIT 1`,
            [args.storeId, args.organizationId],
          );
          cashSessionId = sess.rows[0]?.id ?? null;
        }
        if (!cashSessionId) throw new Error('NO_OPEN_SESSION');
      }

      const balRes = await client.query<{ account_balance: string }>(
        `UPDATE customers
            SET account_balance = COALESCE(account_balance, 0) + $2,
                updated_at = now()
          WHERE id = $1
        RETURNING account_balance::text`,
        [args.customerId, amount],
      );
      const newBalance = Number(balRes.rows[0]?.account_balance ?? 0);
      await recordAccountMovement(client, {
        organizationId: args.organizationId, customerId: args.customerId, storeId: args.storeId,
        movementType: 'settlement', amountDelta: amount, balanceAfter: newBalance,
        method: args.method, userId: args.userId,
      });

      // Solde les factures de période en attente, les plus anciennes d'abord,
      // tant que le montant réglé couvre intégralement chaque facture.
      const invs = await client.query<{ id: string; total_ttc: string }>(
        `SELECT id, total_ttc::text
           FROM invoices
          WHERE customer_id = $1
            AND organization_id = $2
            AND status IN ('validated','sent','partially_paid','overdue')
          ORDER BY COALESCE(issue_date, created_at::date) ASC, created_at ASC
          FOR UPDATE`,
        [args.customerId, args.organizationId],
      );
      let remaining = amount;
      const settled: string[] = [];
      for (const inv of invs.rows) {
        const ttc = Number(inv.total_ttc);
        if (remaining + 0.0001 >= ttc) {
          await client.query(
            `UPDATE invoices
                SET status = 'paid', paid_at = now(), updated_at = now(),
                    metadata = COALESCE(metadata, '{}'::jsonb)
                      || jsonb_build_object('settled_via', 'account')
              WHERE id = $1`,
            [inv.id],
          );
          remaining = round2(remaining - ttc);
          settled.push(inv.id);
        }
      }

      const fiscal = new FiscalCore(client);
      await fiscal.recordEvent({
        organizationId: args.organizationId,
        storeId: args.storeId ?? null,
        userId: args.userId,
        eventType: 'PAYMENT_REGISTERED',
        entityType: 'payment',
        entityId: null,
        payload: {
          customer_id: args.customerId,
          amount,
          method: args.method ?? 'account_settlement',
          settled_invoice_ids: settled,
          new_account_balance: newBalance,
        },
        amountTtcDelta: 0,
      });

      // Règlement EN ESPÈCES : l'argent entre dans le tiroir → entrée de caisse
      // ('in') sur la session ouverte (déjà validée plus haut), pour être compté
      // à la clôture et au X.
      if (cashSessionId) {
        await client.query(
          `INSERT INTO cash_movements
             (organization_id, cash_session_id, movement_type, amount, reason, user_id)
           VALUES ($1, $2, 'in', $3, $4, $5)`,
          [args.organizationId, cashSessionId, amount, 'Règlement compte client', args.userId],
        );
      }

      // Trace le règlement dans account_settlement_payments — SANS quoi un
      // règlement par CARTE (ou chèque, virement) depuis cette fiche client
      // restait invisible de la réconciliation de clôture (seule l'entrée
      // cash_movements ci-dessus couvre les espèces) : l'argent était bien
      // encaissé mais le système ne l'attendait pas, d'où un écart le soir
      // (même motif que settleInvoice / settleAccountWithPayments).
      await client.query(
        `INSERT INTO account_settlement_payments
           (organization_id, customer_id, store_id, cash_session_id, user_id, method, amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [args.organizationId, args.customerId, args.storeId ?? null, cashSessionId, args.userId, args.method ?? 'other', amount],
      );

      return { new_balance: newBalance, settled_invoice_ids: settled };
    });
  }

  /**
   * Règlement d'un solde « en compte » via l'écran de paiement classique de la
   * caisse : plusieurs modes possibles (espèces, carte, chèque, carte cadeau,
   * avoir…). Traite chaque mode (débit carte cadeau / avoir, entrée tiroir pour
   * les espèces), crédite le solde du client, solde les factures de période, et
   * enregistre chaque paiement dans account_settlement_payments pour le Z
   * (« Règlements en compte » — SANS gonfler le CA, la vente ayant déjà cumulé).
   */
  static async settleAccountWithPayments(args: {
    organizationId: string;
    userId: string;
    customerId: string;
    payments: { method: string; amount: number; given_amount?: number; reference?: string }[];
    storeId?: string | null;
  }): Promise<{ new_balance: number; settled_invoice_ids: string[]; total: number }> {
    return withTransaction(async (client) => {
      const cust = await client.query(
        `SELECT id FROM customers WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [args.customerId, args.organizationId],
      );
      if (cust.rowCount === 0) throw new Error('CUSTOMER_NOT_FOUND');

      const pays = args.payments.filter((p) => round2(p.amount) > 0);
      const total = round2(pays.reduce((a, p) => a + p.amount, 0));
      if (!(total > 0)) throw new Error('INVALID_AMOUNT');
      for (const p of pays) {
        if (p.method === 'deferred') throw new Error('DEFERRED_NOT_ALLOWED');
        if (p.method === 'payment_link') throw new Error('PAYMENT_LINK_NOT_ALLOWED');
      }

      // Session de caisse ouverte (pour l'entrée espèces au tiroir).
      let cashSessionId: string | null = null;
      const cashTotal = round2(pays.filter((p) => p.method === 'cash').reduce((a, p) => a + p.amount, 0));
      if (cashTotal > 0) {
        if (args.storeId) {
          const sess = await client.query<{ id: string }>(
            `SELECT id FROM cash_sessions
              WHERE store_id = $1 AND organization_id = $2 AND status = 'open'
              ORDER BY opened_at DESC LIMIT 1`,
            [args.storeId, args.organizationId],
          );
          cashSessionId = sess.rows[0]?.id ?? null;
        }
        if (!cashSessionId) throw new Error('NO_OPEN_SESSION');
      }

      for (const p of pays) {
        const amt = round2(p.amount);
        // Débit carte cadeau / avoir (mêmes règles qu'une vente).
        if (p.method === 'credit_note') {
          if (!p.reference) throw new Error('CREDIT_NOTE_REFERENCE_REQUIRED');
          const cnRes = await client.query<{ id: string; amount: string; used_amount: string; status: string }>(
            `SELECT id, amount::text, used_amount::text, status FROM credit_notes
              WHERE organization_id = $1 AND number = $2 FOR UPDATE`,
            [args.organizationId, p.reference],
          );
          if (cnRes.rowCount === 0) throw new Error('CREDIT_NOTE_NOT_FOUND');
          const cn = cnRes.rows[0]!;
          if (cn.status === 'used' || cn.status === 'cancelled') throw new Error('CREDIT_NOTE_NOT_USABLE');
          const remaining = Number(cn.amount) - Number(cn.used_amount);
          if (amt > remaining + 0.005) throw new Error('CREDIT_NOTE_INSUFFICIENT');
          const newUsed = round2(Number(cn.used_amount) + amt);
          const newStatus = newUsed >= Number(cn.amount) - 0.005 ? 'used' : 'partially_used';
          await client.query(`UPDATE credit_notes SET used_amount = $1, status = $2 WHERE id = $3`, [newUsed, newStatus, cn.id]);
        } else if (p.method === 'gift_card') {
          if (!p.reference) throw new Error('GIFT_CARD_REFERENCE_REQUIRED');
          const gcRes = await client.query<{ id: string; balance: string; status: string; expires_at: string | null }>(
            `SELECT id, balance::text, status, expires_at FROM gift_cards
              WHERE organization_id = $1 AND code = $2 FOR UPDATE`,
            [args.organizationId, p.reference],
          );
          if (gcRes.rowCount === 0) throw new Error('GIFT_CARD_NOT_FOUND');
          const gc = gcRes.rows[0]!;
          if (gc.status !== 'active' && gc.status !== 'partially_used') throw new Error('GIFT_CARD_NOT_USABLE');
          if (gc.expires_at && new Date(gc.expires_at).getTime() < Date.now()) throw new Error('GIFT_CARD_EXPIRED');
          const balance = Number(gc.balance);
          if (amt > balance + 0.005) throw new Error('GIFT_CARD_INSUFFICIENT');
          const newBalance = round2(balance - amt);
          const newStatus = newBalance <= 0.005 ? 'used' : 'partially_used';
          await client.query(`UPDATE gift_cards SET balance = $1, status = $2 WHERE id = $3`, [newBalance, newStatus, gc.id]);
          await client.query(
            `INSERT INTO gift_card_movements
               (organization_id, gift_card_id, movement_type, amount_delta, balance_after, sale_id, user_id)
             VALUES ($1,$2,'use',$3,$4,NULL,$5)`,
            [args.organizationId, gc.id, -amt, newBalance, args.userId],
          );
        }

        // Enregistre le paiement de règlement (pour le Z).
        await client.query(
          `INSERT INTO account_settlement_payments
             (organization_id, customer_id, store_id, cash_session_id, user_id, method, amount, reference)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            args.organizationId, args.customerId, args.storeId ?? null,
            p.method === 'cash' ? cashSessionId : null,
            args.userId, p.method, amt, p.reference ?? null,
          ],
        );
      }

      // Espèces → entrée tiroir (comptée à la clôture / au X).
      if (cashSessionId && cashTotal > 0) {
        await client.query(
          `INSERT INTO cash_movements
             (organization_id, cash_session_id, movement_type, amount, reason, user_id)
           VALUES ($1,$2,'in',$3,$4,$5)`,
          [args.organizationId, cashSessionId, cashTotal, 'Règlement compte client', args.userId],
        );
      }

      // Crédite le solde en compte (réduit la dette du client).
      const balRes = await client.query<{ account_balance: string }>(
        `UPDATE customers SET account_balance = COALESCE(account_balance, 0) + $2, updated_at = now()
          WHERE id = $1 RETURNING account_balance::text`,
        [args.customerId, total],
      );
      const newBalance = Number(balRes.rows[0]?.account_balance ?? 0);
      for (const p of pays) {
        await recordAccountMovement(client, {
          organizationId: args.organizationId, customerId: args.customerId, storeId: args.storeId,
          movementType: 'settlement', amountDelta: round2(p.amount), balanceAfter: newBalance,
          method: p.method, reference: p.reference, userId: args.userId,
        });
      }

      // Solde les factures de période en attente (plus anciennes d'abord).
      const invs = await client.query<{ id: string; total_ttc: string }>(
        `SELECT id, total_ttc::text FROM invoices
          WHERE customer_id = $1 AND organization_id = $2
            AND status IN ('validated','sent','partially_paid','overdue')
          ORDER BY COALESCE(issue_date, created_at::date) ASC, created_at ASC FOR UPDATE`,
        [args.customerId, args.organizationId],
      );
      let remaining = total;
      const settled: string[] = [];
      for (const inv of invs.rows) {
        const ttc = Number(inv.total_ttc);
        if (remaining + 0.0001 >= ttc) {
          await client.query(
            `UPDATE invoices SET status = 'paid', paid_at = now(), updated_at = now(),
                    metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('settled_via', 'account')
              WHERE id = $1`,
            [inv.id],
          );
          remaining = round2(remaining - ttc);
          settled.push(inv.id);
        }
      }

      const fiscal = new FiscalCore(client);
      await fiscal.recordEvent({
        organizationId: args.organizationId,
        storeId: args.storeId ?? null,
        userId: args.userId,
        eventType: 'PAYMENT_REGISTERED',
        entityType: 'payment',
        entityId: null,
        payload: {
          customer_id: args.customerId, amount: total,
          methods: pays.map((p) => ({ method: p.method, amount: round2(p.amount) })),
          settled_invoice_ids: settled, new_account_balance: newBalance,
        },
        amountTtcDelta: 0,
      });

      return { new_balance: newBalance, settled_invoice_ids: settled, total };
    });
  }
}
