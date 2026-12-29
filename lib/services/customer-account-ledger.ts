import 'server-only';
import type { PoolClient } from 'pg';

/**
 * Journal des mouvements du solde « en compte » d'un client (migration
 * 0109) : trace CHAQUE changement de customers.account_balance, pour
 * pouvoir répondre après coup à « qu'est-ce qui a réellement été réglé,
 * quand, par qui, avec quoi » — jusqu'ici, account_balance n'était qu'une
 * valeur mutable sans historique.
 *
 * `amountDelta` suit la même convention que account_balance lui-même :
 * négatif = augmente la dette (vente en compte), positif = la réduit
 * (règlement, annulation d'une vente en compte, retour).
 *
 * Appelé APRÈS l'UPDATE customers qui a produit `balanceAfter`, dans la
 * MÊME transaction (client passé explicitement) — jamais une écriture
 * séparée qui pourrait diverger du solde réel.
 */
export async function recordAccountMovement(
  client: Pick<PoolClient, 'query'>,
  args: {
    organizationId: string;
    customerId: string;
    storeId?: string | null;
    movementType: 'sale_deferred' | 'sale_cancel' | 'return' | 'settlement' | 'correction';
    amountDelta: number;
    balanceAfter: number;
    method?: string | null;
    reference?: string | null;
    saleId?: string | null;
    invoiceId?: string | null;
    reason?: string | null;
    userId?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO customer_account_movements
       (organization_id, customer_id, store_id, movement_type, amount_delta, balance_after,
        method, reference, sale_id, invoice_id, reason, user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      args.organizationId, args.customerId, args.storeId ?? null, args.movementType,
      args.amountDelta, args.balanceAfter, args.method ?? null, args.reference ?? null,
      args.saleId ?? null, args.invoiceId ?? null, args.reason ?? null, args.userId ?? null,
    ],
  );
}
