import { describe, it, expect, vi } from 'vitest';
import { MAX_LABELS_PER_JOB } from '@/lib/services/cloudprnt/starprnt';
import { buildPromoLabelsStarPrnt, countPromoLabels } from '@/lib/services/cloudprnt/promo-starprnt';
import { renderPromoLabelBitmap } from '@/lib/services/cloudprnt/promo-label-render';
import { PROMO_LABEL_DEFAULTS, type PromoLabelSettings } from '@/lib/services/promo-label-print';

/**
 * Job StarPRNT des étiquettes d'opération commerciale — même structure que
 * starprnt.ts (1 bitmap = 1 cycle, le pas vient du capteur de marque noire,
 * jamais fabriqué ici). Ces tests fabriquent de VRAIS jobs (rendu bitmap
 * réel) : un peu plus lents qu'un test unitaire ordinaire.
 */
vi.setConfig({ testTimeout: 30_000 });

const PRODUIT = { name: 'Rosier buisson « Pierre de Ronsard »', barcode: '3701234567894', sale_price_ttc: 24.90, discountPct: 30 };
const SETTINGS: PromoLabelSettings = { ...PROMO_LABEL_DEFAULTS, opName: 'SOLDES', dateLabel: 'Du 01/07 au 31/08', codeKind: 'qr' };

const COUPE = /1b6400/g;
const avances = (job: Buffer) => (job.toString('hex').match(/0c(1b|0a0d1b)/g) ?? []).length;

describe('buildPromoLabelsStarPrnt — un job, N étiquettes indépendantes', () => {
  it('émet UNE coupe et N avances sur la marque', async () => {
    for (const n of [1, 2, 3]) {
      const job = await buildPromoLabelsStarPrnt([{ product: PRODUIT, qty: n }], SETTINGS);
      expect((job.toString('hex').match(COUPE) ?? []).length, `${n} étiquette(s)`).toBe(1);
      expect(avances(job), `${n} étiquette(s)`).toBe(n);
    }
  });

  it('grandit proportionnellement à la quantité', async () => {
    const un = await buildPromoLabelsStarPrnt([{ product: PRODUIT, qty: 1 }], SETTINGS);
    const trois = await buildPromoLabelsStarPrnt([{ product: PRODUIT, qty: 3 }], SETTINGS);
    expect(trois.length).toBeGreaterThan(un.length * 2.9);
    expect(trois.length).toBeLessThan(un.length * 3.1);
  });

  it('fonctionne aussi avec le code EAN-13 (pas seulement QR)', async () => {
    const job = await buildPromoLabelsStarPrnt([{ product: PRODUIT, qty: 1 }], { ...SETTINGS, codeKind: 'ean13' });
    expect((job.toString('hex').match(COUPE) ?? []).length).toBe(1);
  });

  it('un article sans code-barres ne casse pas le job', async () => {
    const job = await buildPromoLabelsStarPrnt([{ product: { ...PRODUIT, barcode: null }, qty: 1 }], SETTINGS);
    expect((job.toString('hex').match(COUPE) ?? []).length).toBe(1);
  });

  it('refuse un lot vide', async () => {
    await expect(buildPromoLabelsStarPrnt([], SETTINGS)).rejects.toThrow();
  });
});

describe('countPromoLabels', () => {
  it('borne au même plafond que le moteur générique (MAX_LABELS_PER_JOB)', () => {
    expect(countPromoLabels([{ qty: MAX_LABELS_PER_JOB + 50 }])).toBe(MAX_LABELS_PER_JOB);
  });
  it('additionne plusieurs lignes', () => {
    expect(countPromoLabels([{ qty: 3 }, { qty: 5 }])).toBe(8);
  });
});

describe('renderPromoLabelBitmap', () => {
  it('rend un bitmap à la largeur en points, arrondie au multiple de 8 (contrainte Star)', async () => {
    const bmp = await renderPromoLabelBitmap(PRODUIT, SETTINGS);
    expect(bmp.width % 8).toBe(0);
    expect(bmp.width / 8).toBe(50); // 50 mm à 8 points/mm
    expect(bmp.height / 8).toBe(30);
  });

  it('le bitmap n\'est pas entièrement blanc (du contenu est bien tracé)', async () => {
    const bmp = await renderPromoLabelBitmap(PRODUIT, SETTINGS);
    let hasBlack = false;
    for (let i = 0; i < bmp.data.length; i += 4) {
      // RGBA : un pixel noir a R=G=B≈0.
      if (bmp.data[i]! < 50 && bmp.data[i + 1]! < 50 && bmp.data[i + 2]! < 50) { hasBlack = true; break; }
    }
    expect(hasBlack).toBe(true);
  });
});
