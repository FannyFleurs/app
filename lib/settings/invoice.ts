import { scopedSettingKey } from './scoped';
import { DEFAULT_PAYMENT_TERM } from './payment-terms';

/**
 * Paramétrage facturation par boutique : coordonnées bancaires (RIB) affichées
 * sur la facture et conditions de règlement par défaut. Isomorphe (nommage de
 * clé + valeurs par défaut), pas d'accès base ici.
 */
export const INVOICE_SETTINGS_KEY = 'invoice';

/**
 * Signature des emails de relance (bouton « Relancer », voir
 * lib/services/invoice-reminder.ts) : clé TOUJOURS au niveau organisation,
 * jamais déclinée par boutique (contrairement au reste de ce fichier) — une
 * personne signe ses relances, pas une boutique. Clé séparée plutôt qu'un
 * champ de plus dans `InvoiceSettings` stocké par boutique : sans ça, une
 * boutique qui enregistre son propre RIB écraserait aussi la signature avec
 * sa valeur du moment (vide tant que ce formulaire précis n'a pas été ouvert
 * pour cette boutique), au lieu de la laisser commune.
 */
export const INVOICE_SIGNATURE_KEY = 'invoice_signature';

export interface InvoiceSettings {
  /** Affiche le bloc « Coordonnées bancaires » sur la facture. */
  show_bank_details: boolean;
  bank_holder: string; // Titulaire du compte
  bank_name: string;   // Banque
  bank_iban: string;
  bank_bic: string;
  /** Conditions de règlement par défaut (code) si le client n'en a pas. */
  default_payment_terms: string;
  /** Signature des relances (ex. un prénom) — commune à toutes les boutiques,
   *  voir INVOICE_SIGNATURE_KEY. Vide : repli sur le nom de la boutique
   *  (comportement antérieur à ce champ). */
  signature: string;
}

export function invoiceSettingsKey(storeId?: string | null): string {
  return scopedSettingKey(INVOICE_SETTINGS_KEY, storeId);
}

export function mergeInvoiceDefaults(v: Partial<InvoiceSettings> | null): InvoiceSettings {
  return {
    show_bank_details: v?.show_bank_details ?? false,
    bank_holder: v?.bank_holder ?? '',
    bank_name: v?.bank_name ?? '',
    bank_iban: v?.bank_iban ?? '',
    bank_bic: v?.bank_bic ?? '',
    default_payment_terms: v?.default_payment_terms ?? DEFAULT_PAYMENT_TERM,
    signature: v?.signature ?? '',
  };
}
