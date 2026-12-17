// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Route POST /api/invoices/[id]/reminder (bouton « Relancer » de la page
 * Facturation), contre une vraie base Postgres. L'envoi d'email est simulé.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/guards', () => ({
  requirePermission: async () => ({ user: currentUser }),
}));
const sent: Array<{ to: string; subject: string; html: string; attachments?: unknown[] }> = [];
let sendResult: { ok: true } | { ok: false; error: string } = { ok: true };
vi.mock('@/lib/email/send', () => ({
  sendOrgEmail: async (a: { to: string; subject: string; html: string; attachments?: unknown[] }) => {
    if (sendResult.ok) sent.push(a);
    return sendResult;
  },
}));
const { POST: reminderRoute } = await import('@/app/api/invoices/[id]/reminder/route');

describe.skipIf(!hasDb)('Relance de facture impayée', () => {
  let organizationId: string;
  let storeId: string;
  let customerId: string;
  const orgName = `Test Reminder ${randomUUID()}`;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [orgName],
    );
    organizationId = org.rows[0]!.id;
    const store = await query<{ id: string }>(
      `INSERT INTO stores (organization_id, code, name) VALUES ($1, 'A', 'Boutique A') RETURNING id`,
      [organizationId],
    );
    storeId = store.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `rem-${randomUUID()}@example.test`],
    );
    currentUser = { id: user.rows[0]!.id, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
    const customer = await query<{ id: string }>(
      `INSERT INTO customers (organization_id, first_name, last_name, email)
       VALUES ($1,'Jean','Dupont','jean@example.test') RETURNING id`,
      [organizationId],
    );
    customerId = customer.rows[0]!.id;
  });

  afterAll(async () => { await pool.end(); });

  async function makeInvoice(status: string, sentAt: string | null): Promise<string> {
    const inv = await query<{ id: string }>(
      `INSERT INTO invoices
         (organization_id, store_id, customer_id, invoice_type, number, sequence_value, status,
          issue_date, due_date, total_ht, total_tva, total_ttc, tva_breakdown, payment_terms, sent_at)
       VALUES ($1,$2,$3,'standard',$4,1,$5,'2026-11-02','2026-12-02',100,20,120,'[]'::jsonb,'À réception',$6)
       RETURNING id`,
      [organizationId, storeId, customerId, `F-REM-${randomUUID().slice(0, 8)}`, status, sentAt],
    );
    return inv.rows[0]!.id;
  }

  const call = (id: string) => reminderRoute(
    new Request('https://x.test', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }),
    { params: { id } },
  );

  it('envoie la relance avec la date d\'envoi et la facture jointe, puis la compte', async () => {
    sendResult = { ok: true };
    const id = await makeInvoice('sent', '2026-11-03T09:00:00Z');
    const res = await call(id);
    expect(res.status).toBe(200);
    const mail = sent.at(-1)!;
    expect(mail.to).toBe('jean@example.test');
    expect(mail.subject).toMatch(/^Relance : facture F-REM-/);
    expect(mail.html).toContain('adressée le 03/11/2026 reste à ce jour impayée');
    expect(mail.attachments).toHaveLength(1);
    const row = await query<{ reminder_count: number; last_reminder_at: string | null }>(
      `SELECT reminder_count, last_reminder_at FROM invoices WHERE id = $1`, [id],
    );
    expect(row.rows[0]!.reminder_count).toBe(1);
    expect(row.rows[0]!.last_reminder_at).toBeTruthy();
  });

  it('refuse une facture déjà payée', async () => {
    const id = await makeInvoice('paid', null);
    const res = await call(id);
    expect(res.status).toBe(409);
  });

  it('sans signature configurée, la relance est signée du nom (boutique ou, à défaut, organisation) émetteur', async () => {
    sendResult = { ok: true };
    const id = await makeInvoice('sent', '2026-11-03T09:00:00Z');
    await call(id);
    const mail = sent.at(-1)!;
    expect(mail.html).toContain(`Cordialement,<br>${orgName}`);
  });

  it('une signature configurée (Réglages -> Factures) remplace le nom de la boutique', async () => {
    sendResult = { ok: true };
    await query(
      `INSERT INTO settings (organization_id, key, value)
       VALUES ($1, 'invoice_signature', $2)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [organizationId, JSON.stringify({ signature: 'Fanny Dupont' })],
    );
    const id = await makeInvoice('sent', '2026-11-03T09:00:00Z');
    await call(id);
    const mail = sent.at(-1)!;
    expect(mail.html).toContain('Cordialement,<br>Fanny Dupont');
    expect(mail.html).not.toContain(`Cordialement,<br>${orgName}`);
  });

  it('une signature sur plusieurs lignes est rendue avec des retours à la ligne (<br>)', async () => {
    sendResult = { ok: true };
    await query(
      `INSERT INTO settings (organization_id, key, value)
       VALUES ($1, 'invoice_signature', $2)
       ON CONFLICT (organization_id, key) DO UPDATE SET value = EXCLUDED.value`,
      [organizationId, JSON.stringify({ signature: 'Fanny Dupont\nFleuriste' })],
    );
    const id = await makeInvoice('sent', '2026-11-03T09:00:00Z');
    await call(id);
    const mail = sent.at(-1)!;
    expect(mail.html).toContain('Cordialement,<br>Fanny Dupont<br>Fleuriste');
  });

  it('email non configuré : erreur explicite et relance non comptée', async () => {
    sendResult = { ok: false, error: 'NOT_CONFIGURED' };
    const id = await makeInvoice('sent', null);
    const res = await call(id);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('EMAIL_NOT_CONFIGURED');
    const row = await query<{ reminder_count: number }>(`SELECT reminder_count FROM invoices WHERE id = $1`, [id]);
    expect(row.rows[0]!.reminder_count).toBe(0);
    sendResult = { ok: true };
  });
});
