import { describe, it, expect } from 'vitest';
import { computeLabelLayout, estimateWidthMm } from '@/lib/services/label-layout';
import { LABEL_DEFAULTS, LABEL_SIZE_PRESETS, mergeLabelDefaults, type LabelSettings } from '@/lib/settings/label';
import { type LabelProduct } from '@/lib/services/label-print-core';

/**
 * Mise en page des étiquettes — modèle CLASSIQUE (refonte, visuel de
 * référence à l'appui) : fond blanc, pas de bandeau ; désignation en haut,
 * centrée, auto-ajustée sur 2 lignes au plus ; prix DOMINANT, centré,
 * quasiment toute la largeur ; séparateur sous le prix ; QR carré en bas à
 * droite. Zones indicatives 20 % / 49 % / 31 % de la hauteur utile.
 *
 * Ces tests reprennent les défauts déjà constatés (nom tronqué, rendu
 * minuscule, débordement des bords) ET les proportions demandées. Ils
 * portent sur le moteur, seul endroit où ces décisions sont prises, et
 * valent donc pour les trois rendus qui le consomment (aperçu réglages,
 * repli HTML, bitmap thermique).
 */

const SHORT: LabelProduct = {
  name: 'Rose', sku: '231/13', barcode: '4002477692883', sale_price_ttc: 6.9,
};
const LONG: LabelProduct = {
  name: 'Cache-pot en céramique émaillée blanc cassé grand modèle',
  sku: '231/13', barcode: '4002477692883', sale_price_ttc: 6.9,
};

const settings = (over: Partial<LabelSettings> = {}): LabelSettings => ({
  ...LABEL_DEFAULTS, layout: { ...LABEL_DEFAULTS.layout }, ...over,
});

/** Bas du bloc, marge de sécurité comprise. */
const bottom = (b: { yMm: number; hMm: number }) => b.yMm + b.hMm;

describe('Composition — nom en haut, prix dominant au centre, QR en bas à droite', () => {
  it('place le nom tout en haut, le prix au-dessous, le QR en dernier', () => {
    const { blocks, marginMm } = computeLabelLayout(LONG, settings({ show_sku: true }));
    expect(blocks[0]!.kind).toBe('name');

    const name = blocks.find((b) => b.kind === 'name')!;
    const price = blocks.find((b) => b.kind === 'price')!;
    const qr = blocks.find((b) => b.kind === 'barcode')!;
    expect(name.yMm).toBeLessThan(price.yMm);
    expect(price.yMm).toBeLessThan(qr.yMm);
    // « En haut » veut dire contre la marge, pas « quelque part au-dessus ».
    expect(name.yMm).toBeCloseTo(marginMm, 5);
  });

  it('le prix est centré et occupe quasiment toute la largeur (pas de colonne partagée avec le QR)', () => {
    const { blocks, widthMm, marginMm } = computeLabelLayout(SHORT, settings());
    const price = blocks.find((b) => b.kind === 'price')!;
    const usable = widthMm - marginMm * 2;
    // Boîte pleine largeur : c'est l'ajustement de police (pas la boîte) qui
    // vise 85-90 % — voir le test dédié plus bas.
    expect(price.wMm).toBeCloseTo(usable, 5);
  });

  it('le QR est un carré positionné en bas à droite', () => {
    const { blocks, widthMm, marginMm } = computeLabelLayout(SHORT, settings());
    const qr = blocks.find((b) => b.kind === 'barcode')!;
    expect(qr.wMm).toBeCloseTo(qr.hMm, 5); // carré, jamais déformé
    expect(qr.xMm + qr.wMm).toBeCloseTo(widthMm - marginMm, 1);
  });

  it('un séparateur apparaît sous le prix, large d\'environ 94 % de l\'étiquette', () => {
    const { blocks, widthMm } = computeLabelLayout(SHORT, settings());
    const sep = blocks.find((b) => b.kind === 'separator')!;
    expect(sep).toBeTruthy();
    expect(sep.wMm / widthMm).toBeCloseTo(0.94, 2);
    const price = blocks.find((b) => b.kind === 'price')!;
    expect(sep.yMm).toBeGreaterThanOrEqual(bottom(price) - 0.01);
  });

  it('sans QR (réglage masqué), le séparateur reste : la composition ne s\'effondre pas', () => {
    const { blocks } = computeLabelLayout(SHORT, settings({ show_barcode: false }));
    expect(blocks.some((b) => b.kind === 'separator')).toBe(true);
    expect(blocks.some((b) => b.kind === 'barcode')).toBe(false);
  });

  it('sans QR, le prix NE grossit PAS (il occupait déjà toute la largeur)', () => {
    const avec = computeLabelLayout(SHORT, settings({ show_barcode: true }));
    const sans = computeLabelLayout(SHORT, settings({ show_barcode: false }));
    const p1 = avec.blocks.find((b) => b.kind === 'price')!;
    const p2 = sans.blocks.find((b) => b.kind === 'price')!;
    expect(p2.fontMm).toBeCloseTo(p1.fontMm, 1);
  });
});

