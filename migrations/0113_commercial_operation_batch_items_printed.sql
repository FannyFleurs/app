-- Migration 0113 : impression PAR CATÉGORIE des lots d'opération commerciale
-- (plutôt que tout un lot d'un coup) — chaque article de la caisse,
-- individuellement, retient quand il a été imprimé.

ALTER TABLE commercial_operation_batch_items
  ADD COLUMN IF NOT EXISTS printed_at timestamptz;
