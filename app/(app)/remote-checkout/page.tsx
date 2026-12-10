import { headers } from 'next/headers';
import { readSessionFromCookie } from '@/lib/auth/session';
import { userCan } from '@/lib/auth/permissions';
import { accessibleStores } from '@/lib/auth/stores-server';
import RemoteCheckoutForm from './RemoteCheckoutForm';

export const dynamic = 'force-dynamic';

/**
 * Encaissement à distance (back-office) : acompte/solde de prestation
 * (ex. fleurissement mariage) réglé par virement, sans se connecter à la
 * caisse de la boutique concernée — voir lib/services/remote-checkout.ts.
 * Réservée au back-office (sous-domaine bo.) et à la permission invoices.create.
 */
export default async function RemoteCheckoutPage() {
  const user = (await readSessionFromCookie())!;
  const backOffice = headers().get('x-webpos-bo') === '1';
  if (!backOffice) {
    return <div className="p-8 text-sm text-ink-soft">Cette page est disponible depuis le back-office.</div>;
  }
  if (!(await userCan(user, 'invoices.create'))) {
    return <div className="p-8">Accès refusé.</div>;
  }
  const stores = await accessibleStores(user);
  return <RemoteCheckoutForm stores={stores} />;
}
