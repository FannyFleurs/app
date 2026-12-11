import { query, withTransaction } from '@/lib/db/client';
import { ensureVirtualRegisterSession } from './virtual-register';
import { validateSaleAndNotify } from './sale-validate-and-notify';
import type { SalePaymentInput } from './sale-service';
import { SaleService } from './sale-service';
import { audit } from '@/lib/audit/log';

/**
 * Encaissement à distance (back-office) : encaisse un acompte/solde de
 * prestation (ex. fleurissement mariage) réglé par virement, SANS se
 * connecter à la caisse de la boutique concernée.
 *
 * Réutilise la caisse VIRTUELLE de la boutique — le même poste permanent qui
 * encaisse déjà automatiquement les commandes web/OGF (voir
 * virtual-register.ts, order-intake.ts) — plutôt qu'un poste physique : la
 * vente est scellée, fiscalement correcte et rattachée à la bonne boutique,
 * sans jamais exiger de session de caisse ouverte sur un appareil.
 *
 * Volontairement minimal, sur demande explicite de l'utilisateur :
 *   - PAS de fiche client (les mariages restent anonymes) ;
 *   - PAS de produit du catalogue : une seule ligne à libellé ET montant
 *     libres (« on ne nomme pas spécifiquement la vente ») ;
 *   - PAS de dette posée à l'avance : chaque acompte/solde est encaissé le
 *     jour où l'argent arrive réellement, jamais avant.
 */
export interface RemoteCheckoutInput {
  organizationId: string;
  userId: string;
  storeId: string;
  /** Libellé libre de la ligne (ex. « Acompte mariage », « Solde »). */
  label: string;
  /** Montant TTC encaissé. */
  amountTtc: number;
  /** Catégorie choisie — fixe la TVA appliquée (son taux par défaut), et
   *  sert aussi à ventiler correctement cet encaissement par famille dans
   *  les rapports (CA par catégorie), plutôt que de retomber sur « Divers ». */
  categoryId: string;
  method: 'card' | 'check' | 'transfer' | 'other';
  /** Référence libre (ex. référence de virement bancaire). */
  reference?: string | null;
}

export interface RemoteCheckoutResult {
  saleId: string;
  receiptNumber: string;
}

/**
 * TVA appliquée à partir d'une catégorie — même ordre de priorité que
 * resolveCategoryId/categoryDefaultTax dans order-intake.ts (la catégorie a
 * normalement son propre taux par défaut — fiche catégorie, migration 0078 —
 * sinon le défaut DE LA BOUTIQUE — settings `tax:<storeId>` — sinon le défaut
 * de l'organisation).
 */
async function resolveTaxRateForCategory(
  organizationId: string, storeId: string, categoryId: string,
): Promise<{ rate: number; code: string }> {
  const cat = await query<{ id: string; default_tax_rate_id: string | null }>(
    `SELECT id, default_tax_rate_id FROM product_categories
      WHERE id = $1 AND organization_id = $2 AND is_active = TRUE`,
    [categoryId, organizationId],
  );
  if (cat.rowCount === 0) throw new Error('CATEGORY_NOT_FOUND');
  const defaultTaxRateId = cat.rows[0]!.default_tax_rate_id;

  if (defaultTaxRateId) {
    const own = await query<{ rate: string; code: string }>(
      `SELECT rate::text, code FROM tax_rates WHERE id = $1 AND organization_id = $2`,
      [defaultTaxRateId, organizationId],
    );
    if (own.rowCount && own.rows[0]) return { rate: Number(own.rows[0].rate), code: own.rows[0].code };
  }

  const rates = await query<{ code: string; rate: string; is_default: boolean }>(
    `SELECT code, rate::text, is_default FROM tax_rates
      WHERE organization_id = $1 AND is_active = TRUE
      ORDER BY is_default DESC, rate DESC`,
    [organizationId],
  );
  if (rates.rowCount === 0) throw new Error('TAX_RATE_NOT_FOUND');

  const storeTax = await query<{ value: { default_code?: string | null } }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [organizationId, `tax:${storeId}`],
  );
  const storeDefaultCode = storeTax.rows[0]?.value?.default_code ?? null;
  const match = storeDefaultCode ? rates.rows.find((r) => r.code === storeDefaultCode) : null;
  const chosen = match ?? rates.rows.find((r) => r.is_default) ?? rates.rows[0]!;
  return { rate: Number(chosen.rate), code: chosen.code };
}

export async function createRemoteCheckoutSale(input: RemoteCheckoutInput): Promise<RemoteCheckoutResult> {
  const label = input.label.trim();
  if (!label) throw new Error('LABEL_REQUIRED');
  const amount = Number(input.amountTtc);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('AMOUNT_INVALID');

  const { rate: taxRate, code: taxRateCode } = await resolveTaxRateForCategory(
    input.organizationId, input.storeId, input.categoryId,
  );

  // Caisse virtuelle de LA boutique choisie : permanente, jamais liée à un
  // appareil — c'est elle qui rend possible l'encaissement sans s'y connecter.
  const { registerId, sessionId } = await ensureVirtualRegisterSession(
    input.organizationId, input.storeId, input.userId,
  );

  const saleId = await withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO sales
         (organization_id, store_id, register_id, cash_session_id, user_id, customer_id, status, notes)
       VALUES ($1,$2,$3,$4,$5,NULL,'draft',$6)
       RETURNING id`,
      [
        input.organizationId, input.storeId, registerId, sessionId, input.userId,
        'Encaissement à distance (back-office)',
      ],
    );
    return ins.rows[0]!.id;
  });

  await SaleService.setLines(saleId, input.organizationId, [{
    label, unit_price_ttc: amount, quantity: 1, tax_rate: taxRate, tax_rate_code: taxRateCode,
    category_id: input.categoryId, metadata: { remote_checkout: true },
  }]);

  const payments: SalePaymentInput[] = [{
    method: input.method, amount, reference: input.reference?.trim() || undefined,
  }];

  // Pas de tiroir à ouvrir (caisse virtuelle, sans appareil) et pas de
  // destinataire à notifier (vente anonyme, sans fiche client).
  const out = await validateSaleAndNotify({
    saleId, organizationId: input.organizationId, userId: input.userId, payments, skipDrawerKick: true,
  });

  await audit({
    organizationId: input.organizationId, userId: input.userId,
    action: 'remote_checkout.create', entityType: 'sale', entityId: saleId,
    payload: {
      store_id: input.storeId, label, amount, category_id: input.categoryId,
      tax_rate_code: taxRateCode, method: input.method, reference: input.reference ?? null,
    },
  });

  return { saleId, receiptNumber: out.receiptNumber };
}
