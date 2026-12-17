'use client';

import { useState } from 'react';
import { reminderParagraphs } from '@/lib/services/invoice-reminder';

/**
 * Relance d'une facture impayée (page Facturation) : aperçu du message,
 * destinataire (saisi s'il manque sur la fiche client) et confirmation.
 */
export default function InvoiceReminderModal({
  invoiceNumber, sentAt, issueDate, customerName, customerEmail, reminderCount, lastReminderAt,
  busy, error, onClose, onSend,
}: {
  invoiceNumber: string | null;
  sentAt: string | null;
  issueDate: string | null;
  customerName: string | null;
  customerEmail: string | null;
  reminderCount: number;
  lastReminderAt: string | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSend: (email?: string) => Promise<void>;
}) {
  const [email, setEmail] = useState('');
  const paragraphs = reminderParagraphs({ number: invoiceNumber, sentAt, issueDate });
  const needEmail = !customerEmail;
  const canSend = !busy && (!needEmail || email.includes('@'));

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/30 backdrop-blur-sm p-4" onClick={() => !busy && onClose()}>
      <div className="card w-full max-w-2xl p-5 space-y-4 max-h-[calc(100%-2rem)] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Relancer la facture {invoiceNumber ?? ''}</h2>
          <button onClick={onClose} disabled={busy} className="text-ink-soft hover:text-ink">✕</button>
        </div>

        {reminderCount > 0 && lastReminderAt && (
          <p className="text-sm text-ink-soft">
            Déjà relancée {reminderCount} fois, dernière relance le{' '}
            {new Date(lastReminderAt).toLocaleDateString('fr-FR')}.
          </p>
        )}

        {needEmail ? (
          <label className="block text-sm">
            <span className="font-medium text-ink-soft">
              Aucune adresse email pour {customerName ?? 'ce client'}. Email du destinataire
            </span>
            <input
              type="email"
              autoFocus
              className="input mt-1"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="client@exemple.fr"
            />
            <span className="mt-1 block text-xs text-ink-soft">
              L&apos;email sera enregistré sur la fiche client.
            </span>
          </label>
        ) : (
          <p className="text-sm">
            Destinataire : <strong>{customerEmail}</strong>
          </p>
        )}

        <div className="rounded-xl border border-border bg-bg p-4 text-sm space-y-3">
          {paragraphs.map((p, i) => (
            <p key={i} className="whitespace-pre-line">{p}</p>
          ))}
          <p className="text-xs text-ink-soft">
            Facture jointe en PDF. Signature modifiable dans Réglages → Facturation.
          </p>
        </div>

        {error && <p className="text-sm text-danger">{error}</p>}

        <div className="flex justify-end gap-2">
          <button className="btn-secondary h-10 px-4" disabled={busy} onClick={onClose}>Annuler</button>
          <button
            className="btn-primary h-10 px-4"
            disabled={!canSend}
            onClick={() => void onSend(needEmail ? email.trim() : undefined)}
          >
            {busy ? 'Envoi…' : 'Envoyer la relance'}
          </button>
        </div>
      </div>
    </div>
  );
}
