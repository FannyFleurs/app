-- Remises sur les factures.
--
-- La remise d'une ligne de vente (sale_lines.discount_amount, en euros TTC,
-- qui inclut aussi la part de la remise panier répartie au prorata) n'était
-- pas reportée sur la ligne de facture : discount_pct valait toujours 0 et
-- la facture affichait PU HT et Total HT sans montrer la remise appliquée.
--
-- 1. Nouvelle colonne invoice_lines.discount_amount (euros TTC, comme sur la
--    vente). discount_pct est renseigné en parallèle (remise / montant brut).
-- 2. Reprise des factures existantes : chaque ligne de facture rattachée à
--    une vente (sale_id) est appariée à la ligne de vente de même libellé,
--    quantité et montant TTC ; les doublons éventuels sont appariés dans
--    l'ordre des lignes (row_number). Les lignes d'avoir (montants négatifs)
--    ne sont pas concernées.
-- 3. Mode de règlement : une facture soldée depuis la Facturation stockait
--    le code brut du moyen de paiement (« transfer », « card »…) au lieu de
--    son libellé (« Virement », « Carte bancaire »…). Correction des
--    factures existantes ; le code est désormais traduit à l'enregistrement.
--
-- Aucun champ fiscal (totaux, numéro, empreinte) n'est modifié : le trigger
-- fn_protect_validated_invoice n'est pas sollicité.

ALTER TABLE invoice_lines
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12,4) NOT NULL DEFAULT 0;

WITH il AS (
  SELECT id, sale_id, label, quantity, line_ttc,
         row_number() OVER (
           PARTITION BY invoice_id, sale_id, label, quantity, line_ttc
           ORDER BY line_index
         ) AS rn
    FROM invoice_lines
   WHERE sale_id IS NOT NULL
     AND line_ttc >= 0
     AND discount_amount = 0
),
sl AS (
  SELECT sale_id, label, quantity, line_ttc, unit_price_ttc, discount_amount,
         row_number() OVER (
           PARTITION BY sale_id, label, quantity, line_ttc
           ORDER BY line_index
         ) AS rn
    FROM sale_lines
)
UPDATE invoice_lines t
   SET discount_amount = sl.discount_amount,
       discount_pct = CASE
         WHEN sl.unit_price_ttc * sl.quantity > 0
           THEN LEAST(100, ROUND(sl.discount_amount / (sl.unit_price_ttc * sl.quantity) * 100, 3))
         ELSE 0
       END
  FROM il
  JOIN sl
    ON sl.sale_id = il.sale_id
   AND sl.label = il.label
   AND sl.quantity = il.quantity
   AND sl.line_ttc = il.line_ttc
   AND sl.rn = il.rn
 WHERE t.id = il.id
   AND sl.discount_amount > 0;

UPDATE invoices
   SET payment_method = CASE payment_method
         WHEN 'cash' THEN 'Espèces'
         WHEN 'card' THEN 'Carte bancaire'
         WHEN 'check' THEN 'Chèque'
         WHEN 'transfer' THEN 'Virement'
         WHEN 'gift_card' THEN 'Carte cadeau'
         WHEN 'credit_note' THEN 'Avoir'
         WHEN 'deferred' THEN 'En compte'
         WHEN 'loyalty' THEN 'Fidélité'
         WHEN 'other' THEN 'Autre'
       END
 WHERE payment_method IN ('cash','card','check','transfer','gift_card','credit_note','deferred','loyalty','other');
