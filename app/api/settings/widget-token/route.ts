import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson, jsonError } from '@/lib/validation/api';
import { audit } from '@/lib/audit/log';
import { sha256Hex } from '@/lib/settings/order-integration-server';
import {
  generateWidgetToken, loadWidgetToken, saveWidgetToken,
} from '@/lib/settings/widget-token-server';

/** Vue publique : jamais le hash, jamais le jeton en clair après sa création. */
function toPublic(s: { enabled: boolean; token_hint: string | null }) {
  return { enabled: s.enabled, token_set: !!s.token_hint, token_hint: s.token_hint };
}

export async function GET() {
  const g = await requirePermission('settings.read');
  if ('response' in g) return g.response;
  const settings = await loadWidgetToken(g.user.organizationId);
  return NextResponse.json({ settings: toPublic(settings) });
}

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  /** true : (re)génère un nouveau jeton, montré UNE SEULE FOIS dans la réponse. */
  regenerate: z.boolean().optional(),
});

export async function PATCH(req: Request) {
  const g = await requirePermission('settings.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, patchSchema);
  if ('response' in parsed) return parsed.response;

  const existing = await loadWidgetToken(g.user.organizationId);
  let token: string | null = null;
  let next = { ...existing };

  if (parsed.data.regenerate) {
    token = generateWidgetToken();
    next = { enabled: true, token_hash: sha256Hex(token), token_hint: token.slice(-6) };
  } else if (parsed.data.enabled !== undefined) {
    if (parsed.data.enabled && !existing.token_hash) {
      return jsonError('NO_TOKEN_YET', 422, { message: 'Générez d\'abord un jeton.' });
    }
    next.enabled = parsed.data.enabled;
  }

  await saveWidgetToken(g.user.organizationId, next, g.user.id);
  await audit({
    organizationId: g.user.organizationId, userId: g.user.id,
    action: 'settings.widget_token.update',
    entityType: 'settings', entityId: null,
    payload: { enabled: next.enabled, regenerated: !!parsed.data.regenerate },
  });

  return NextResponse.json({ settings: toPublic(next), token });
}
