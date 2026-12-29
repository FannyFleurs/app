// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { SaleService } from '@/lib/services/sale-service';
import { CashSessionService } from '@/lib/services/cash-session-service';
import { ClosingService } from '@/lib/services/closing-service';
import { enqueueZReportPrint, enqueueAutoWithdrawalPrint } from '@/lib/services/cloudprnt/print-report';

/**
 * Incident réel signalé en production (organisation à plusieurs boutiques,
 * ex. Fanny Fleurs — Plante Verte / Mortagne / Alençon) : le Z et le ticket de
 * prélèvement automatique d'une boutique ne reflétaient pas ses PROPRES
 * réglages. Cause : une boutique jamais configurée individuellement
 * (receipt/cash) héritait silencieusement, via `loadReceiptSettings` /
 * `loadScopedSettingValue`, de la configuration au niveau ORGANISATION — en
 * réalité celle d'une AUTRE boutique (la première configurée, souvent au
 * moment où l'organisation n'avait encore qu'une seule boutique).
 *
 * Intégration contre une VRAIE base Postgres.
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('Clôture — isolation des réglages d\'impression entre boutiques', () => {
  let organizationId: string;
  let userId: string;
  let productId: string;
  let businessDate: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Closure Print Isolation ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;

    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `cpiso-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;

    const taxRate = await query<{ id: string }>(
      `INSERT INTO tax_rates (organization_id, code, label, rate) VALUES ($1, 'STD', '20%', 20) RETURNING id`,
      [organizationId],
    );
    const product = await query<{ id: string }>(
      `INSERT INTO products (organization_id, name, unit, tax_rate_id, sale_price_ttc)
       VALUES ($1, 'Bouquet test', 'unité', $2, 50) RETURNING id`,
      [organizationId, taxRate.rows[0]!.id],
    );
    productId = product.rows[0]!.id;

    businessDate = new Date().toISOString().slice(0, 10);
  });

  afterAll(async () => { await pool.end(); });

  async function makeStore(name: string): Promise<{ storeId: string; registerId: string }> {
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, $2, $2) RETURNING id`,
      [organizationId, name],
    );
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse') RETURNING id`,
      [organizationId, store.rows[0]!.id],
    );
    return { storeId: store.rows[0]!.id, registerId: register.rows[0]!.id };
  }

  async function setSetting(key: string, storeId: string | null, value: unknown): Promise<void> {
    await query(
      `INSERT INTO settings (organization_id, key, value) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [organizationId, storeId ? `${key}:${storeId}` : key, JSON.stringify(value)],
    );
  }

  it(
    "une boutique sans configuration propre n'hérite PAS du réglage d'une autre boutique de la même organisation",
    async () => {
      // Plante Verte : configurée en premier, Z auto-imprimé, pas de
      // prélèvement auto — et ENREGISTRÉE AU NIVEAU ORGANISATION (comme le
      // ferait un commerce mono-boutique avant l'ouverture d'autres
      // boutiques, ou un admin qui ne réalise pas la portée de son réglage).
      const plantevert = await makeStore('Plante Verte');
      await setSetting('opening_float', plantevert.storeId, { mode: 'fixed', amount: 100 });
      await setSetting('receipt', null, { auto_print_z: true });
      await setSetting('cash', null, { print_auto_withdrawal_receipt: true });

      // Alençon : nouvelle boutique, JAMAIS configurée individuellement pour
      // receipt/cash (aucune clé `receipt:<storeId>` ni `cash:<storeId>` —
      // seul opening_float est propre à elle, pour avoir un surplus à
      // prélever). Ce qu'elle VOUDRAIT (prélèvement auto, pas de Z auto) n'a
      // donc jamais été explicitement enregistré pour elle.
      const alencon = await makeStore('Alençon');
      await setSetting('opening_float', alencon.storeId, { mode: 'fixed', amount: 100 });
      await query(
        `INSERT INTO cloudprnt_printers (organization_id, store_id, mac, label, role)
         VALUES ($1, $2, $3, 'Imprimante ticket', 'receipt')`,
        [organizationId, alencon.storeId, `aa:bb:cc:${randomUUID().slice(0, 8)}`],
      );

      await CashSessionService.open({
        organizationId, storeId: alencon.storeId, registerId: alencon.registerId, userId, openingFloat: 100,
      });
      const draft = await SaleService.createDraft({
        organizationId, storeId: alencon.storeId, registerId: alencon.registerId, userId,
      });
      await SaleService.setLines(draft.id, organizationId, [{
        product_id: productId, label: 'Bouquet test', unit_price_ttc: 70, quantity: 1,
        tax_rate: 20, tax_rate_code: 'STD',
      }]);
      await SaleService.validate({
        saleId: draft.id, organizationId, userId,
        payments: [{ method: 'cash', amount: 70, label: 'Espèces' }],
      });
      const sealed = await ClosingService.sealDaily({
        organizationId, storeId: alencon.storeId, userId, businessDate,
      });

      // Alençon n'a RIEN enregistré elle-même : elle doit obtenir les
      // VALEURS PAR DÉFAUT (désactivées), jamais celles — opposées — que
      // Plante Verte a enregistrées au niveau organisation. Avant le
      // correctif, les deux assertions suivantes échouaient : le Z
      // s'imprimait (hérité à tort de Plante Verte) et le prélèvement
      // automatique AUSSI (hérité à tort), alors qu'aucun des deux n'a de
      // sens pour une boutique qui n'a jamais rien configuré.
      const zResult = await enqueueZReportPrint({ organizationId, userId, closureId: sealed.daily_closure_id });
      expect(zResult).toEqual({ printed: false, reason: 'DISABLED' });

      const withdrawalResult = await enqueueAutoWithdrawalPrint({
        organizationId, userId, closureId: sealed.daily_closure_id,
      });
      expect(withdrawalResult).toEqual({ printed: false, reason: 'DISABLED' });
    },
  );
});
