import 'server-only';
import { query } from '@/lib/db/client';
import { loadScopedSettingValue } from './scoped-server';
import {
  INVOICE_SETTINGS_KEY,
  INVOICE_SIGNATURE_KEY,
  mergeInvoiceDefaults,
  type InvoiceSettings,
} from './invoice';

/** Signature des relances — toujours au niveau organisation, jamais par
 *  boutique (voir INVOICE_SIGNATURE_KEY). */
export async function loadInvoiceSignature(organizationId: string): Promise<string> {
  const { rows } = await query<{ value: { signature?: string } }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [organizationId, INVOICE_SIGNATURE_KEY],
  );
  return rows[0]?.value?.signature ?? '';
}

/**
 * Charge le paramétrage facturation effectif d'une boutique (RIB + conditions
 * de règlement par défaut), avec repli sur la configuration organisation puis
 * les valeurs par défaut. La signature des relances est TOUJOURS celle de
 * l'organisation, quelle que soit la boutique demandée.
 */
export async function loadInvoiceSettings(
  organizationId: string,
  storeId?: string | null,
): Promise<InvoiceSettings> {
  const [value, signature] = await Promise.all([
    loadScopedSettingValue<InvoiceSettings>(organizationId, INVOICE_SETTINGS_KEY, storeId),
    loadInvoiceSignature(organizationId),
  ]);
  return mergeInvoiceDefaults({ ...value, signature });
}
