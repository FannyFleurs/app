import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';
import {
  PUBLIC_CA_WIDGET_KEY, mergePublicCaWidgetDefaults,
} from '@/lib/settings/public-ca-widget';

export async function GET() {
  const g = await requirePermission('settings.read');
  if ('response' in g) return g.response;
  const { rows } = await query<{ value: Partial<{ enabled: boolean }> }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [g.user.organizationId, PUBLIC_CA_WIDGET_KEY],
  );
  const settings = mergePublicCaWidgetDefaults(rows[0]?.value ?? null);
  return NextResponse.json({ settings, organization_id: g.user.organizationId });
}

const schema = z.object({ enabled: z.boolean() });

export async function PATCH(req: Request) {
  const g = await requirePermission('settings.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;

  const settings = { enabled: parsed.data.enabled };
  await query(
    `INSERT INTO settings (organization_id, key, value, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [g.user.organizationId, PUBLIC_CA_WIDGET_KEY, JSON.stringify(settings), g.user.id],
  );
  await audit({
    organizationId: g.user.organizationId, userId: g.user.id,
    action: 'settings.public_ca_widget.update',
    entityType: 'settings', entityId: null,
    payload: { enabled: settings.enabled },
    severity: settings.enabled ? 'warn' : 'info',
  });

  return NextResponse.json({ settings, organization_id: g.user.organizationId });
}
