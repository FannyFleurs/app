-- Retire l'adresse postale d'envoi (migration 0106, malentendu : l'utilisateur
-- voulait un EMAIL de facturation, pas une adresse postale) et ajoute à la
-- place l'email d'envoi des factures, distinct de l'email de contact. Vide
-- par défaut = pas de différence, les factures sont alors envoyées à
-- l'email de contact comme avant.
ALTER TABLE customers DROP COLUMN IF EXISTS billing_address;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS billing_email CITEXT;