describe('Prix — élément dominant, ajusté selon la largeur disponible', () => {
  it('occupe environ 85 à 90 % de la largeur disponible sur les formats courants', () => {
    for (const f of LABEL_SIZE_PRESETS) {
      const { blocks, widthMm, marginMm } = computeLabelLayout({ ...SHORT, sale_price_ttc: 24.90 }, settings({ width_mm: f.w, height_mm: f.h }));
      const price = blocks.find((b) => b.kind === 'price')!;
      const usable = widthMm - marginMm * 2;
      const textWidthMm = estimateWidthMm(price.lines[0]!, price.fontMm, true);
      expect.soft(textWidthMm / usable, `${f.w}×${f.h}`).toBeGreaterThan(0.80);
      expect.soft(textWidthMm / usable, `${f.w}×${f.h}`).toBeLessThanOrEqual(0.90 + 0.02);
    }
  });

  it('s\'adapte automatiquement : un prix à 4 chiffres prend une police plus petite qu\'à 1 chiffre', () => {
    const court = computeLabelLayout({ ...SHORT, sale_price_ttc: 7 }, settings()); // 7,00 €
    const long = computeLabelLayout({ ...SHORT, sale_price_ttc: 1249.9 }, settings()); // 1 249,90 €
    const fc = court.blocks.find((b) => b.kind === 'price')!.fontMm;
    const fl = long.blocks.find((b) => b.kind === 'price')!.fontMm;
    expect(fc).toBeGreaterThan(fl);
  });

  it('jamais de débordement, quel que soit le prix testé', () => {
    for (const prix of [2.90, 9.99, 24.90, 149.90, 1249.90]) {
      const { blocks, widthMm, marginMm } = computeLabelLayout({ ...SHORT, sale_price_ttc: prix }, settings());
      const price = blocks.find((b) => b.kind === 'price')!;
      const usable = widthMm - marginMm * 2;
      const textWidthMm = estimateWidthMm(price.lines[0]!, price.fontMm, true);
      expect(textWidthMm, `${prix} €`).toBeLessThanOrEqual(usable + 0.01);
    }
  });

  it('décimales et symbole € au format français, même taille que les chiffres', () => {
    const { blocks } = computeLabelLayout({ ...SHORT, sale_price_ttc: 24.90 }, settings());
    const price = blocks.find((b) => b.kind === 'price')!;
    expect(price.lines[0]).toBe('24,90\u00A0€');
  });
});

