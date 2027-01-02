import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { SaleService } from '@/lib/services/sale-service';
import { validateSaleAndNotify } from '@/lib/services/sale-validate-and-notify';
import { CashSessionService } from '@/lib/services/cash-session-service';

/**
 * Vente d'une carte cadeau : en plus du ticket (déjà imprimé sur
 * l'imprimante TICKET si configurée), une étiquette (code-barres — même
 * valeur/symbologie que sur le ticket —, montant, date de validité)
 * s'imprime désormais automatiquement sur l'imprimante ÉTIQUETTES de la
 * boutique, quand elle est configurée.
 *
 * Intégration contre une VRAIE base Postgres (file cloudprnt_jobs).
 */
const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('Carte cadeau — impression automatique d\'étiquette', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test GC Label ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;

    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'T1', 'Boutique Test') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;

    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1, $2, 'R1', 'Caisse Test') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;

    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `gc-label-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;

    await CashSessionService.open({
      organizationId, storeId, registerId, userId, openingFloat: 100,
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  async function addPrinter(role: 'label' | 'receipt'): Promise<string> {
    const r = await query<{ id: string }>(
      `INSERT INTO cloudprnt_printers (organization_id, store_id, mac, label, role)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [organizationId, storeId, randomUUID().replace(/-/g, '').slice(0, 12), `Imprimante ${role}`, role],
    );
    return r.rows[0]!.id;
  }

  async function sellGiftCard(amount: number): Promise<{ saleId: string; giftCardId: string; code: string }> {
    const draft = await SaleService.createDraft({ organizationId, storeId, registerId, userId });
    await SaleService.setLines(draft.id, organizationId, [{
      label: 'Carte cadeau', unit_price_ttc: amount, quantity: 1, tax_rate: 0, tax_rate_code: 'CADEAU',
      metadata: { gift_card: true },
    }]);
    const out = await validateSaleAndNotify({
      saleId: draft.id, organizationId, userId,
      payments: [{ method: 'cash', amount }],
    });
    const gc = out.gift_cards_issued[0]!;
    return { saleId: draft.id, giftCardId: gc.id, code: gc.code };
  }

  it('aucune imprimante étiquette configurée : aucun job étiquette, la vente aboutit quand même', async () => {
    const { giftCardId } = await sellGiftCard(30);
    const jobs = await query(
      `SELECT j.id FROM cloudprnt_jobs j
         JOIN cloudprnt_printers p ON p.id = j.printer_id
        WHERE j.organization_id = $1 AND p.role = 'label' AND j.title ILIKE '%carte cadeau%'`,
      [organizationId],
    );
    expect(jobs.rowCount).toBe(0);
    const gc = await query<{ status: string }>(`SELECT status FROM gift_cards WHERE id = $1`, [giftCardId]);
    expect(gc.rows[0]!.status).toBe('active');
  });

  it('imprimante étiquette configurée : un job étiquette est mis en file, distinct du ticket', async () => {
    const labelPrinterId = await addPrinter('label');
    const receiptPrinterId = await addPrinter('receipt');

    const { giftCardId, code } = await sellGiftCard(45);

    const labelJobs = await query<{ id: string; title: string; content_type: string }>(
      `SELECT id, title, content_type FROM cloudprnt_jobs WHERE printer_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [labelPrinterId],
    );
    expect(labelJobs.rowCount).toBe(1);
    expect(labelJobs.rows[0]!.title).toContain(code);
    expect(labelJobs.rows[0]!.content_type).toBe('application/vnd.star.starprnt');

    // Le ticket (imprimante receipt) a AUSSI reçu un job — les deux coexistent.
    const receiptJobs = await query(
      `SELECT id FROM cloudprnt_jobs WHERE printer_id = $1`,
      [receiptPrinterId],
    );
    expect(receiptJobs.rowCount).toBeGreaterThanOrEqual(1);

    const gc = await query<{ code: string }>(`SELECT code FROM gift_cards WHERE id = $1`, [giftCardId]);
    expect(gc.rows[0]!.code).toBe(code);
  });

  it('le job étiquette encode le MÊME code que la carte (retrouvé dans le titre du job)', async () => {
    await addPrinter('label');
    const { code } = await sellGiftCard(60);
    const job = await query<{ title: string }>(
      `SELECT j.title FROM cloudprnt_jobs j
         JOIN cloudprnt_printers p ON p.id = j.printer_id
        WHERE j.organization_id = $1 AND p.role = 'label'
        ORDER BY j.created_at DESC LIMIT 1`,
      [organizationId],
    );
    expect(job.rows[0]!.title).toBe(`Étiquette carte cadeau ${code}`);
  });
});
