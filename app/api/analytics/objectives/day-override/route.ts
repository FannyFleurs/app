import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';
import { upsertDailyOverride, deleteDailyOverride } from '@/lib/analytics/objectives-server';

export const dynamic = 'force-dynamic';

async function assertStoreInOrg(storeId: string, organizationId: string): Promise<boolean> {
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM stores WHERE id = $1 AND organization_id = $2`,
    [storeId, organizationId],
  );
  return rows.length > 0;
}

const putSchema = z.object({
  store_id: z.string().uuid(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  ca_ttc: z.number().min(0).max(1e9),
  tickets: z.number().int().min(0).max(100000).nullable().optional(),
  reason: z.string().trim().min(1).max(500),
});

/**
 * Corrige manuellement le CA réalisé d'un jour précis, sur la page Objectifs
 * de CA — cas d'anomalie ponctuelle (ex. une vente mal saisie qui fait
 * apparaître un CA du jour visiblement faux), sans toucher la vente
 * d'origine (souvent déjà figée — fn_protect_validated_sale). Voir migration
 * 0108 : priorité absolue sur le CA calculé depuis les ventes.
 */
export async function PUT(req: Request) {
  const g = await requirePermission('settings.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, putSchema);
  if ('response' in parsed) return parsed.response;
  const { store_id, day, ca_ttc, tickets, reason } = parsed.data;

  if (!(await assertStoreInOrg(store_id, g.user.organizationId))) {
    return jsonError('STORE_NOT_FOUND', 404);
  }

  await upsertDailyOverride({
    organizationId: g.user.organizationId, storeId: store_id, day,
    caTtc: ca_ttc, tickets: tickets ?? null, reason, updatedBy: g.user.id,
  });

  await audit({
    organizationId: g.user.organizationId, userId: g.user.id,
    action: 'daily_ca_override.set', entityType: 'daily_ca_override', entityId: null,
    payload: { store_id, day, ca_ttc, reason },
  });

  return NextResponse.json({ ok: true });
}

const deleteSchema = z.object({
  store_id: z.string().uuid(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/** Retire une correction : le CA du jour redevient celui calculé depuis les ventes. */
export async function DELETE(req: Request) {
  const g = await requirePermission('settings.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, deleteSchema);
  if ('response' in parsed) return parsed.response;
  const { store_id, day } = parsed.data;

  if (!(await assertStoreInOrg(store_id, g.user.organizationId))) {
    return jsonError('STORE_NOT_FOUND', 404);
  }

  await deleteDailyOverride(g.user.organizationId, store_id, day);

  await audit({
    organizationId: g.user.organizationId, userId: g.user.id,
    action: 'daily_ca_override.clear', entityType: 'daily_ca_override', entityId: null,
    payload: { store_id, day },
  });

  return NextResponse.json({ ok: true });
}
