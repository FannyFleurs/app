import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson } from '@/lib/validation/api';
import { sendOrgEmail } from '@/lib/email/send';
import {
  EMAIL_KEY, emailKey, mergeEmailDefaults, maskApiKey, type EmailSettings,
} from '@/lib/settings/email';
import { encryptSecret, decryptSecret } from '@/lib/security/secret-crypto';

export const dynamic = 'force-dynamic';

/**
 * Charge la config email d'une boutique (repli sur la config organisation
 * quand la boutique n'a pas encore la sienne). Renvoie aussi si la config
 * affichée est propre à la boutique ou héritée.
 *
 * La clé API est chiffrée au repos (voir lib/security/secret-crypto.ts) :
 * déchiffrée ici à la lecture. Un échec de déchiffrement (clé maître
 * absente/incorrecte) ne fait jamais planter l'écran — traité comme "non
 * configuré", jamais une clé fausse utilisée pour un envoi ou réaffichée.
 */
async function load(
  orgId: string,
  storeId?: string | null,
): Promise<{ settings: EmailSettings; ownStore: boolean; decryptionFailed: boolean; rawApiKey: string }> {
  const storeKey = emailKey(storeId);
  const { rows } = await query<{ value: Partial<EmailSettings>; key: string }>(
    `SELECT value, key FROM settings
      WHERE organization_id = $1 AND key = ANY($2::text[])
      ORDER BY (key = $3) DESC
      LIMIT 1`,
    [orgId, [storeKey, EMAIL_KEY], storeKey],
  );
  const settings = mergeEmailDefaults(rows[0]?.value ?? null);
  let decryptionFailed = false;
  let apiKey = '';
  if (settings.api_key) {
    try {
      apiKey = decryptSecret(settings.api_key);
    } catch (err) {
      decryptionFailed = true;
      // eslint-disable-next-line no-console
      console.error('[email-settings] échec de déchiffrement', orgId, storeId ?? '(org)', err);
    }
  }
  return {
    settings: { ...settings, api_key: apiKey },
    ownStore: !!storeId && rows[0]?.key === storeKey,
    decryptionFailed,
    // Valeur EXACTE telle que stockée (chiffrée, ou en clair si héritée
    // d'avant ce mécanisme) — jamais ré-interprétée. Sert uniquement à ne pas
    // ÉCRASER une clé illisible par une chaîne vide quand on enregistre un
    // champ sans rapport (voir PATCH) : un échec de déchiffrement ne doit
    // jamais se traduire par une perte silencieuse de la clé stockée.
    rawApiKey: settings.api_key,
  };
}

export async function GET(req: Request) {
  const g = await requirePermission('settings.read');
  if ('response' in g) return g.response;
  const storeId = new URL(req.url).searchParams.get('store_id') || null;
  const { settings: s, ownStore, decryptionFailed } = await load(g.user.organizationId, storeId);
  return NextResponse.json({
    inherited: !!storeId && !ownStore,   // config affichée = héritée de l'organisation
    settings: {
      enabled: s.enabled,
      provider: s.provider,
      sender_email: s.sender_email,
      sender_name: s.sender_name,
      auto_send_invoice: s.auto_send_invoice,
      auto_send_receipt: s.auto_send_receipt,
      api_key: '',                        // jamais renvoyée en clair
      api_key_masked: s.api_key ? maskApiKey(s.api_key) : '',
      // Une clé EST enregistrée même si elle n'a pas pu être déchiffrée
      // (clé maître manquante/changée) : jamais affiché comme "non configuré"
      // dans ce cas, qui inviterait à en resaisir une sans le savoir.
      api_key_set: !!s.api_key || decryptionFailed,
      api_key_decryption_failed: decryptionFailed,
    },
  });
}

const schema = z.object({
  store_id: z.string().uuid().optional(),
  enabled: z.boolean().optional(),
  api_key: z.string().max(200).optional(),
  sender_email: z.string().email().or(z.literal('')).optional(),
  sender_name: z.string().max(120).optional(),
  auto_send_invoice: z.boolean().optional(),
  auto_send_receipt: z.boolean().optional(),
  /** Envoi d'un email de test à cette adresse (ne modifie pas la config). */
  test_to: z.string().email().optional(),
});

export async function PATCH(req: Request) {
  const g = await requirePermission('settings.write');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;
  const d = parsed.data;
  const storeId = d.store_id ?? null;

  const { settings: existing, rawApiKey } = await load(g.user.organizationId, storeId);

  // Test d'envoi (avant sauvegarde éventuelle) : utilise la config existante.
  // `allowDisabled` : on peut tester la clé/expéditeur avant d'activer l'envoi.
  if (d.test_to) {
    if (!existing.api_key || !existing.sender_email) {
      return NextResponse.json({
        error: 'NOT_CONFIGURED',
        message: 'Renseigne la clé API Brevo et l’email expéditeur, puis clique sur « Enregistrer » avant de tester.',
      }, { status: 400 });
    }
    const res = await sendOrgEmail({
      organizationId: g.user.organizationId,
      storeId,
      to: d.test_to,
      subject: 'Test d’envoi HelloPos',
      html: '<p>Ceci est un email de test envoyé depuis HelloPos via Brevo. '
        + 'Si vous le recevez, la configuration est correcte ✅.</p>',
      allowDisabled: true,
    });
    if (!res.ok) {
      const message = res.error === 'NOT_CONFIGURED'
        ? 'Renseigne la clé API Brevo et l’email expéditeur, puis enregistre avant de tester.'
        : `Brevo a refusé l’envoi : ${res.detail ?? 'erreur inconnue'}. `
          + 'Vérifie que la clé est une clé « API v3 » valide et que l’expéditeur est vérifié dans Brevo.';
      return NextResponse.json({ error: res.error, detail: res.detail, message }, { status: 400 });
    }
    return NextResponse.json({ tested: true });
  }

  const next: EmailSettings = {
    ...existing,
    enabled: d.enabled ?? existing.enabled,
    sender_email: d.sender_email ?? existing.sender_email,
    sender_name: d.sender_name ?? existing.sender_name,
    auto_send_invoice: d.auto_send_invoice ?? existing.auto_send_invoice,
    auto_send_receipt: d.auto_send_receipt ?? existing.auto_send_receipt,
    // Clé : conservée si non fournie / vide (le front envoie vide = inchangé).
    api_key: d.api_key && d.api_key.trim() ? d.api_key.trim() : existing.api_key,
    provider: 'brevo',
  };

  // Chiffrée avant stockage (voir lib/security/secret-crypto.ts) — y compris
  // quand la clé est INCHANGÉE (`next.api_key` vient alors de `existing`,
  // déjà déchiffrée par `load()` : l'écrire telle quelle réécrirait la clé en
  // clair à chaque sauvegarde d'un champ sans rapport, ex. le nom d'expéditeur).
  //
  // Si la clé stockée n'a PAS pu être déchiffrée (clé maître absente/changée)
  // et qu'aucune nouvelle clé n'est fournie, `existing.api_key` est vide —
  // la réencoder écraserait silencieusement la clé illisible par rien du
  // tout. On garde alors la valeur BRUTE telle que stockée, inchangée.
  const toStore: EmailSettings = {
    ...next,
    api_key: next.api_key ? encryptSecret(next.api_key) : rawApiKey,
  };

  await query(
    `INSERT INTO settings (organization_id, key, value, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (organization_id, key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [g.user.organizationId, emailKey(storeId), JSON.stringify(toStore)],
  );
  return NextResponse.json({ ok: true });
}
