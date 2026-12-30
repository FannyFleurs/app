-- Migration 0111 : période de validité de la remise article (migration 0039).
-- NULL/NULL = remise ponctuelle active en permanence (comportement actuel,
-- inchangé). Avec les deux dates renseignées, la remise n'est prise en compte
-- (caisse, étiquettes) que si la date du jour y est comprise — permet de
-- préparer une opération (soldes, déstockage…) à l'avance sans l'activer
-- avant son début, et sans avoir à revenir l'annuler après coup.

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS discount_starts_at DATE,
  ADD COLUMN IF NOT EXISTS discount_ends_at   DATE;
