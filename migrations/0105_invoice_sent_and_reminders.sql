-- Date d'envoi et relances des factures (page Facturation).
--
-- sent_at          : date du PREMIER envoi réussi de la facture par email
--                    (envoi manuel « Envoyer » ou envoi automatique).
-- last_reminder_at : date de la dernière relance envoyée.
-- reminder_count   : nombre de relances envoyées.
--
-- Reprise de l'historique : les envois manuels étaient tracés dans le
-- journal d'audit (action invoice.email_requested, payload.delivered). Les
-- envois automatiques n'y figurent pas : leur date reste inconnue (NULL).
--
-- Aucun champ fiscal n'est modifié (fn_protect_validated_invoice).

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_reminder_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reminder_count INT NOT NULL DEFAULT 0;

UPDATE invoices i
   SET sent_at = a.first_sent
  FROM (
    SELECT entity_id, MIN(created_at) AS first_sent
      FROM audit_logs
     WHERE action = 'invoice.email_requested'
       AND entity_type = 'invoice'
       AND payload->>'delivered' = 'true'
     GROUP BY entity_id
  ) a
 WHERE a.entity_id = i.id
   AND i.sent_at IS NULL;
