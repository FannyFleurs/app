/**
 * Couleur par type de client (Particulier / Pro / Collectivité / Association)
 * dans la liste des clients — reprend des teintes des thèmes de marque
 * existants (même logique que lib/ui/store-colors.ts), mais fixe par type :
 * contrairement aux boutiques, un type donné garde toujours la même couleur,
 * quel que soit l'ordre d'affichage.
 */
export const CUSTOMER_TYPE_COLORS: Record<string, string> = {
  particulier: '#1F3A5F',
  professionnel: '#1E7A5E',
  collectivite: '#B7791F',
  association: '#7A3C6E',
};

export function customerTypeColor(type: string): string {
  return CUSTOMER_TYPE_COLORS[type] ?? '#5A625E';
}
