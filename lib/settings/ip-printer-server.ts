import 'server-only';
import { query } from '@/lib/db/client';
import { IP_PRINTER_KEY, ipPrinterKey, mergeIpPrinterDefaults, type IpPrinterSettings } from './ip-printer';

/**
 * Charge les réglages imprimante IP effectifs pour une boutique.
 *
 * Priorité : configuration propre à la boutique (`ip_printer:<storeId>`), sinon
 * repli sur la configuration organisation (`ip_printer`), sinon valeurs par
 * défaut (désactivée). Ce repli permet à un commerce mono-boutique de
 * configurer une seule fois au niveau organisation.
 *
 * `allowOrgFallback` : à mettre à `false` dès que l'organisation a PLUSIEURS
 * boutiques (voir appelants — `stores.length <= 1`). Une adresse IP
 * d'imprimante est un appareil physique propre à UN lieu : le repli
 * organisation, pensé pour un commerce mono-boutique, a fait imprimer les
 * tickets d'une boutique sur l'imprimante d'une autre dès qu'une boutique
 * n'avait pas encore sa propre configuration — exactement l'incident que
 * `choisirImprimante` (lib/services/cloudprnt/printer-choice.ts) a déjà
 * corrigé pour CloudPRNT. Sans repli, une boutique sans configuration propre
 * obtient simplement les valeurs par défaut (désactivée), jamais celles d'une
 * autre boutique.
 */
export async function loadIpPrinterSettings(
  organizationId: string,
  storeId?: string | null,
  allowOrgFallback = true,
): Promise<IpPrinterSettings> {
  const storeKey = ipPrinterKey(storeId);
  const keys = allowOrgFallback ? [storeKey, IP_PRINTER_KEY] : [storeKey];
  const { rows } = await query<{ value: Partial<IpPrinterSettings>; key: string }>(
    `SELECT value, key FROM settings
      WHERE organization_id = $1 AND key = ANY($2::text[])
      ORDER BY (key = $3) DESC
      LIMIT 1`,
    [organizationId, keys, storeKey],
  );
  return mergeIpPrinterDefaults(rows[0]?.value ?? null);
}
