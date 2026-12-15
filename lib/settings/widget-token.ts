/**
 * Jeton « Widget CA mobile » : donne accès à un résumé en lecture seule du
 * CA du jour des boutiques (voir app/api/widget/ca-summary/route.ts), sans
 * session ni mot de passe — pensé pour être interrogé par un widget d'écran
 * d'accueil (ex. un widget créé via l'app Claude), qui ne peut pas se
 * connecter à la place de l'utilisateur.
 *
 * Volontairement READ-ONLY et limité au CA du jour : ce jeton, une fois
 * copié dans un widget, est hors de contrôle de HelloPos — il ne doit
 * jamais permettre d'action ni exposer autre chose qu'un résumé agrégé.
 *
 * Réglage au niveau ORGANISATION (pas par boutique) — un seul jeton pour
 * toutes les boutiques. Stocké dans `settings` sous la clé `ca_widget_token`.
 */

export const WIDGET_TOKEN_KEY = 'ca_widget_token';

export interface WidgetTokenSettings {
  enabled: boolean;
  /** SHA-256 du jeton (le jeton en clair n'est montré qu'à la création/régénération). */
  token_hash: string | null;
  /** Derniers caractères du jeton, pour repère à l'écran. */
  token_hint: string | null;
}

export const WIDGET_TOKEN_DEFAULTS: WidgetTokenSettings = {
  enabled: false,
  token_hash: null,
  token_hint: null,
};

export function mergeWidgetTokenDefaults(
  partial: Partial<WidgetTokenSettings> | null | undefined,
): WidgetTokenSettings {
  const p = partial ?? {};
  return {
    enabled: p.enabled === true,
    token_hash: typeof p.token_hash === 'string' ? p.token_hash : null,
    token_hint: typeof p.token_hint === 'string' ? p.token_hint : null,
  };
}
