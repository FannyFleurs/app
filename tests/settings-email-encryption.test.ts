import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID, randomBytes } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Suite à l'audit sécurité données clients : la clé API Brevo était stockée
 * EN CLAIR dans `settings` (contrairement à Stripe, déjà chiffré). Cette
 * suite vérifie, contre une VRAIE base Postgres, que :
 *  1. La clé est chiffrée au repos (préfixe `enc:v1:`, jamais le texte en
 *     clair, ni même un extrait reconnaissable).
 *  2. Elle reste correctement déchiffrable par le chemin réellement utilisé
 *     à l'envoi (`loadEmailSettings`, lib/email/send.ts).
 *  3. Un ré-enregistrement d'un champ SANS RAPPORT (ex. le nom d'expéditeur)
 *     ne ré-écrit jamais la clé en clair, et ne l'efface jamais si son
 *     déchiffrement échoue (clé maître absente/changée) — même classe de
 *     bug que celui corrigé ici, présent dans le patron Stripe existant.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET, PATCH } = await import('@/app/api/settings/email/route');
const { loadEmailSettings } = await import('@/lib/email/send');

const originalKey = process.env.SECRETS_ENCRYPTION_KEY;
function setKey(v: string | undefined) {
  if (v === undefined) delete process.env.SECRETS_ENCRYPTION_KEY;
  else process.env.SECRETS_ENCRYPTION_KEY = v;
}

function req(init?: RequestInit) {
  return new Request('https://x.test/api/settings/email', init);
}

describe.skipIf(!hasDb)('Réglages email (Brevo) — chiffrement de la clé API au repos', () => {
  let organizationId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Email Settings ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `email-sec-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
    setKey(randomBytes(32).toString('hex'));
  });

  afterAll(async () => {
    setKey(originalKey);
    await pool.end();
  });

  async function rawStoredKey(): Promise<string> {
    const r = await query<{ value: { api_key: string } }>(
      `SELECT value FROM settings WHERE organization_id = $1 AND key = 'email'`,
      [organizationId],
    );
    return r.rows[0]!.value.api_key;
  }

  it("PATCH chiffre la clé API au repos (jamais en clair en base)", async () => {
    setKey(randomBytes(32).toString('hex'));
    const secret = `xkeysib-${randomUUID()}`;
    const res = await PATCH(req({
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: secret, sender_email: 'shop@example.test' }),
    }));
    expect(res.status).toBe(200);

    const stored = await rawStoredKey();
    expect(stored.startsWith('enc:v1:')).toBe(true);
    expect(stored).not.toContain(secret);
    expect(stored).not.toBe(secret);
  });

  it("GET ne renvoie jamais la clé en clair, mais signale qu'elle est configurée", async () => {
    const res = await GET(req());
    const j = await res.json() as { settings: { api_key: string; api_key_set: boolean; api_key_masked: string } };
    expect(j.settings.api_key).toBe('');
    expect(j.settings.api_key_set).toBe(true);
    expect(j.settings.api_key_masked).toMatch(/^••••••••/);
  });

  it("loadEmailSettings (chemin d'envoi réel) déchiffre correctement la clé stockée", async () => {
    setKey(randomBytes(32).toString('hex'));
    const secret = `xkeysib-${randomUUID()}`;
    await PATCH(req({
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: secret }),
    }));
    const loaded = await loadEmailSettings(organizationId, null);
    expect(loaded.api_key).toBe(secret);
  });

  it("ré-enregistrer un champ sans rapport (sender_name) NE RÉÉCRIT PAS la clé en clair, et la clé reste déchiffrable à l'identique", async () => {
    setKey(randomBytes(32).toString('hex'));
    const secret = `xkeysib-${randomUUID()}`;
    await PATCH(req({
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: secret }),
    }));
    const firstStored = await rawStoredKey();

    await PATCH(req({
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender_name: 'La Boutique' }),
    }));
    const secondStored = await rawStoredKey();

    expect(secondStored.startsWith('enc:v1:')).toBe(true);
    expect(secondStored).not.toBe(secret);
    const loaded = await loadEmailSettings(organizationId, null);
    expect(loaded.api_key).toBe(secret);
    void firstStored; // le ré-enregistrement peut changer l'IV : seule la valeur déchiffrée compte
  });

  it("si le déchiffrement échoue (clé maître changée) et qu'aucune nouvelle clé n'est fournie, la valeur stockée N'EST PAS écrasée par du vide", async () => {
    setKey(randomBytes(32).toString('hex'));
    const secret = `xkeysib-${randomUUID()}`;
    await PATCH(req({
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: secret }),
    }));
    const beforeRotation = await rawStoredKey();
    expect(beforeRotation.startsWith('enc:v1:')).toBe(true);

    // Rotation de la clé maître (simulée) : le secret stocké devient illisible.
    setKey(randomBytes(32).toString('hex'));

    const getRes = await GET(req());
    const getJ = await getRes.json() as { settings: { api_key_set: boolean; api_key_decryption_failed: boolean } };
    expect(getJ.settings.api_key_decryption_failed).toBe(true);
    expect(getJ.settings.api_key_set).toBe(true); // jamais affiché comme "non configuré"

    // Enregistrement d'un champ sans rapport, SANS ressaisir la clé.
    const patchRes = await PATCH(req({
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender_name: 'Nouvelle Enseigne' }),
    }));
    expect(patchRes.status).toBe(200);

    const afterRotation = await rawStoredKey();
    // La valeur brute stockée doit être EXACTEMENT préservée (pas vidée).
    expect(afterRotation).toBe(beforeRotation);
  });
});
