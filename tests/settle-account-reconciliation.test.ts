// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';
import { InvoiceService } from '@/lib/services/invoice-service';
import { computeClosurePreview } from '@/lib/services/closure-preview';

/**
 * Bug remonté en production : un règlement de solde client négatif fait
 * depuis la FICHE CLIENT (Clients → « Solder le compte », SettleAccountModal
 * dans CustomersList.tsx) en carte/chèque/virement restait invisible de la
 * réconciliation de clôture — l'argent était réellement encaissé mais
 * jamais compté dans le « Système » attendu, créant un écart « en trop » au
 * soir (ex. 74 € en CB de plus qu'attendu).
 *
 * Root cause (double) :
 *  1. InvoiceService.settleAccount (appelée par cette route, DISTINCTE de
 *     settleAccountWithPayments utilisée par la caisse) n'écrivait JAMAIS
 *     dans account_settlement_payments, contrairement aux deux autres
 *     chemins de règlement (settleInvoice, settleAccountWithPayments) — seule
 *     l'entrée cash_movements (espèces) existait, sans équivalent pour les
 *     autres modes.
 *  2. Le store_id envoyé par le client (CustomersList.tsx) vient de
 *     localStorage['webpos_current_store_id'], une clé qui n'est ÉCRITE nulle
 *     part dans le code (seulement lue) — toujours null en pratique. Sans
 *     boutique, même une ligne correctement écrite reste invisible : la
 *     réconciliation filtre `WHERE store_id = $1`.
 *
 * Intégration contre une VRAIE base Postgres.
 */
describe('/api/customers/[id]/settle-account — repli serveur sur resolveDeviceStoreId', () => {
  const route = readFileSync('app/api/customers/[id]/settle-account/route.ts', 'utf8');

  it('résout la boutique via resolveDeviceStoreId quand le client n\'en envoie pas', () => {
    expect(route).toMatch(/import \{ resolveDeviceStoreId \} from '@\/lib\/pos\/current-store';/);
    expect(route).toMatch(/const storeId = parsed\.data\.store_id \?\? \(await resolveDeviceStoreId\(g\.user\.organizationId\)\) \?\? undefined;/);
  });
});

const hasDb = !!process.env.DATABASE_URL;

