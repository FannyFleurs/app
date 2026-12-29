-- Journal des mouvements du solde « en compte » d'un client.
--
-- Jusqu'ici, customers.account_balance n'était qu'une valeur mutable : aucune
-- trace du détail (quelle vente l'a débité, quel règlement l'a crédité, par
-- qui, avec quel motif pour une correction manuelle). Incident réel qui a
-- révélé ce manque : un règlement par carte cadeau créditait le compte sans
-- qu'on puisse vérifier après coup, pour UN client donné, ce qui avait
-- réellement été réglé et comment.
--
-- amount_delta : signé, même convention que customers.account_balance
-- (négatif = augmente la dette, positif = la réduit).
CREATE TABLE IF NOT EXISTS customer_account_movements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  customer_id      uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  store_id         uuid REFERENCES stores(id) ON DELETE SET NULL,
  movement_type    text NOT NULL CHECK (movement_type IN (
                     'sale_deferred', 'sale_cancel', 'return', 'settlement', 'correction'
                   )),
  amount_delta     numeric(12,2) NOT NULL,
  balance_after    numeric(12,2) NOT NULL,
  method           text,
  reference        text,
  sale_id          uuid REFERENCES sales(id),
  invoice_id       uuid REFERENCES invoices(id),
  reason           text,
  user_id          uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customer_account_movements_customer
  ON customer_account_movements (organization_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_account_movements_store
  ON customer_account_movements (organization_id, store_id, created_at DESC);

-- Journal fiscal/comptable : jamais modifié ni supprimé après coup (même
-- garde que gift_card_movements, fn_block_update_delete déjà défini).
CREATE TRIGGER trg_customer_account_movements_no_update
  BEFORE UPDATE OR DELETE ON customer_account_movements
  FOR EACH ROW EXECUTE FUNCTION fn_block_update_delete();
