import 'server-only';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { query } from '@/lib/db/client';
import { sha256Hex } from './order-integration-server';
import {
  WIDGET_TOKEN_KEY, mergeWidgetTokenDefaults, type WidgetTokenSettings,
} from './widget-token';

/** Jeton opaque montré une seule fois (préfixe repérable + 32 octets base64url). */
export function generateWidgetToken(): string {
  return `hpw_${randomBytes(32).toString('base64url')}`;
}

export async function loadWidgetToken(organizationId: string): Promise<WidgetTokenSettings> {
  const { rows } = await query<{ value: Partial<WidgetTokenSettings> }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [organizationId, WIDGET_TOKEN_KEY],
  );
  return mergeWidgetTokenDefaults(rows[0]?.value ?? null);
}

export async function saveWidgetToken(
  organizationId: string,
  value: WidgetTokenSettings,
  updatedBy: string | null,
): Promise<void> {
  await query(
    `INSERT INTO settings (organization_id, key, value, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [organizationId, WIDGET_TOKEN_KEY, JSON.stringify(value), updatedBy],
  );
}

/**
 * Résout l'organisation à partir du jeton présenté par le widget. Ne renvoie
 * une organisation que si le réglage est ACTIVÉ et le hash colle (comparaison
 * à temps constant) — même principe que resolveOrgByOrderToken.
 */
export async function resolveOrgByWidgetToken(token: string): Promise<string | null> {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const hash = sha256Hex(trimmed);
  const hashBuf = Buffer.from(hash, 'hex');

  const { rows } = await query<{ organization_id: string; value: Partial<WidgetTokenSettings> }>(
    `SELECT organization_id, value FROM settings WHERE key = $1`,
    [WIDGET_TOKEN_KEY],
  );
  for (const row of rows) {
    const s = mergeWidgetTokenDefaults(row.value);
    if (!s.enabled || !s.token_hash) continue;
    const candidate = Buffer.from(s.token_hash, 'hex');
    if (candidate.length === hashBuf.length && timingSafeEqual(candidate, hashBuf)) {
      return row.organization_id;
    }
  }
  return null;
}