describe.skipIf(!hasDb)('InvoiceService.settleAccount — visible de la réconciliation de clôture', () => {
  let organizationId: string;
  let storeId: string;
  let registerId: string;
  let userId: string;
  let customerId: string;
  const DAY = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Settle Account ${randomUUID()}`],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const register = await query<{ id: string }>(
      `INSERT INTO registers (organization_id, store_id, code, name) VALUES ($1,$2,'R1','Caisse') RETURNING id`,
      [organizationId, storeId],
    );
    registerId = register.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `sa-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Solde','Négatif', -74) RETURNING id`,
      [organizationId],
    );
    customerId = customer.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  it('un règlement CARTE crédite le solde ET apparaît dans la réconciliation de clôture (count + total)', async () => {
    const out = await InvoiceService.settleAccount({
      organizationId, userId, customerId, amount: 74, method: 'card', storeId,
    });
    expect(out.new_balance).toBe(0);

    const asp = await query<{ method: string; amount: string; store_id: string | null }>(
      `SELECT method, amount::text, store_id FROM account_settlement_payments WHERE customer_id = $1`,
      [customerId],
    );
    expect(asp.rows).toMatchObject([{ method: 'card', amount: '74.00', store_id: storeId }]);

    const preview = await computeClosurePreview(storeId, DAY);
    const card = preview.payments.find((p) => p.method === 'card');
    expect(card).toMatchObject({ total: 74, count: 1 });

    // Journal customer_account_movements (migration 0109) : trace consultable
    // après coup, indépendamment de la réconciliation de clôture du jour.
    const mv = await query<{ movement_type: string; amount_delta: string; balance_after: string }>(
      `SELECT movement_type, amount_delta::text, balance_after::text FROM customer_account_movements
        WHERE customer_id = $1`,
      [customerId],
    );
    expect(mv.rows).toMatchObject([{ movement_type: 'settlement', amount_delta: '74.00', balance_after: '0.00' }]);
  });

  it('sans storeId résolu (poste jamais appairé), le règlement reste invisible — d\'où le repli serveur ci-dessus', async () => {
    const customer2 = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Autre','Client', -20) RETURNING id`,
      [organizationId],
    );
    const customerId2 = customer2.rows[0]!.id;

    await InvoiceService.settleAccount({
      organizationId, userId, customerId: customerId2, amount: 20, method: 'card', storeId: null,
    });

    const asp = await query<{ store_id: string | null }>(
      `SELECT store_id FROM account_settlement_payments WHERE customer_id = $1`,
      [customerId2],
    );
    expect(asp.rows[0]!.store_id).toBeNull();

    // La réconciliation de LA boutique ne voit donc rien de ce règlement —
    // c'est précisément le bug : d'où l'intérêt de toujours résoudre une
    // boutique côté serveur (resolveDeviceStoreId) plutôt que de dépendre du
    // store_id envoyé par le client.
    const preview = await computeClosurePreview(storeId, DAY);
    const card = preview.payments.find((p) => p.method === 'card');
    expect(card?.total).toBe(74); // seul le règlement du test précédent, pas celui-ci
  });

  it('un règlement par CHÈQUE ou VIREMENT est aussi tracé (pas seulement carte/espèces)', async () => {
    const customer3 = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Chèque','Client', -15) RETURNING id`,
      [organizationId],
    );
    const customerId3 = customer3.rows[0]!.id;

    await InvoiceService.settleAccount({
      organizationId, userId, customerId: customerId3, amount: 15, method: 'check', storeId,
    });

    const preview = await computeClosurePreview(storeId, DAY);
    const check = preview.payments.find((p) => p.method === 'check');
    expect(check).toMatchObject({ total: 15, count: 1 });
  });

  it('un règlement en ESPÈCES continue de passer par cash_movements (comportement inchangé)', async () => {
    const customer4 = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Espèces','Client', -8) RETURNING id`,
      [organizationId],
    );
    const customerId4 = customer4.rows[0]!.id;
    const session = await query<{ id: string }>(
      `INSERT INTO cash_sessions (organization_id, store_id, register_id, status, opened_at, opened_by, opening_float)
       VALUES ($1,$2,$3,'open', now(), $4, 200) RETURNING id`,
      [organizationId, storeId, registerId, userId],
    );

    await InvoiceService.settleAccount({
      organizationId, userId, customerId: customerId4, amount: 8, method: 'cash', storeId,
    });

    const movement = await query<{ amount: string }>(
      `SELECT amount::text FROM cash_movements WHERE cash_session_id = $1`,
      [session.rows[0]!.id],
    );
    expect(movement.rows).toMatchObject([{ amount: '8.0000' }]);
  });

  /**
   * settleAccountWithPayments (écran de paiement de la caisse) débite bien
   * la carte cadeau (voir invoice-service.ts) : vérifie que CHAQUE paiement
   * (carte ET carte cadeau) est aussi tracé dans customer_account_movements,
   * avec sa propre référence — pas seulement le total.
   */
  it('settleAccountWithPayments trace un mouvement PAR mode (pas seulement le total)', async () => {
    const customer7 = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Carte','Mixte', -105.50) RETURNING id`,
      [organizationId],
    );
    const customerId7 = customer7.rows[0]!.id;
    const code = `GC-${randomUUID().slice(0, 8).toUpperCase()}`;
    await query(
      `INSERT INTO gift_cards (organization_id, code, balance, initial_amount, status, beneficiary_id, issued_at)
       VALUES ($1, $2, 28.10, 28.10, 'active', $3, now())`,
      [organizationId, code, customerId7],
    );

    const out = await InvoiceService.settleAccountWithPayments({
      organizationId, userId, customerId: customerId7, storeId,
      payments: [
        { method: 'card', amount: 77.40 },
        { method: 'gift_card', amount: 28.10, reference: code },
      ],
    });
    expect(out.new_balance).toBe(0);

    const mv = await query<{ method: string; amount_delta: string; reference: string | null }>(
      `SELECT method, amount_delta::text, reference FROM customer_account_movements
        WHERE customer_id = $1 ORDER BY method`,
      [customerId7],
    );
    expect(mv.rows).toMatchObject([
      { method: 'card', amount_delta: '77.40', reference: null },
      { method: 'gift_card', amount_delta: '28.10', reference: code },
    ]);
  });

  /**
   * Incident réel signalé en production : un règlement « carte cadeau »
   * depuis cette modale (un seul montant + un seul mode, sans référence)
   * créditait bien le solde du compte (la facture apparaissait payée), mais
   * ne débitait JAMAIS la carte cadeau elle-même — son solde restait entier
   * et réutilisable. settleAccount n'a ni référence ni logique de débit pour
   * gift_card/credit_note (contrairement à settleAccountWithPayments, utilisée
   * par la caisse) : refusé explicitement plutôt que silencieusement ignoré.
   */
  it('refuse method=gift_card (pas de référence -> jamais débité silencieusement)', async () => {
    const customer5 = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Carte','Cadeau', -28.10) RETURNING id`,
      [organizationId],
    );
    await expect(InvoiceService.settleAccount({
      organizationId, userId, customerId: customer5.rows[0]!.id, amount: 28.10, method: 'gift_card', storeId,
    })).rejects.toThrow('METHOD_REQUIRES_REFERENCE');

    // Le solde du compte n'a pas bougé : le refus annule tout (pas de crédit
    // partiel trompeur).
    const after = await query<{ account_balance: string }>(
      `SELECT account_balance::text FROM customers WHERE id = $1`,
      [customer5.rows[0]!.id],
    );
    expect(Number(after.rows[0]!.account_balance)).toBeCloseTo(-28.10, 2);
  });

  it('refuse aussi method=credit_note (même raison)', async () => {
    const customer6 = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, account_balance)
       VALUES ($1,'Avoir','Client', -15) RETURNING id`,
      [organizationId],
    );
    await expect(InvoiceService.settleAccount({
      organizationId, userId, customerId: customer6.rows[0]!.id, amount: 15, method: 'credit_note', storeId,
    })).rejects.toThrow('METHOD_REQUIRES_REFERENCE');
  });
});

describe('CustomersList.tsx — SettleAccountModal exclut gift_card/credit_note', () => {
  const src = readFileSync('app/(app)/customers/CustomersList.tsx', 'utf8');

  it('SETTLE_EXCLUDED inclut gift_card et credit_note', () => {
    expect(src).toMatch(/const SETTLE_EXCLUDED = new Set\(\['deferred', 'payment_link', 'gift_card', 'credit_note'\]\);/);
  });
});
