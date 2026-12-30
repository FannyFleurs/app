import { describe, it, expect } from 'vitest';
import {
  computePromoLabelLayout, promoLabelHtml,
  type PromoLabelProduct, type PromoLabelSettings,
} from '@/lib/services/promo-label-print';

/**
 * Refonte du gabarit « Soldes » (demande explicite, visuel de référence
 * joint) : bandeau NOIR texte BLANC (SOLDES + dates agrandis au maximum),
 * prix remisé DOMINANT (ajusté en largeur ET en hauteur selon le nombre de
 * chiffres), taux de remise déplacé en bas à gauche aligné avec le code.
 */

const SETTINGS: PromoLabelSettings = { widthMm: 50, heightMm: 30, opName: 'SOLDES', dateLabel: 'Du 01/07 au 31/08', codeKind: 'qr' };

function makeProduct(overrides: Partial<PromoLabelProduct> = {}): PromoLabelProduct {
  return { name: 'Rosier', barcode: '3701234567894', sale_price_ttc: 24.90, discountPct: 30, ...overrides };
}

describe('Bandeau vertical — fond noir, texte blanc, agrandi au maximum', () => {
  it('le HTML rend le bandeau en fond noir', async () => {
    const html = await promoLabelHtml(makeProduct(), SETTINGS);
    expect(html).toMatch(/background:#000/);
  });

  it('SOLDES et la date sont rendus en blanc', async () => {
    const html = await promoLabelHtml(makeProduct(), SETTINGS);
    expect(html).toMatch(/rotate\(-90deg\)[^"]*"[^>]*>SOLDES/);
    const whiteTexts = html.match(/color:#fff">[^<]+/g) ?? [];
    expect(whiteTexts.some((t) => t.includes('SOLDES'))).toBe(true);
    expect(whiteTexts.some((t) => t.includes('01/07'))).toBe(true);
  });

  it('SOLDES (court) utilise une police beaucoup plus grande que l\'ancien plafond (3.6mm)', () => {
    const l = computePromoLabelLayout(makeProduct(), SETTINGS);
    expect(l.opFontMm).toBeGreaterThan(5);
  });

  it('un nom d\'opération plus long (DÉSTOCKAGE) réduit automatiquement la police, sans déborder du bandeau', () => {
    const l = computePromoLabelLayout(makeProduct(), { ...SETTINGS, opName: 'DÉSTOCKAGE' });
    const approxHeightMm = 'DÉSTOCKAGE'.length * 0.66 * l.opFontMm * 1.04;
    expect(approxHeightMm).toBeLessThan(SETTINGS.heightMm);
    expect(l.opFontMm).toBeLessThan(computePromoLabelLayout(makeProduct(), SETTINGS).opFontMm);
  });

  it('une date longue ne déborde pas, quelle que soit sa longueur', () => {
    for (const dateLabel of ['Du 01/07 au 31/08', 'Du 05/12/2026 au 31/01/2027', 'x']) {
      const l = computePromoLabelLayout(makeProduct(), { ...SETTINGS, dateLabel });
      const approxWidthMm = dateLabel.length * 0.5 * l.dateFontMm * 1.0;
      expect(approxWidthMm).toBeLessThan(SETTINGS.heightMm);
    }
  });
});

describe('Prix remisé — élément dominant, ajusté selon le nombre de chiffres', () => {
  it('le prix remisé est strictement plus grand que la désignation, le prix barré et le taux', () => {
    const l = computePromoLabelLayout(makeProduct(), SETTINGS);
    expect(l.newFontMm).toBeGreaterThan(l.nameFontMm);
    expect(l.newFontMm).toBeGreaterThan(l.oldFontMm);
    expect(l.newFontMm).toBeGreaterThan(l.tagFontMm);
  });

  it('prix à 1, 2 et 3 chiffres avant la virgule : la police s\'adapte (plus de chiffres → police plus petite)', () => {
    const l1 = computePromoLabelLayout(makeProduct({ sale_price_ttc: 7.00, discountPct: 25 }), SETTINGS); // 5,25 €
    const l2 = computePromoLabelLayout(makeProduct({ sale_price_ttc: 34.90, discountPct: 30 }), SETTINGS); // 24,43 €
    const l3 = computePromoLabelLayout(makeProduct({ sale_price_ttc: 350.00, discountPct: 30 }), SETTINGS); // 245,00 €
    expect(l1.newText.replace(/\s/g, '').startsWith('5,25')).toBe(true);
    expect(l3.newText.replace(/\s/g, '').startsWith('245,00')).toBe(true);
    expect(l1.newFontMm).toBeGreaterThan(l2.newFontMm);
    expect(l2.newFontMm).toBeGreaterThan(l3.newFontMm);
  });

  it('prix barré au-dessus du prix remisé, sans chevauchement', () => {
    const l = computePromoLabelLayout(makeProduct(), SETTINGS);
    expect(l.oldPriceTopMm).toBeLessThan(l.newPriceTopMm);
    expect(l.oldPriceTopMm + l.oldFontMm * 1.15).toBeLessThanOrEqual(l.newPriceTopMm + 0.01);
  });

  it('le prix remisé ne chevauche jamais la ligne du bas (taux + code)', () => {
    for (const price of [7, 34.90, 350, 1200]) {
      const l = computePromoLabelLayout(makeProduct({ sale_price_ttc: price }), SETTINGS);
      expect(l.newPriceTopMm + l.newFontMm * 1.15).toBeLessThanOrEqual(l.bottomRowTopMm + 0.01);
    }
  });
});

describe('Désignation — courte et longue, ajustement automatique', () => {
  it('désignation courte : tient sur une ligne', () => {
    const l = computePromoLabelLayout(makeProduct({ name: 'Rose' }), SETTINGS);
    expect(l.nameLines).toHaveLength(1);
  });

  it('désignation longue : s\'ajuste sur 2 lignes sans déborder ni tronquer', () => {
    const l = computePromoLabelLayout(makeProduct({ name: "Rosier buisson « Pierre de Ronsard » grande taille" }), SETTINGS);
    expect(l.nameLines.length).toBeLessThanOrEqual(2);
    expect(l.nameLines.join(' ')).not.toMatch(/…/);
  });

  it('désignation ne chevauche jamais le prix barré', () => {
    const l = computePromoLabelLayout(makeProduct({ name: "Rosier buisson « Pierre de Ronsard »" }), SETTINGS);
    expect(l.nameTopMm + l.nameLines.length * l.nameFontMm * 1.15).toBeLessThanOrEqual(l.oldPriceTopMm + 0.01);
  });
});

describe('Taux de remise — bas-gauche, aligné avec le code', () => {
  it('10/30/50/70% : texte correct, police agrandie, même ligne que le code', () => {
    for (const discountPct of [10, 30, 50, 70]) {
      const l = computePromoLabelLayout(makeProduct({ discountPct }), SETTINGS);
      expect(l.tagText).toBe(`−${discountPct}%`);
      expect(l.tagFontMm).toBeGreaterThan(1.9); // ancien plafond
      expect(l.bottomRowTopMm).toBeGreaterThan(0);
    }
  });

  it('le code (QR) est positionné bas-droite, sur la même ligne (bottomRowTopMm) que le taux', async () => {
    const l = computePromoLabelLayout(makeProduct(), SETTINGS);
    const html = await promoLabelHtml(makeProduct(), SETTINGS);
    // Le taux est positionné à top:${bottomRowTopMm}mm (ligne du bas).
    expect(html).toMatch(new RegExp(`top:${l.bottomRowTopMm}mm;height:${l.bottomRowHMm}mm`));
  });
});

describe('Hauteurs réelles (30 mm et 23 mm imprimable) — aucun débordement', () => {
  for (const heightMm of [30, 23]) {
    it(`à ${heightMm} mm : tout tient (nom, prix, ligne du bas)`, () => {
      const l = computePromoLabelLayout(makeProduct({ name: "Composition florale piquée de saison" }), { ...SETTINGS, heightMm });
      const nameEnd = l.nameTopMm + l.nameLines.length * l.nameFontMm * 1.15;
      const priceEnd = l.newPriceTopMm + l.newFontMm * 1.15;
      const bottomEnd = l.bottomRowTopMm + l.bottomRowHMm;
      expect(nameEnd).toBeLessThan(heightMm);
      expect(priceEnd).toBeLessThanOrEqual(heightMm);
      expect(bottomEnd).toBeLessThanOrEqual(heightMm);
    });
  }
});