describe('Nom long', () => {
  it('passe à la ligne au lieu d\'être tronqué (2 lignes au plus)', () => {
    const { blocks } = computeLabelLayout(LONG, settings());
    const name = blocks.find((b) => b.kind === 'name')!;
    expect(name.lines.length).toBeGreaterThan(1);
    expect(name.lines.length).toBeLessThanOrEqual(2);
  });

  it('nom très long : jamais de troncature « … », la police rétrécit plutôt', () => {
    const treslong: LabelProduct = {
      ...SHORT,
      name: 'Composition florale piquée mariage grand format édition limitée collection printemps',
    };
    const { blocks } = computeLabelLayout(treslong, settings());
    const name = blocks.find((b) => b.kind === 'name')!;
    // Le plancher de police peut forcer une coupure sur un nom extrême, mais
    // jamais pour un nom de longueur réaliste comme celui-ci.
    expect(name.lines.join('')).not.toContain('…');
  });

  it('coupe un mot unique plus large que l\'étiquette', () => {
    const p = { ...SHORT, name: 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJ' };
    const { blocks, widthMm, marginMm } = computeLabelLayout(p, settings());
    const name = blocks.find((b) => b.kind === 'name')!;
    const usable = widthMm - marginMm * 2;
    for (const line of name.lines) {
      expect(estimateWidthMm(line, name.fontMm, true)).toBeLessThanOrEqual(usable + 0.01);
    }
  });

  it('garde une seule ligne pour un nom court', () => {
    const { blocks } = computeLabelLayout(SHORT, settings());
    expect(blocks.find((b) => b.kind === 'name')!.lines).toEqual(['Rose']);
  });
});

describe('Adaptation au format', () => {
  it('le prix grandit avec l\'étiquette, sans jamais devenir illisible', () => {
    const petite = computeLabelLayout(SHORT, settings({ width_mm: 32, height_mm: 25 }));
    const grande = computeLabelLayout(SHORT, settings({ width_mm: 57, height_mm: 32 }));
    const prix = (r: typeof petite) => r.blocks.find((b) => b.kind === 'price')!.fontMm;
    expect(prix(grande)).toBeGreaterThan(prix(petite));
    expect(prix(petite)).toBeGreaterThan(2);
  });
});

describe('Tenue dans les bords', () => {
  const PRODUITS = [SHORT, LONG, { ...LONG, name: 'A' }, { ...SHORT, barcode: null }];

  it('garde tout le contenu à l\'intérieur des marges, pour tous les formats', () => {
    for (const f of LABEL_SIZE_PRESETS) {
      for (const p of PRODUITS) {
        for (const sku of [false, true]) {
          const r = computeLabelLayout(p, settings({ width_mm: f.w, height_mm: f.h, show_sku: sku }));
          // Le séparateur (94 % de la largeur TOTALE, demande explicite) déborde
          // volontairement un peu plus que la marge de contenu sur les tout
          // petits formats — ce n'est pas du contenu, juste un trait.
          for (const b of r.blocks.filter((b) => b.kind !== 'separator')) {
            const nom = `${f.w}×${f.h} ${b.kind}`;
            expect.soft(b.xMm, nom).toBeGreaterThanOrEqual(r.marginMm - 0.01);
            expect.soft(b.xMm + b.wMm, nom).toBeLessThanOrEqual(r.widthMm - r.marginMm + 0.01);
            expect.soft(b.yMm, nom).toBeGreaterThanOrEqual(r.marginMm - 0.01);
            expect.soft(bottom(b), nom).toBeLessThanOrEqual(r.heightMm - r.marginBottomMm + 0.01);
          }
        }
      }
    }
  });

  it('réserve une marge de sécurité, plus large en bas', () => {
    for (const f of LABEL_SIZE_PRESETS) {
      const r = computeLabelLayout(LONG, settings({ width_mm: f.w, height_mm: f.h }));
      expect(r.marginMm).toBeGreaterThanOrEqual(1.2);
      expect(r.marginBottomMm).toBeGreaterThanOrEqual(3);
      expect(r.marginBottomMm).toBeGreaterThan(r.marginMm);
    }
  });

  it('ne superpose jamais deux blocs (aire commune nulle), y compris nom + référence + remise', () => {
    const remisé: LabelProduct = { ...LONG, discount_type: 'percent', discount_value: 10 };
    const EPS = 0.01;
    for (const f of LABEL_SIZE_PRESETS) {
      for (const p of [SHORT, LONG, remisé]) {
        for (const sku of [false, true]) {
          const r = computeLabelLayout(p, settings({ width_mm: f.w, height_mm: f.h, show_sku: sku }));
          const rects = r.blocks
            .filter((b) => b.kind !== 'separator') // trait fin, épaisseur nulle en mm — pas un bloc de contenu
            .map((b) => ({ kind: b.kind, x0: b.xMm, x1: b.xMm + b.wMm, y0: b.yMm, y1: b.yMm + b.hMm }));
          for (let i = 0; i < rects.length; i++) {
            for (let j = i + 1; j < rects.length; j++) {
              const a = rects[i]!, b = rects[j]!;
              const chevX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
              const chevY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
              const superposé = chevX > EPS && chevY > EPS;
              expect.soft(superposé, `${f.w}×${f.h} sku=${sku} ${a.kind}∩${b.kind}`).toBe(false);
            }
          }
        }
      }
    }
  });
});

describe('Prix remisé', () => {
  it('affiche l\'ancien prix barré au-dessus du nouveau', () => {
    const p: LabelProduct = { ...SHORT, discount_type: 'percent', discount_value: 20 };
    const { blocks } = computeLabelLayout(p, settings());
    const ancien = blocks.find((b) => b.kind === 'price-old')!;
    const nouveau = blocks.find((b) => b.kind === 'price')!;
    expect(ancien.strike).toBe(true);
    expect(ancien.yMm).toBeLessThan(nouveau.yMm);
    expect(ancien.lines[0]).toContain('6,90');
    expect(nouveau.lines[0]).toContain('5,52');
    expect(nouveau.fontMm).toBeGreaterThan(ancien.fontMm);
  });

  it('ignore la remise quand le réglage la masque', () => {
    const p: LabelProduct = { ...SHORT, discount_type: 'percent', discount_value: 20 };
    const { blocks } = computeLabelLayout(p, settings({ show_discount: false }));
    expect(blocks.some((b) => b.kind === 'price-old')).toBe(false);
    expect(blocks.find((b) => b.kind === 'price')!.lines[0]).toContain('6,90');
  });
});

describe('Calage de l\'imprimante', () => {
  it("ne s'applique pas tant que l'appelant ne le demande pas", () => {
    const sans = computeLabelLayout(SHORT, settings({ print_offset_y_mm: -5 }));
    const neutre = computeLabelLayout(SHORT, settings({ print_offset_y_mm: 0 }));
    expect(sans.blocks.map((b) => b.yMm)).toEqual(neutre.blocks.map((b) => b.yMm));
  });

  it('remonte le contenu sans jamais le faire sortir de l\'étiquette', () => {
    const neutre = computeLabelLayout(SHORT, settings({ width_mm: 50, height_mm: 50 }));
    const remonte = computeLabelLayout(SHORT, settings({ width_mm: 50, height_mm: 50 }), -5);

    expect(remonte.marginMm).toBeLessThan(neutre.marginMm);
    expect(remonte.marginBottomMm).toBeGreaterThan(neutre.marginBottomMm);
    for (const b of remonte.blocks) {
      expect.soft(b.yMm).toBeGreaterThanOrEqual(0);
      expect.soft(b.yMm + b.hMm).toBeLessThanOrEqual(50);
    }
    const dernier = (r: typeof neutre) => Math.max(...r.blocks.map((b) => b.yMm + b.hMm));
    expect(dernier(neutre) - dernier(remonte)).toBeGreaterThan(3.5);
  });

  it('borne le calage à une valeur qui reste une compensation', () => {
    expect(mergeLabelDefaults({ print_offset_y_mm: -80 }).print_offset_y_mm).toBe(-15);
    expect(mergeLabelDefaults({ print_offset_y_mm: 80 }).print_offset_y_mm).toBe(15);
    expect(mergeLabelDefaults({}).print_offset_y_mm).toBe(0);
    expect(mergeLabelDefaults({ print_offset_y_mm: NaN }).print_offset_y_mm).toBe(0);
  });
});

describe('Marge haute', () => {
  it('reste serrée pour laisser la place au contenu', () => {
    for (const f of LABEL_SIZE_PRESETS) {
      const r = computeLabelLayout(SHORT, settings({ width_mm: f.w, height_mm: f.h }));
      expect.soft(r.marginMm, `${f.w}×${f.h}`).toBeLessThanOrEqual(2);
    }
  });
});
