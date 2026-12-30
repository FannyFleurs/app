import { readSessionFromCookie } from '@/lib/auth/session';
import { userCan } from '@/lib/auth/permissions';
import { accessibleStores } from '@/lib/auth/stores-server';
import PromotionsClient from './PromotionsClient';

export const dynamic = 'force-dynamic';

export default async function PromotionsPage() {
  const user = (await readSessionFromCookie())!;
  if (!(await userCan(user, 'products.write'))) {
    return <div className="p-8">Accès refusé.</div>;
  }
  const stores = await accessibleStores(user);
  return <PromotionsClient stores={stores} />;
}
