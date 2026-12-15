import { headers } from 'next/headers';
import { readSessionFromCookie } from '@/lib/auth/session';
import { userCan } from '@/lib/auth/permissions';
import { loadWidgetToken } from '@/lib/settings/widget-token-server';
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

  return (
    <WidgetCaSettingsForm
      canWrite={canWrite}
      initialEnabled={settings.enabled}
      initialTokenHint={settings.token_hint}
    />
  );
}
