import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Demande utilisateur : « Non, je souhaite le visuel sur la vue détail.
 * Comme le bloc stock. » — le bloc Ventes (ProductSalesStats) doit être une
 * tuile sur l'onglet DÉTAILS, juste sous la tuile Stock (ProductStockTile),
 * pas dans l'onglet Stock séparé (où il avait été placé dans une première
 * version, rejetée). Gros composant client, sans rendu complet en test
 * (même choix que BillingManager.tsx ailleurs dans ce projet) : vérification
 * du câblage exact sur la source.
 */
describe('ProductFormModal.tsx — bloc Ventes sur l\'onglet Détails, sous la tuile Stock', () => {
  const src = readFileSync('app/(app)/products/ProductFormModal.tsx', 'utf8');

  it('ProductSalesStats est rendu juste après ProductStockTile (colonne droite, onglet Détails)', () => {
    const stockTileIdx = src.indexOf('<ProductStockTile');
    const stockTileEndIdx = src.indexOf('/>', stockTileIdx);
    const salesStatsIdx = src.indexOf('<ProductSalesStats', stockTileEndIdx);
    expect(stockTileIdx).toBeGreaterThan(-1);
    expect(salesStatsIdx).toBeGreaterThan(stockTileEndIdx);
    // Rien d'autre qu'un commentaire/wrapper entre les deux (pas relégué plus
    // bas dans la colonne, pas dans un autre onglet).
    const between = src.slice(stockTileEndIdx, salesStatsIdx);
    expect(between).not.toMatch(/<section|<ProductStock\b/);
  });

  it("n'est plus rendu dans l'onglet Stock séparé (tab === 'stock')", () => {
    const stockTabIdx = src.indexOf("tab === 'stock' && product ?");
    const movementTabIdx = src.indexOf("tab === 'movement' && product ?", stockTabIdx);
    const stockTabBlock = src.slice(stockTabIdx, movementTabIdx);
    expect(stockTabBlock).not.toMatch(/ProductSalesStats/);
  });
});
