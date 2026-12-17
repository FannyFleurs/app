import { paymentMethodLabel } from './payment-labels';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

/**
 * Pourcentage de remise d'une ligne, rapporté au montant brut TTC
 * (PU TTC x quantité). Arrondi à 3 décimales (colonne NUMERIC(6,3)), borné à
 * [0, 100]. 0 si la ligne n'a pas de montant brut.
 */
export function lineDiscountPct(unitPriceTtc: number, quantity: number, discountTtc: number): number {
  const gross = unitPriceTtc * quantity;
  if (!(gross > 0) || !(discountTtc > 0)) return 0;
  return Math.min(100, round3((discountTtc / gross) * 100));
}

export interface DiscountableLine {
  quantity: number;
  unit_price_ht: number;
  line_ht: number;
  /** Remise de la ligne en euros TTC (0 si aucune). */
  discount_amount?: number;
  discount_pct?: number;
}

/**
 * Remise d'une ligne exprimée en HT, cohérente avec les colonnes imprimées :
 * PU HT x QTÉ (arrondi au centime) - remise = TOTAL HT. Calculée seulement si
 * la ligne porte une remise (discount_amount > 0), pour ne jamais afficher
 * de fausse remise due aux arrondis TTC -> HT.
 */
export function lineDiscountHt(l: DiscountableLine): number {
  if (!((l.discount_amount ?? 0) > 0)) return 0;
  const grossHt = round2(l.unit_price_ht * l.quantity);
  return Math.max(0, round2(grossHt - l.line_ht));
}

/** Total des remises HT d'une facture (somme des remises de ligne). */
export function totalDiscountHt(lines: DiscountableLine[]): number {
  return round2(lines.reduce((a, l) => a + lineDiscountHt(l), 0));
}

/** « 10 % », « 12,5 % » (espace normale : la police du PDF n'a pas l'insécable). */
export function formatDiscountPct(pct: number): string {
  const v = Math.round(pct * 10) / 10;
  return `${String(v).replace('.', ',')} %`;
}

/**
 * Libellé imprimable du mode de règlement d'une facture. Les factures soldées
 * depuis la Facturation stockaient le code brut (« transfer ») ; on le
 * traduit (« Virement »), y compris dans une combinaison « a + b ». Un
 * libellé déjà traduit est renvoyé tel quel.
 */
export function invoicePaymentMethodLabel(value: string): string {
  return value
    .split(' + ')
    .map((part) => paymentMethodLabel(part.trim()))
    .join(' + ');
}
