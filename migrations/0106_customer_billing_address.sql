-- Adresse d'envoi des factures (et autres documents), distincte de
-- l'adresse de contact : un client professionnel/collectivité reçoit
-- parfois ses factures à une adresse différente (service comptable,
-- siège social...). Vide par défaut = pas de différence, les documents
-- utilisent alors l'adresse de contact (voir lib/services/customer-address.ts).
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_address JSONB NOT NULL DEFAULT '{}'::jsonb;
