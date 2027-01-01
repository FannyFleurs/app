'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmThemed, alertThemed } from '@/lib/ui/dialog';

/**
 * Droit à l'effacement RGPD. Irréversible : une fois confirmé, le prénom,
 * nom, société, email, téléphone, SIRET/TVA, adresses et notes internes du
 * client sont effacés ; l'historique de vente reste (obligation fiscale de
 * conservation), mais n'affiche plus que « Client anonymisé ».
 */
export default function AnonymizeButton({ customerId, displayName }: { customerId: string; displayName: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function handleClick() {
    const ok = await confirmThemed({
      title: 'Anonymiser ce client ?',
      message: `« ${displayName} » — prénom, nom, société, email, téléphone, SIRET/TVA, adresses et notes internes seront définitivement effacés. L'historique de vente reste conservé (obligation légale), mais n'affichera plus que « Client anonymisé ». Cette action est irréversible.`,
      confirmLabel: 'Anonymiser définitivement',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const r = await fetch(`/api/customers/${customerId}/anonymize`, { method: 'POST' });
    if (r.ok) {
      router.push('/customers');
      router.refresh();
      return;
    }
    setBusy(false);
    const j = await r.json().catch(() => ({}));
    await alertThemed({
      title: 'Échec',
      message: j.error === 'ALREADY_ANONYMIZED'
        ? 'Ce client a déjà été anonymisé.'
        : "Échec de l'anonymisation.",
    });
  }

  return (
    <button className="btn-ghost text-danger" disabled={busy} onClick={() => void handleClick()}>
      {busy ? 'Anonymisation…' : 'Anonymiser (RGPD)'}
    </button>
  );
}
