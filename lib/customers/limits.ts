/**
 * Plafonds de sûreté pour GET /api/customers — voir l'audit sécurité
 * données clients : une boutique réelle n'a jamais besoin d'un plafond de
 * 100 000 fiches par requête (valeur d'origine), et un accès qui renvoie un
 * volume inhabituel doit être journalisé (voir customers.bulk_access).
 */

/** Plafond absolu d'une réponse (couvre largement une grande enseigne multi-boutiques). */
export const MAX_CUSTOMERS_LIMIT = 20000;

/** Au-delà de ce nombre de fiches renvoyées en une seule réponse, l'accès est journalisé. */
export const BULK_ACCESS_THRESHOLD = 300;
