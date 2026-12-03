import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Demande du 03/12 : le montant total « en compte » (tous clients
 * confondus) doit apparaître en en-tête de la page Facturation, pas
 * seulement client par client dans la colonne de gauche. Gros composant
 * client, sans rendu complet en test (même choix que CashRegister.tsx
 * ailleurs dans ce projet) : on vérifie le câblage exact sur la source.
 */
describe('BillingManager.tsx — total en compte dans l\'en-tête', () => {
  const src = readFileSync('app/(app)/billing/BillingManager.tsx', 'utf8');

  it('totalDue additionne les soldes négatifs de la liste (tous déjà < 0, filtre serveur)', () => {
    expect(src).toMatch(
      /const totalDue = useMemo\(\s*\(\) => customers\.reduce\(\(sum, c\) => sum \+ \(c\.account_balance < 0 \? -c\.account_balance : 0\), 0\),\s*\[customers\],\s*\);/,
    );
  });

  it('affiché dans les actions du PageHeader, avant le bouton de génération mensuelle', () => {
    const headerIdx = src.indexOf('<PageHeader');
    const totalIdx = src.indexOf('Total en compte');
    const monthlyBtnIdx = src.indexOf('Générer les factures mensuelles');
    expect(headerIdx).toBeGreaterThan(-1);
    expect(totalIdx).toBeGreaterThan(headerIdx);
    expect(totalIdx).toBeLessThan(monthlyBtnIdx);
    expect(src).toMatch(/<span className="font-semibold text-danger">\{eur\(totalDue\)\}<\/span>/);
  });

  it('caché pendant le chargement initial (évite un flash à 0,00 €)', () => {
    const block = src.slice(src.indexOf('Total en compte') - 200, src.indexOf('Total en compte'));
    expect(block).toMatch(/\{!loading && \(/);
  });
});
