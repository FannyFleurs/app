export interface PostalAddress {
  line1?: string;
  line2?: string;
  zip?: string;
  city?: string;
  country?: string;
}

/**
 * Adresse à utiliser pour envoyer un document (facture, avoir...) à un
 * client : son adresse d'envoi si elle est renseignée, sinon son adresse
 * de contact. Une adresse d'envoi vide (non renseignée) n'est PAS une
 * adresse différente — c'est le cas par défaut (même adresse).
 */
export function effectiveSendAddress(
  contact: PostalAddress | null | undefined,
  billing: PostalAddress | null | undefined,
): PostalAddress | null {
  if (billing?.line1?.trim()) return billing;
  return contact ?? null;
}
