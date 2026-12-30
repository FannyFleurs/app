import { describe, it, expect } from 'vitest';
import { promoLabelHtml, buildPromoLabelsDocument, PROMO_LABEL_DEFAULTS, type PromoLabelProduct } from '@/lib/services/promo-label-print';

const product: PromoLabelProduct = {
  name: "Rosier buisson « Pierre de Ronsard »",
  barcode: '3701234567894',
  sale_price_ttc: 24.90,
  discountPct: 30,
};

describe('promoLabelHtml — étiquette d\'opération commerciale', () => {
  it('affiche le nom de l\'opération, la date, le taux et les deux prix', async () => {
    const html = await promoLabelHtml(product, {
      ...PROMO_LABEL_DEFAULTS,
      opName: 'SOLDES',
      dateLabel: 'Du 01/07 au 31/08',
      codeKind: 'qr',
    });
    expect(html).toContain('SOLDES');
    expect(html).toContain('Du 01/07 au 31/08');
    expect(html).toContain('−30%');
    expect(html).toContain('24,90'); // prix barré
    expect(html).toContain('17,43'); // prix soldé (24.90 * 0.7)
  });

  it('le mot de l\'opération est configurable (pas figé sur « SOLDES »)', async () => {
    const html = await promoLabelHtml(product, {
      ...PROMO_LABEL_DEFAULTS,
      opName: 'déstockage',
      dateLabel: 'Du 01/09 au 15/09',
      codeKind: 'qr',
    });
    expect(html).toContain('DÉSTOCKAGE'); // mis en majuscules à l'affichage
  });

  it('génère un QR code quand codeKind="qr"', async () => {
    const html = await promoLabelHtml(product, {
      ...PROMO_LABEL_DEFAULTS, opName: 'SOLDES', dateLabel: 'x', codeKind: 'qr',
    });
    expect(html).toMatch(/<svg[^>]*viewBox/);
  });

  it('génère un EAN-13 quand codeKind="ean13"', async () => {
    const html = await promoLabelHtml(product, {
      ...PROMO_LABEL_DEFAULTS, opName: 'SOLDES', dateLabel: 'x', codeKind: 'ean13',
    });
    expect(html).toMatch(/<svg/);
  });

  it('un article sans code-barres ne casse pas le rendu (pas de code affiché)', async () => {
    const html = await promoLabelHtml({ ...product, barcode: null }, {
      ...PROMO_LABEL_DEFAULTS, opName: 'SOLDES', dateLabel: 'x', codeKind: 'qr',
    });
    expect(html).not.toMatch(/<svg/);
    expect(html).toContain('17,43');
  });

  it('buildPromoLabelsDocument répète chaque étiquette selon sa quantité', async () => {
    const doc = await buildPromoLabelsDocument(
      [{ product, qty: 3 }],
      { ...PROMO_LABEL_DEFAULTS, opName: 'SOLDES', dateLabel: 'x', codeKind: 'qr' },
    );
    expect(doc.match(/class="lbl"/g)?.length).toBe(3);
    expect(doc).toContain('@page { size: 50mm 30mm; margin: 0; }');
  });

  it('remise à 0% : prix soldé = prix initial', async () => {
    const html = await promoLabelHtml({ ...product, discountPct: 0 }, {
      ...PROMO_LABEL_DEFAULTS, opName: 'SOLDES', dateLabel: 'x', codeKind: 'qr',
    });
    const occurrences = html.match(/24,90/g);
    expect(occurrences?.length).toBe(2); // prix barré ET prix soldé identiques
  });
});
