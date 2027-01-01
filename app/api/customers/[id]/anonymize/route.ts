import { NextResponse } from 'next/server';
import { query, withTransaction } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';

export const dynamic = 'force-dynamic';

/**
 * Droit à l'effacement (RGPD, article 17) : efface les données
 * IDENTIFIANTES du client, sans toucher à ce que la loi fiscale impose de
 * conserver 6 ans (ventes, factures — liées par `customer_id`, jamais
 * supprimées). Irréversible : pas de marche arrière possible une fois
 * anonymisé (voir `is_anonymized`, vérifié par toutes les recherches
 * clients existantes).
 *
 * - `customer_addresses` et `wallet_passes` (carte Apple/Google Wallet,
 *   jeton d'authentification) sont des données purement personnelles sans
 *   obligation de conservation : supprimées (wallet_devices suit par
 *   ON DELETE CASCADE).
 * - `company_name` reçoit un libellé de repli : sans lui, `display_name`
 *   (COALESCE sur prénom/nom, eux aussi effacés) deviendrait vide, et
 *   l'historique de vente afficherait un client sans aucun nom.
 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('customers.anonymize');
  if ('response' in g) return g.response;

  const cur = await query<{ id: string; is_anonymized: boolean }>(
    `SELECT id, is_anonymized FROM customers WHERE id = $1 AND organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (cur.rowCount === 0) return jsonError('NOT_FOUND', 404);
  if (cur.rows[0]!.is_anonymized) return jsonError('ALREADY_ANONYMIZED', 409);

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE customers SET
          first_name = NULL, last_name = NULL, company_name = 'Client anonymisé',
          email = NULL, billing_email = NULL, phone = NULL,
          siret = NULL, siren = NULL, vat_number = NULL,
          public_service_code = NULL, commitment_number = NULL,
          address = '{}'::jsonb, internal_notes = NULL, loyalty_code = NULL,
          consent_email = FALSE, consent_sms = FALSE,
          is_anonymized = TRUE, archived_at = COALESCE(archived_at, now()),
          updated_by = $3, updated_at = now()
        WHERE id = $1 AND organization_id = $2`,
      [params.id, g.user.organizationId, g.user.id],
    );
    await client.query(`DELETE FROM customer_addresses WHERE customer_id = $1`, [params.id]);
    await client.query(`DELETE FROM wallet_passes WHERE customer_id = $1`, [params.id]);
  });

  await audit({
    organizationId: g.user.organizationId,
    userId: g.user.id,
    action: 'customers.anonymize',
    entityType: 'customer',
    entityId: params.id,
    payload: {},
    severity: 'security',
  });

  return NextResponse.json({ ok: true });
}
