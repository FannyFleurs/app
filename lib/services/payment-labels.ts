/** Libellés français des modes de règlement (affichés sur les factures). */
export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Espèces',
  card: 'Carte bancaire',
  check: 'Chèque',
  transfer: 'Virement',
  gift_card: 'Carte cadeau',
  credit_note: 'Avoir',
  deferred: 'En compte',
  loyalty: 'Fidélité',
  other: 'Autre',
};

export function paymentMethodLabel(code: string): string {
  return PAYMENT_METHOD_LABELS[code] ?? code;
}

/** Concatène des modes de règlement distincts : « Espèces + Carte bancaire ». */
export function joinPaymentMethods(methods: string[]): string {
  const uniq = Array.from(new Set(methods.map(paymentMethodLabel)));
  return uniq.join(' + ');
}

/**
 * Moyens dont le libellé est par nature PROPRE À CHAQUE PAIEMENT (ex. « Avoir
 * A3F821 », « Carte cadeau B91C44 » — voir PaymentModal.tsx, qui suffixe le
 * libellé générique des 6 derniers caractères de la référence pour qu'un
 * ticket imprimé identifie l'avoir/la carte exacte utilisée). Utile sur UN
 * ticket, mais dans une ventilation agrégée (Ma journée, tableau de bord…),
 * chaque avoir/carte dépensé formait sa propre ligne au lieu d'un seul total
 * « Avoir » / « Carte cadeau » — on regroupe donc TOUJOURS ces deux moyens
 * sous leur libellé générique, quel que soit le libellé réellement stocké.
 */
const PER_INSTANCE_LABEL_METHODS = new Set(['credit_note', 'gift_card']);

/** Libellé à utiliser comme CLÉ DE REGROUPEMENT d'un paiement dans une
 *  ventilation agrégée — voir PER_INSTANCE_LABEL_METHODS ci-dessus. */
export function paymentGroupLabel(method: string, label: string | null): string {
  if (PER_INSTANCE_LABEL_METHODS.has(method)) return paymentMethodLabel(method);
  return label ?? paymentMethodLabel(method);
}

/** true si `method` doit toujours s'afficher sous son libellé générique dans
 *  une ventilation agrégée (jamais le libellé propre à un paiement donné). */
export function isPerInstanceLabelMethod(method: string): boolean {
  return PER_INSTANCE_LABEL_METHODS.has(method);
}

/**
 * Fusionne des lignes de règlement { method, label, cnt, total } par libellé
 * AFFICHÉ, pas par la seule valeur brute de `label` en base — sinon une
 * journée/période à cheval sur l'introduction de payments.label (certaines
 * lignes label=NULL, d'autres déjà renseignées) scinde un même moyen en
 * plusieurs lignes identiques à l'écran, et un avoir/une carte cadeau par
 * paiement individuel (voir PER_INSTANCE_LABEL_METHODS) ne se regroupe
 * jamais. Partagée par lib/services/day-report.ts et
 * app/api/analytics/dashboard/route.ts.
 */
export function mergePaymentRows(
  rows: { method: string; label: string | null; cnt: string; total: string }[],
): { method: string; label: string | null; count: number; amount: number }[] {
  const merged = new Map<string, { method: string; label: string | null; count: number; amount: number }>();
  for (const r of rows) {
    const effective = paymentGroupLabel(r.method, r.label);
    const key = `${r.method}\u0000${effective}`;
    const cur = merged.get(key);
    if (cur) {
      cur.count += Number(r.cnt);
      cur.amount += Number(r.total);
      if (cur.label == null && r.label != null && !isPerInstanceLabelMethod(r.method)) cur.label = r.label;
    } else {
      merged.set(key, {
        method: r.method,
        label: isPerInstanceLabelMethod(r.method) ? null : r.label,
        count: Number(r.cnt),
        amount: Number(r.total),
      });
    }
  }
  return Array.from(merged.values()).sort((a, b) => b.amount - a.amount);
}
