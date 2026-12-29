// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Incident réel signalé en production : les tickets de clôture (Z,
 * prélèvement) de la boutique de Mortagne sont sortis sur l'imprimante de
 * Plante Verte. Cause : `loadIpPrinterSettings` replie sur la configuration
 * ORGANISATION quand une boutique n'a pas encore la sienne propre — pensé
 * pour un commerce mono-boutique, mais une adresse IP d'imprimante est un
 * appareil physique propre à UN lieu. Pire : la route PATCH relit la
 * configuration EFFECTIVE (via ce repli) pour préserver les champs non
 * modifiés, donc enregistrer ne serait-ce que la largeur pour Mortagne (sans
 * y retoucher l'IP) recopiait SILENCIEUSEMENT et DÉFINITIVEMENT l'IP de
 * Plante Verte dans la clé propre de Mortagne.
 *
 * Correctif : à plusieurs boutiques (stores.length > 1), aucun repli
 * organisation, ni en lecture ni comme base de fusion en écriture. Une
 * boutique mono-commerce garde l'ancien comportement (repli autorisé).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));

const { GET: ipPrinterGet, PATCH: ipPrinterPatch } = await import('@/app/api/settings/ip-printer/route');
const { loadIpPrinterSettings } = await import('@/lib/settings/ip-printer-server');

describe.skipIf(!hasDb)('Imprimante IP — isolation entre boutiques', () => {
  let organizationId: string;
  let plantevertId: string;
  let mortagneId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test IP Printer Isolation ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const a = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'PV', 'Plante Verte') RETURNING id`,
      [organizationId],
    );
    plantevertId = a.rows[0]!.id;
    const b = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'MT', 'Mortagne') RETURNING id`,
      [organizationId],
    );
    mortagneId = b.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `ipiso-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => { await pool.end(); });

  it('loadIpPrinterSettings(allowOrgFallback=false) ne reprend pas la valeur d\'une autre clé', async () => {
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, 'ip_printer', $2)`,
      [organizationId, JSON.stringify({ enabled: true, host: '192.168.1.50', port: 9100, width_dots: 576 })],
    );
    // Avec repli (comportement mono-boutique) : reprend la valeur organisation.
    const withFallback = await loadIpPrinterSettings(organizationId, mortagneId, true);
    expect(withFallback.host).toBe('192.168.1.50');
    // Sans repli (plusieurs boutiques) : Mortagne n'a pas sa propre config -> défauts.
    const withoutFallback = await loadIpPrinterSettings(organizationId, mortagneId, false);
    expect(withoutFallback.host).toBe('');
    expect(withoutFallback.enabled).toBe(false);
  });

  it(
    "PATCH pour une boutique SANS config propre, dans une organisation à plusieurs boutiques, n'hérite jamais l'IP d'une autre boutique",
    async () => {
      // Plante Verte a SA PROPRE configuration (jamais celle au niveau organisation).
      await query(
        `INSERT INTO settings (organization_id, key, value)
         VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
        [organizationId, `ip_printer:${plantevertId}`, JSON.stringify({ enabled: true, host: '10.0.0.1', port: 9100, width_dots: 576 })],
      );

      // Mortagne n'a ENCORE AUCUNE config propre. L'admin enregistre juste une
      // largeur depuis le formulaire (qui envoie systématiquement tous les
      // champs, y compris ceux affichés par GET) — host vide, comme GET le
      // renvoie maintenant pour une boutique non configurée.
      const getRes = await ipPrinterGet(new Request(
        `https://x.test/api/settings/ip-printer?store_id=${mortagneId}`,
      ));
      const getBody = await getRes.json() as { settings: { host: string; enabled: boolean } };
      expect(getBody.settings.host).toBe('');
      expect(getBody.settings.enabled).toBe(false);

      const patchRes = await ipPrinterPatch(new Request('https://x.test/api/settings/ip-printer', {
        method: 'PATCH',
        body: JSON.stringify({
          store_id: mortagneId,
          enabled: getBody.settings.enabled, host: getBody.settings.host, port: 9100, width_dots: 550,
        }),
      }));
      expect(patchRes.status).toBe(200);

      // Mortagne doit rester SANS IP (surtout pas celle de Plante Verte),
      // et Plante Verte doit rester inchangée.
      const mortagneAfter = await loadIpPrinterSettings(organizationId, mortagneId, false);
      expect(mortagneAfter.host).toBe('');
      expect(mortagneAfter.width_dots).toBe(550);
      const plantevertAfter = await loadIpPrinterSettings(organizationId, plantevertId, false);
      expect(plantevertAfter.host).toBe('10.0.0.1');
    },
  );

  it('organisation mono-boutique : conserve le repli existant (pas de régression)', async () => {
    const soloOrg = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test IP Printer Solo ${randomUUID()}`],
    );
    const soloOrgId = soloOrg.rows[0]!.id;
    const soloStore = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'S', 'Boutique unique') RETURNING id`,
      [soloOrgId],
    );
    const soloStoreId = soloStore.rows[0]!.id;
    const soloUser = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Solo', 'owner') RETURNING id`,
      [soloOrgId, `ipiso-solo-${randomUUID()}@example.test`],
    );
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, 'ip_printer', $2)`,
      [soloOrgId, JSON.stringify({ enabled: true, host: '172.16.0.9', port: 9100, width_dots: 576 })],
    );
    currentUser = { id: soloUser.rows[0]!.id, organizationId: soloOrgId, email: 'x', fullName: 'Solo', role: 'owner' };

    const getRes = await ipPrinterGet(new Request(
      `https://x.test/api/settings/ip-printer?store_id=${soloStoreId}`,
    ));
    const getBody = await getRes.json() as { settings: { host: string } };
    expect(getBody.settings.host).toBe('172.16.0.9');
  });
});
