import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query, withTransaction } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';

export const dynamic = 'force-dynamic';

/**
 * Supprime un lot d'opération commerciale de l'historique — quel que soit
 * son statut (en attente ou déjà imprimé). N'annule PAS la remise réellement
 * appliquée sur les produits (gérée séparément, fiche produit ou une
 * nouvelle opération) : c'est un nettoyage de l'historique/de la file
 * d'impression en attente, pas une annulation de prix.
 */
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('products.write');
  if ('response' in g) return g.response;

  const batch = await query<{ id: string; op_name: string }>(
    `SELECT id, op_name FROM commercial_operation_batches WHERE id = $1 AND organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (batch.rowCount === 0) return jsonError('NOT_FOUND', 404);

  await query(`DELETE FROM commercial_operation_batches WHERE id = $1`, [params.id]);

  await audit({
    organizationId: g.user.organizationId,
    userId: g.user.id,
    action: 'products.promo.batch_delete',
    entityType: 'commercial_operation_batch',
    entityId: params.id,
    payload: { op_name: batch.rows[0]!.op_name },
  });

  return NextResponse.json({ ok: true });
}

const patchSchema = z.object({
  product_id: z.string().uuid(),
  discount_pct: z.number().min(1).max(95),
  // true : l'appelant vient d'imprimer CET article directement (CloudPRNT,
  // voir /api/cloudprnt/print-promo-labels) — l'article est marqué imprimé
  // tout de suite, au lieu de repasser en attente pour la caisse. Par
  // défaut false : comportement historique (repasse en attente).
  mark_printed: z.boolean().optional(),
});

/**
 * Modifie le taux de remise d'UN article du lot. Par défaut, le repasse en
 * attente d'impression — il réapparaît dans la file de la caisse (page
 * Étiquettes). Avec `mark_printed: true` (après une impression directe
 * réussie depuis cette même fiche produit), le marque imprimé tout de
 * suite à la place.
 *
 * Met à jour le produit (remise réellement appliquée) ET l'instantané du
 * lot (historique fidèle à ce qui a été réellement imprimé par la suite).
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('products.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, patchSchema);
  if ('response' in parsed) return parsed.response;
  const { product_id, discount_pct, mark_printed } = parsed.data;

  const batch = await query<{ id: string; starts_at: string; ends_at: string }>(
    `SELECT id, starts_at::text, ends_at::text FROM commercial_operation_batches
      WHERE id = $1 AND organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (batch.rowCount === 0) return jsonError('NOT_FOUND', 404);
  const { starts_at, ends_at } = batch.rows[0]!;

  const item = await query<{ id: string }>(
    `SELECT id FROM commercial_operation_batch_items WHERE batch_id = $1 AND product_id = $2`,
    [params.id, product_id],
  );
  if (item.rowCount === 0) return jsonError('ITEM_NOT_FOUND', 404);
  const itemId = item.rows[0]!.id;

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE products
          SET discount_type = 'percent', discount_value = $3,
              discount_starts_at = $4, discount_ends_at = $5
        WHERE id = $1 AND organization_id = $2`,
      [product_id, g.user.organizationId, discount_pct, starts_at, ends_at],
    );
    await client.query(
      `UPDATE commercial_operation_batch_items
          SET discount_pct = $2, printed_at = ${mark_printed ? 'now()' : 'NULL'}
        WHERE id = $1`,
      [itemId, discount_pct],
    );
    if (mark_printed) {
      // Imprimé directement : le lot passe "imprimé" seulement si TOUS ses
      // articles le sont désormais (même règle que le marquage par
      // catégorie, voir batches/[id]/route.ts).
      const { rows } = await client.query<{ reste: string }>(
        `SELECT count(*) AS reste FROM commercial_operation_batch_items
          WHERE batch_id = $1 AND printed_at IS NULL`,
        [params.id],
      );
      await client.query(
        `UPDATE commercial_operation_batches SET status = $2 WHERE id = $1`,
        [params.id, Number(rows[0]!.reste) === 0 ? 'printed' : 'pending'],
      );
    } else {
      // Au moins un article redevient « pas encore imprimé » : le lot
      // reparaît dans la file d'attente de la caisse.
      await client.query(
        `UPDATE commercial_operation_batches SET status = 'pending' WHERE id = $1`,
        [params.id],
      );
    }
  });

  await audit({
    organizationId: g.user.organizationId,
    userId: g.user.id,
    action: 'products.promo.item_update',
    entityType: 'commercial_operation_batch_item',
    entityId: itemId,
    payload: { batch_id: params.id, product_id, discount_pct, mark_printed: !!mark_printed },
  });

  return NextResponse.json({ ok: true });
}
