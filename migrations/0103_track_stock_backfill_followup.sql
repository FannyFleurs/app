-- Rattrapage du suivi de stock pour les articles créés APRÈS le passage en
-- case explicite (migration 0066, déployée le 11/08/2026).
--
-- 0066 n'a rattrapé, une seule fois, QUE les articles existant à cette
-- date : tout article créé depuis a hérité du défaut de la colonne
-- (track_stock = FALSE, voir 0001), sans que personne ne coche la case sur
-- sa fiche. Résultat : un article vendu avec code-barres, hors catégorie
-- « Livraison », n'était JAMAIS décompté à la vente — son stock restait figé
-- à la quantité du dernier inventaire/réception pendant que le rayon se
-- vidait réellement. Cette migration réapplique EXACTEMENT la même règle que
-- 0066 (jamais l'inverse : elle n'éteint jamais une case déjà cochée), pour
-- que tout article dans ce cas, quelle que soit sa date de création, se mette
-- enfin à jour. Le défaut du formulaire de création a aussi été corrigé
-- (ProductFormModal.tsx) pour que ça ne se reproduise plus.
UPDATE products p
   SET track_stock = TRUE
 WHERE p.track_stock = FALSE
   AND p.barcode IS NOT NULL
   AND btrim(p.barcode) <> ''
   AND COALESCE(
         lower(btrim((SELECT c.name FROM product_categories c WHERE c.id = p.category_id))),
         ''
       ) <> 'livraison';

UPDATE products p
   SET track_stock = TRUE
 WHERE p.track_stock = FALSE
   AND EXISTS (
     SELECT 1 FROM stock_levels sl
      WHERE sl.product_id = p.id AND sl.quantity <> 0
   );
