// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  formatDiscountPct, invoicePaymentMethodLabel, lineDiscountHt, lineDiscountPct, totalDiscountHt,
} from '@/lib/services/invoice-discount';

/**
 * 1. Les remises des articles (remise article + part de la remise panier,
 *    sale_lines.discount_amount) n'étaient pas reportées sur la facture :
 *    discount_pct valait toujours 0 et ni la ligne ni le bloc des totaux ne
 *    montraient la remise.
 * 2. Une facture soldée en virement affichait « transfer » en mode de
 *    règlement : settleInvoice stockait le code brut au lieu du libellé.
 */
describe('Remises de ligne', () => {
  it('pourcentage rapporté au brut TTC, borné à 100', () => {
    expect(lineDiscountPct(29.9, 1, 2.99)).toBe(10);
    expect(lineDiscountPct(10, 3, 7.5)).toBe(25);
    expect(lineDiscountPct(10, 1, 50)).toBe(100);
    expect(lineDiscountPct(0, 1, 1)).toBe(0);
    expect(lineDiscountPct(10, 1, 0)).toBe(0);
  });

  it('remise HT cohérente avec PU HT x QTÉ - remise = TOTAL HT', () => {
    const l = { quantity: 1, unit_price_ht: 24.9167, line_ht: 22.43, discount_amount: 2.99 };
    expect(lineDiscountHt(l)).toBe(2.49);
  });

  it('aucune remise affichée sans discount_amount, même avec un écart d\'arrondi', () => {
    // 3 x 8,3333 = 24,9999 alors que la ligne vaut 25,00 HT : pas une remise.
    expect(lineDiscountHt({ quantity: 3, unit_price_ht: 8.3333, line_ht: 25, discount_amount: 0 })).toBe(0);
    expect(lineDiscountHt({ quantity: 3, unit_price_ht: 8.3333, line_ht: 24.98 })).toBe(0);
  });

  it('total des remises HT = somme des remises de ligne', () => {
    expect(totalDiscountHt([
      { quantity: 1, unit_price_ht: 24.9167, line_ht: 22.43, discount_amount: 2.99 },
      { quantity: 2, unit_price_ht: 16.5833, line_ht: 33.17, discount_amount: 0 },
      { quantity: 1, unit_price_ht: 19.8333, line_ht: 15.87, discount_amount: 4.76 },
    ])).toBe(6.45);
  });

  it('pourcentage imprimé sans espace insécable', () => {
    expect(formatDiscountPct(10)).toBe('10 %');
    expect(formatDiscountPct(12.5)).toBe('12,5 %');
    expect(formatDiscountPct(33.3333)).toBe('33,3 %');
  });
});

describe('Mode de règlement imprimé en français', () => {
  it('traduit les codes bruts, seuls ou combinés', () => {
    expect(invoicePaymentMethodLabel('transfer')).toBe('Virement');
    expect(invoicePaymentMethodLabel('cash + card')).toBe('Espèces + Carte bancaire');
  });

  it('laisse intacts les libellés déjà traduits', () => {
    expect(invoicePaymentMethodLabel('Virement')).toBe('Virement');
    expect(invoicePaymentMethodLabel('En compte')).toBe('En compte');
  });

  it('settleInvoice enregistre le libellé, pas le code', () => {
    const src = readFileSync('lib/services/invoice-service.ts', 'utf8');
    expect(src).toMatch(/\[inv\.id, paymentMethodLabel\(args\.method\)\]/);
  });
});

describe('Report des remises à la création de facture', () => {
  const src = readFileSync('lib/services/invoice-service.ts', 'utf8');

  it('les deux chemins (facture de vente, facture de période) insèrent discount_amount', () => {
    const inserts = src.match(/INSERT INTO invoice_lines[\s\S]*?VALUES/g) ?? [];
    expect(inserts.length).toBe(2);
    for (const ins of inserts) expect(ins).toMatch(/discount_amount/);
  });

  it('la facture de période lit discount_amount sur les lignes de vente', () => {
    expect(src).toMatch(/SELECT sale_id, label, unit_price_ttc, quantity, discount_amount,/);
  });

  it('la migration ajoute la colonne et corrige les factures existantes', () => {
    const sql = readFileSync('migrations/0104_invoice_lines_discount.sql', 'utf8');
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS discount_amount NUMERIC\(12,4\) NOT NULL DEFAULT 0/);
    expect(sql).toMatch(/WHEN 'transfer' THEN 'Virement'/);
  });
});
