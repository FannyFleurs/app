import { readSessionFromCookie } from '@/lib/auth/session';
import { userCan } from '@/lib/auth/permissions';
import { query } from '@/lib/db/client';
import { resolveDeviceStoreId } from '@/lib/pos/current-store';
import LabelsManager from './LabelsManager';

export const dynamic = 'force-dynamic';

export default async function LabelsPage() {
  const user = (await readSessionFromCookie())!;
  if (!(await userCan(user, 'products.read'))) {
    return <div className="p-8">Accès refusé.</div>;
  }
  // Boutique pour les lots d'opération commerciale en attente (migration
  // 0112) : celle du poste si la caisse y est appairée, sinon la 1re — ce
  // poste reste alors en libre choix via le sélecteur.
  const stores = await query<{ id: string; name: string }>(
    `SELECT id, name FROM stores WHERE organization_id = $1 AND is_active ORDER BY name`,
    [user.organizationId],
  );
  const lockStoreId = await resolveDeviceStoreId(user.organizationId);
  return (
    <LabelsManager
      stores={stores.rows}
      defaultStoreId={lockStoreId ?? stores.rows[0]?.id ?? ''}
      lockStoreId={lockStoreId}
    />
  );
}
