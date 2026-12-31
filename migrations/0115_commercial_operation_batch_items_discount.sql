-- Migration 0115 : historique fidèle des remises appliquées par le lot.
--
-- Jusqu'ici, la remise affichée pour un article d'un lot n'existait QUE sur
-- le produit lui-même (products.discount_value) : relire un lot après coup
-- (historique, impression différée) montrait la remise ACTUELLE du produit,
-- pas celle réellement appliquée au moment du lot — si le produit a été
-- modifié entretemps (remise changée, remise effacée), l'historique devenait
-- faux ou vide. On fige donc un instantané par article, au moment où
-- l'opération est enregistrée.

ALTER TABLE commercial_operation_batch_items
  ADD COLUMN IF NOT EXISTS discount_pct numeric(5,2);
