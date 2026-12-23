'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmThemed, promptThemed, alertThemed } from '@/lib/ui/dialog';
import SendInvoiceEmailModal from '@/components/SendInvoiceEmailModal';

interface Props {
  invoiceId: string;
  invoiceNumber: string | null;
  customerEmail: string | null;
  customerName: string | null;
  /** Facture de période (facturation mensuelle), ni annulée ni réglée : seul
   *  cas où « Annuler la facture » a un sens (voir InvoiceService.cancelPeriodInvoice). */
  cancellable?: boolean;
}

export default function InvoiceActions({
  invoiceId, invoiceNumber, customerEmail, customerName, cancellable = false,
}: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  async function sendEmail(email?: string) {
    setBusy(true); setError(null);
    const r = await fetch(`/api/invoices/${invoiceId}/email`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(email ? { email } : {}),
    });
    setBusy(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setError(j.message ?? j.error ?? 'Erreur');
      return;
    }
    const j = await r.json();
    setSent(j.email);
    setShowEmailModal(false);
    setTimeout(() => setSent(null), 4000);
  }

  function onSendClick() {
    if (customerEmail) {
      // Envoi auto
      void sendEmail();
    } else {
      setShowEmailModal(true);
    }
  }

  // Annulation — demande un motif (traçabilité) PUIS confirme explicitement
  // (action irréversible, pas de bouton rapide pour éviter un nouveau clic
  // par erreur comme celui qui a généré la facture).
  async function cancelInvoice() {
    const reason = await promptThemed({
      title: 'Annuler la facture',
      message: 'Motif de l\'annulation (obligatoire, conservé dans l\'historique) :',
      placeholder: 'ex. Générée par erreur',
    });
    if (!reason || !reason.trim()) return;
    if (!(await confirmThemed({
      title: 'Confirmer l\'annulation',
      message: `Annuler la facture ${invoiceNumber ?? ''} ? Les tickets qu'elle regroupait redeviendront facturables normalement. Cette action est définitive.`,
      confirmLabel: 'Annuler la facture',
      danger: true,
    }))) return;

    setCancelling(true); setError(null);
    const r = await fetch(`/api/invoices/${invoiceId}/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    setCancelling(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      await alertThemed({ message: j.message ?? j.error ?? 'Échec de l\'annulation.' });
      return;
    }
    router.refresh();
  }

  return (
    <>
      <a
        href={`/api/invoices/${invoiceId}/pdf`}
        target="_blank"
        rel="noreferrer"
        className="btn-soft"
      >
        🖨 Imprimer
      </a>
      <button
        onClick={onSendClick}
        disabled={busy}
        className="btn-primary"
      >
        {busy ? 'Envoi…' : '✉ Envoyer par email'}
      </button>
      {cancellable && (
        <button
          onClick={() => void cancelInvoice()}
          disabled={cancelling}
          className="btn-ghost text-danger"
          title="Annule cette facture de période (ex. générée par erreur) : les tickets redeviennent facturables."
        >
          {cancelling ? 'Annulation…' : '✕ Annuler la facture'}
        </button>
      )}
      {sent && (
        <div className="ml-3 inline-flex items-center text-sm text-success">
          ✓ Envoyée à {sent}
        </div>
      )}
      {error && (
        <div className="ml-3 inline-flex items-center text-sm text-danger">{error}</div>
      )}

      {showEmailModal && (
        <SendInvoiceEmailModal
          invoiceNumber={invoiceNumber}
          customerName={customerName}
          onClose={() => setShowEmailModal(false)}
          onSend={sendEmail}
          busy={busy}
        />
      )}
    </>
  );
}
