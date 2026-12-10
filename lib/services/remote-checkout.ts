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
  /** Code d'un taux de TVA actif de l'organisation (ex. "TVA20"). */
  taxRateCode: string;
  method: 'card' | 'check' | 'transfer' | 'other';
  /** Référence libre (ex. référence de virement bancaire). */
  reference?: string | null;
}

export interface RemoteCheckoutResult {
  saleId: string;
  receiptNumber: string;
}

/** Catégorie "Divers" de l'organisation, créée au besoin — même repli que
 *  resolveCategoryId dans order-intake.ts, pour qu'une ligne sans produit
 *  reste comptée dans les ventilations par catégorie. */
async function resolveDiversCategoryId(organizationId: string): Promise<string> {
  const existing = await query<{ id: string }>(
    `SELECT id FROM product_categories WHERE organization_id = $1 AND LOWER(TRIM(name)) = 'divers' LIMIT 1`,
    [organizationId],
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const created = await query<{ id: string }>(
    `INSERT INTO product_categories (organization_id, name) VALUES ($1, 'Divers') RETURNING id`,
    [organizationId],
  );
  return created.rows[0]!.id;
}

export async function createRemoteCheckoutSale(input: RemoteCheckoutInput): Promise<RemoteCheckoutResult> {
  const label = input.label.trim();
  if (!label) throw new Error('LABEL_REQUIRED');
  const amount = Number(input.amountTtc);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('AMOUNT_INVALID');

  const rateRes = await query<{ rate: string }>(
    `SELECT rate::text FROM tax_rates
      WHERE organization_id = $1 AND code = $2 AND is_active = TRUE`,
    [input.organizationId, input.taxRateCode],
  );
  if (rateRes.rowCount === 0) throw new Error('TAX_RATE_NOT_FOUND');
  const taxRate = Number(rateRes.rows[0]!.rate);

  const categoryId = await resolveDiversCategoryId(input.organizationId);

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
    label, unit_price_ttc: amount, quantity: 1, tax_rate: taxRate, tax_rate_code: input.taxRateCode,
    category_id: categoryId, metadata: { remote_checkout: true },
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
    payload: { store_id: input.storeId, label, amount, method: input.method, reference: input.reference ?? null },
  });

  return { saleId, receiptNumber: out.receiptNumber };
}
