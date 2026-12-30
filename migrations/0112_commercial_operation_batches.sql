-- Migration 0112 : lots d'impression d'opérations commerciales (soldes,
-- déstockage…). Préparés et enregistrés depuis le back-office (page
-- Opérations commerciales), puis repris et imprimés depuis la caisse de LA
-- boutique concernée — l'imprimante d'étiquettes est reliée au poste de
-- caisse, pas à l'ordinateur de back-office (même principe que la page
-- Étiquettes classique).

CREATE TABLE IF NOT EXISTS commercial_operation_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
  op_name text NOT NULL,
  starts_at date NOT NULL,
  ends_at date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'printed')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  printed_at timestamptz,
  printed_by uuid REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS commercial_operation_batch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES commercial_operation_batches(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_comm_op_batches_store_status
  ON commercial_operation_batches (organization_id, store_id, status);
CREATE INDEX IF NOT EXISTS idx_comm_op_batch_items_batch
  ON commercial_operation_batch_items (batch_id);
