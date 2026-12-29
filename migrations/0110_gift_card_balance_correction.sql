-- Correction manuelle du solde d'une carte cadeau.
--
-- Incident réel : un règlement de compte client par carte cadeau créditait
-- le compte sans jamais débiter la carte (lib/services/invoice-service.ts
-- settleAccount, corrigé séparément) — son solde restait figé, faussé. Il
-- n'existait aucun moyen de corriger ce solde depuis l'application ; motif
-- obligatoire, tracé dans gift_card_movements (déjà en lecture seule après
-- écriture — fn_block_update_delete).
ALTER TABLE gift_card_movements DROP CONSTRAINT gift_card_movements_movement_type_check;
ALTER TABLE gift_card_movements ADD CONSTRAINT gift_card_movements_movement_type_check
  CHECK (movement_type = ANY (ARRAY['issue', 'use', 'refund', 'cancel', 'expire', 'correction']));

ALTER TABLE gift_card_movements ADD COLUMN IF NOT EXISTS reason text;
