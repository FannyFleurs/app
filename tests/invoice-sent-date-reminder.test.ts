// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildReminderEmail, frDate, reminderParagraphs } from '@/lib/services/invoice-reminder';

/**
 * Page Facturation : date d'envoi des factures et bouton « Relancer ».
 */
describe('Email de relance', () => {
  it('reprend le texte demandé avec la date du premier envoi', () => {
    const p = reminderParagraphs({
      number: 'F-2026-000042', sentAt: '2026-11-03T09:15:00Z', issueDate: '2026-11-02', shopName: 'Plante Verte',
    });
    expect(p[0]).toBe('Bonjour,');
    expect(p[1]).toBe(
      'Sauf erreur de notre part, la facture F-2026-000042 que nous vous avons précédemment adressée le 03/11/2026 reste à ce jour impayée.',
    );
    expect(p[2]).toContain('Vous trouverez à nouveau cette facture en pièce jointe.');
    expect(p[3]).toBe('Si votre règlement a été effectué entre-temps, nous vous invitons à ne pas tenir compte de cette relance.');
    expect(p[4]).toBe('Nous restons à votre disposition pour toute information complémentaire.');
    expect(p[5]).toBe('Cordialement,\nPlante Verte');
  });

  it('à défaut de date d\'envoi, utilise la date d\'émission', () => {
    const p = reminderParagraphs({ number: 'F-1', sentAt: null, issueDate: '2026-10-15' });
    expect(p[1]).toContain('adressée le 15/10/2026 reste');
    expect(p[5]).toBe('Cordialement,');
  });

  it('objet et HTML échappé', () => {
    const { subject, html } = buildReminderEmail({ number: 'F-1', sentAt: null, issueDate: '2026-10-15', shopName: 'A <b>' });
    expect(subject).toBe('Relance : facture F-1 impayée');
    expect(html).toContain('<p>Bonjour,</p>');
    expect(html).toContain('Cordialement,<br>A &lt;b&gt;');
  });

  it('date en heure de Paris', () => {
    expect(frDate('2026-11-30T23:30:00Z')).toBe('01/12/2026');
    expect(frDate('2026-11-30')).toBe('30/11/2026');
    expect(frDate(null)).toBe('');
  });
});

describe('Date d\'envoi enregistrée', () => {
  it('envoi manuel et envoi automatique posent sent_at au premier envoi réussi', () => {
    const route = readFileSync('app/api/invoices/[id]/email/route.ts', 'utf8');
    const auto = readFileSync('lib/email/auto-send.ts', 'utf8');
    for (const src of [route, auto]) {
      expect(src).toMatch(/SET sent_at = COALESCE\(sent_at, now\(\)\)/);
    }
  });

  it('la relance ne compte que si l\'email est réellement parti', () => {
    const src = readFileSync('app/api/invoices/[id]/reminder/route.ts', 'utf8');
    const failIdx = src.indexOf('if (!res.ok)');
    const countIdx = src.indexOf('reminder_count = reminder_count + 1');
    expect(failIdx).toBeGreaterThan(0);
    expect(countIdx).toBeGreaterThan(failIdx);
  });

  it('la migration ajoute les colonnes et reprend l\'historique du journal d\'audit', () => {
    const sql = readFileSync('migrations/0105_invoice_sent_and_reminders.sql', 'utf8');
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS reminder_count INT NOT NULL DEFAULT 0/);
    expect(sql).toMatch(/action = 'invoice\.email_requested'/);
  });
});
