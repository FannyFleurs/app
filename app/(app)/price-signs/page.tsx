import { readSessionFromCookie } from '@/lib/auth/session';
import { userCan } from '@/lib/auth/permissions';
import { accessibleStores } from '@/lib/auth/stores-server';
import PriceSignsClient from './PriceSignsClient';

export const dynamic = 'force-dynamic';

export default async function PriceSignsPage() {
  const user = (await readSessionFromCookie())!;
  if (!(await userCan(user, 'products.read'))) {
    return <div className="p-8">Accès refusé.</div>;
  }
  const stores = await accessibleStores(user);
  return <PriceSignsClient stores={stores} />;
}
