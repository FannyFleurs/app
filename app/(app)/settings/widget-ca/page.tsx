import { headers } from 'next/headers';
import { readSessionFromCookie } from '@/lib/auth/session';
import { userCan } from '@/lib/auth/permissions';
import { query } from '@/lib/db/client';
import { loadWidgetToken } from '@/lib/settings/widget-token-server';
import {
  PUBLIC_CA_WIDGET_KEY, mergePublicCaWidgetDefaults,
} from '@/lib/settings/public-ca-widget';
import WidgetCaSettingsForm from './WidgetCaSettingsForm';

export const dynamic = 'force-dynamic';

/**
 * Jeton d'accès au résumé CA du jour (voir app/api/widget/ca-summary),
 * destiné à un widget d'écran d'accueil hors session — back-office uniquement.
 */
export default async function WidgetCaSettingsPage() {
  const user = (await readSessionFromCookie())!;
  const backOffice = headers().get('x-webpos-bo') === '1';
  if (!backOffice) {
    return <div className="p-8 text-sm text-ink-soft">Ce réglage est disponible depuis le back-office.</div>;
  }
  if (!(await userCan(user, 'settings.read'))) {
    return <div className="p-8">Accès refusé.</div>;
  }
  const canWrite = await userCan(user, 'settings.write');
  const settings = await loadWidgetToken(user.organizationId);
  const pub = await query<{ value: Partial<{ enabled: boolean }> }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [user.organizationId, PUBLIC_CA_WIDGET_KEY],
  );
  const publicEnabled = mergePublicCaWidgetDefaults(pub.rows[0]?.value ?? null).enabled;

  return (
    <WidgetCaSettingsForm
      canWrite={canWrite}
      initialEnabled={settings.enabled}
      initialTokenHint={settings.token_hint}
      organizationId={user.organizationId}
      initialPublicEnabled={publicEnabled}
    />
  );
}
