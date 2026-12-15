/**
 * Adresse PUBLIQUE (sans jeton ni session) du CA du jour par boutique — voir
 * app/api/widget/ca-summary-public/route.ts. Existe UNIQUEMENT parce que
 * certains widgets d'écran d'accueil (ex. créés via l'app Claude) ne
 * peuvent recevoir aucune donnée après leur création : l'adresse doit être
 * écrite en dur dans leur code au moment de la création, sans jeton (refusé
 * par l'outil de création de widget, qui ne veut rien écrire de secret dans
 * un code potentiellement publié). Faute d'alternative, seule une adresse
 * SANS AUCUNE PROTECTION répond à cette contrainte — le CA du jour devient
 * visible à quiconque connaît cette adresse, sans se connecter, jamais.
 *
 * Désactivée par défaut : n'expose rien tant que l'organisation ne l'active
 * pas explicitement en connaissance de cause (Réglages -> Widget CA mobile).
 */

export const PUBLIC_CA_WIDGET_KEY = 'public_ca_widget';

export interface PublicCaWidgetSettings {
  enabled: boolean;
}

export const PUBLIC_CA_WIDGET_DEFAULTS: PublicCaWidgetSettings = { enabled: false };

export function mergePublicCaWidgetDefaults(
  partial: Partial<PublicCaWidgetSettings> | null | undefined,
): PublicCaWidgetSettings {
  return { enabled: partial?.enabled === true };
}
