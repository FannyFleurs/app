export const ROLES = [
  'super_admin',
  'owner',
  'manager',
  'vendeur',
  'comptable',
  'lecture_seule',
  'support_technique',
] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = {
  // Caisse
  'pos.use': ['super_admin', 'owner', 'manager', 'vendeur'],
  'pos.override_price': ['super_admin', 'owner', 'manager'],
  'pos.discount_line': ['super_admin', 'owner', 'manager', 'vendeur'],
  'pos.discount_cart': ['super_admin', 'owner', 'manager'],
  'pos.refund': ['super_admin', 'owner', 'manager'],
  'pos.void_validated_sale': [], // jamais directement : passage par avoir uniquement
  'pos.settings.write': ['super_admin', 'owner', 'manager'],
  /**
   * Choisir sa caisse SANS lier l'appareil en permanence (poste itinérant :
   * un même compte/appareil personnel navigue entre plusieurs boutiques,
   * sans dépendre d'un admin pour libérer un poste à chaque changement — voir
   * RegisterPicker/CashRegister). Réservé par défaut à Admin (owner) et
   * super_admin ; réglable par rôle comme toute autre permission depuis
   * Paramètres → Permissions par rôle.
   */
  'pos.roaming_device': ['super_admin', 'owner'],
  // Produits
  'products.read': ['super_admin', 'owner', 'manager', 'vendeur', 'lecture_seule', 'support_technique'],
  'products.write': ['super_admin', 'owner', 'manager'],
  // Catégories
  'categories.write': ['super_admin', 'owner', 'manager'],
  // Stock
  'stock.adjust': ['super_admin', 'owner', 'manager'],
  // Clients
  'customers.read': ['super_admin', 'owner', 'manager', 'vendeur', 'lecture_seule'],
  'customers.write': ['super_admin', 'owner', 'manager', 'vendeur'],
  'customers.anonymize': ['super_admin', 'owner'],
  /**
   * Correction manuelle du solde d'une carte cadeau (Avoirs & cartes
   * cadeaux) : pas `settings.write` (réservé à Admin), car un Responsable
   * doit pouvoir corriger un solde faussé sans attendre l'Admin.
   */
  'gift_cards.correct_balance': ['super_admin', 'owner', 'manager'],
  // Factures
  'invoices.create': ['super_admin', 'owner', 'manager', 'vendeur'],
  'invoices.validate': ['super_admin', 'owner', 'manager'],
  // Clôtures
  'closures.daily': ['super_admin', 'owner', 'manager'],
  'closures.monthly': ['super_admin', 'owner'],
  'closures.yearly': ['super_admin', 'owner'],
  // Conformité
  'fiscal.audit': ['super_admin', 'owner', 'comptable'],
  'fiscal.archive': ['super_admin', 'owner'],
  'fiscal.export': ['super_admin', 'owner', 'comptable'],
  /**
   * Plan de comptes de ventes. Permission dédiée, et non `settings.read` :
   * cette dernière ouvre TOUS les réglages (TVA, ticket, fidélité, société…),
   * alors qu'un comptable externe ne doit voir que la comptabilité.
   */
  'accounting.read': ['super_admin', 'owner', 'comptable'],
  /**
   * Écriture du plan de comptes. Accordée AU COMPTABLE : c'est lui qui connaît
   * les numéros de son plan, et le faire passer par le commerçant pour chaque
   * ajout de famille n'aurait aucun sens. Distincte de `settings.write`, qui
   * ouvrirait tous les réglages de la boutique.
   */
  'accounting.write': ['super_admin', 'owner', 'comptable'],
  // Utilisateurs
  'users.read': ['super_admin', 'owner'],
  'users.write': ['super_admin', 'owner'],
  // Paramètres
  'settings.read': ['super_admin', 'owner', 'manager'],
  'settings.write': ['super_admin', 'owner'],
  /**
   * Demander de l'aide. Ouverte à TOUS les rôles, y compris ceux qui ne
   * peuvent presque rien d'autre : la personne qui constate la panne est
   * souvent celle qui tient le comptoir, pas celle qui a les droits.
   */
  'support.request': [
    'super_admin', 'owner', 'manager', 'vendeur',
    'comptable', 'lecture_seule', 'support_technique',
  ],
} satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function hasPermission(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export function assertPermission(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    const err = new Error('FORBIDDEN');
    (err as Error & { status?: number }).status = 403;
    throw err;
  }
}
