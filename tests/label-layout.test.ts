import { describe, it, expect } from 'vitest';
import { computeLabelLayout, estimateWidthMm } from '@/lib/services/label-layout';
import { LABEL_DEFAULTS, LABEL_SIZE_PRESETS, mergeLabelDefaults, type LabelSettings } from '@/lib/settings/label';
import { type LabelProduct } from '@/lib/services/label-print-core';

/**
 * Mise en page des étiquettes — modèle CLASSIQUE (2ᵉ refonte, cahier des
 * charges détaillé) : fond blanc, pas de bandeau NI de séparateur ;
 * désignation en haut, centrée, auto-ajustée sur 2 lignes au plus ; prix
 * IMPOSANT, calé en bas à GAUCHE (65-70 % de la largeur TOTALE) ; QR réduit
 * (≈20 % de la hauteur totale) en bas à droite, aligné sur la même ligne de
 * base que le prix. Espace central blanc — seulement 3 éléments.
 *
 * Ces tests reprennent les défauts déjà constatés (nom tronqué, rendu
 * minuscule, débordement des bords) ET les proportions/positions demandées.
 * Ils portent sur le moteur, seul endroit où ces décisions sont prises, et
 * valent donc pour les trois rendus qui le consomment.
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

describe('Composition — nom en haut, prix en bas à gauche, QR réduit en bas à droite', () => {
  it('place le nom tout en haut ; prix et QR restent sous lui', () => {
    const { blocks, marginMm } = computeLabelLayout(LONG, settings({ show_sku: true }));
    expect(blocks[0]!.kind).toBe('name');

    const name = blocks.find((b) => b.kind === 'name')!;
    const price = blocks.find((b) => b.kind === 'price')!;
    const qr = blocks.find((b) => b.kind === 'barcode')!;
    expect(bottom(name)).toBeLessThanOrEqual(price.yMm + 0.01);
    expect(bottom(name)).toBeLessThanOrEqual(qr.yMm + 0.01);
    expect(name.yMm).toBeCloseTo(marginMm, 5);
  });

  it('le prix est aligné à GAUCHE (pas centré), dans le coin inférieur gauche', () => {
    const { blocks, marginMm, heightMm, marginBottomMm } = computeLabelLayout(SHORT, settings());
    const price = blocks.find((b) => b.kind === 'price')!;
    expect(price.align).toBe('left');
    expect(price.xMm).toBeCloseTo(marginMm, 5);
    // Calé sur le bas (même ligne de base que le QR).
    expect(bottom(price)).toBeCloseTo(heightMm - marginBottomMm, 1);
  });

  it('le prix occupe environ 65 à 70 % de la largeur TOTALE de l\'étiquette', () => {
    for (const f of LABEL_SIZE_PRESETS) {
      const { blocks, widthMm } = computeLabelLayout({ ...SHORT, sale_price_ttc: 24.90 }, settings({ width_mm: f.w, height_mm: f.h }));
      const price = blocks.find((b) => b.kind === 'price')!;
      const tw = estimateWidthMm(price.lines[0]!, price.fontMm, true);
      expect.soft(tw / widthMm, `${f.w}×${f.h}`).toBeGreaterThan(0.60);
      expect.soft(tw / widthMm, `${f.w}×${f.h}`).toBeLessThanOrEqual(0.70 + 0.02);
    }
  });

  it('le QR est un carré en bas à droite, aligné sur la même ligne de base que le prix', () => {
    const { blocks, widthMm, marginMm } = computeLabelLayout(SHORT, settings());
    const qr = blocks.find((b) => b.kind === 'barcode')!;
    const price = blocks.find((b) => b.kind === 'price')!;
    expect(qr.wMm).toBeCloseTo(qr.hMm, 5); // carré, jamais déformé
    expect(qr.xMm + qr.wMm).toBeCloseTo(widthMm - marginMm, 1);
    expect(bottom(qr)).toBeCloseTo(bottom(price), 1);
  });

  it('le QR fait environ 20 % de la hauteur totale de l\'étiquette', () => {
    for (const f of LABEL_SIZE_PRESETS) {
      const { blocks, heightMm } = computeLabelLayout(SHORT, settings({ width_mm: f.w, height_mm: f.h }));
      const qr = blocks.find((b) => b.kind === 'barcode')!;
      expect.soft(qr.hMm / heightMm, `${f.w}×${f.h}`).toBeGreaterThan(0.14);
      expect.soft(qr.hMm / heightMm, `${f.w}×${f.h}`).toBeLessThan(0.23);
    }
  });

  it('aucun séparateur : seulement 3 éléments (nom, prix, QR), l\'espace central reste blanc', () => {
    const { blocks } = computeLabelLayout(SHORT, settings());
    expect(blocks.map((b) => b.kind).sort()).toEqual(['barcode', 'name', 'price'].sort());
  });

  it('sans QR (réglage masqué), le prix garde sa largeur visée — il n\'a jamais partagé l\'espace avec lui', () => {
    const avec = computeLabelLayout(SHORT, settings({ show_barcode: true }));
    const sans = computeLabelLayout(SHORT, settings({ show_barcode: false }));
    const p1 = avec.blocks.find((b) => b.kind === 'price')!;
    const p2 = sans.blocks.find((b) => b.kind === 'price')!;
    expect(p2.fontMm).toBeCloseTo(p1.fontMm, 1);
  });
});

describe('Prix — élément dominant, ajusté selon la longueur, sans débordement', () => {
  it('s\'adapte automatiquement : un prix à 4 chiffres prend une police plus petite qu\'à 1 chiffre', () => {
    const court = computeLabelLayout({ ...SHORT, sale_price_ttc: 7 }, settings());
    const long = computeLabelLayout({ ...SHORT, sale_price_ttc: 1249.9 }, settings());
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
          for (const b of r.blocks) {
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
          const rects = r.blocks.map((b) => ({ kind: b.kind, x0: b.xMm, x1: b.xMm + b.wMm, y0: b.yMm, y1: b.yMm + b.hMm }));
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
  it('affiche l\'ancien prix barré au-dessus du nouveau, aligné à gauche lui aussi', () => {
    const p: LabelProduct = { ...SHORT, discount_type: 'percent', discount_value: 20 };
    const { blocks } = computeLabelLayout(p, settings());
    const ancien = blocks.find((b) => b.kind === 'price-old')!;
    const nouveau = blocks.find((b) => b.kind === 'price')!;
    expect(ancien.strike).toBe(true);
    expect(ancien.align).toBe('left');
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

describe('Calage de l\'imprimante — borné, pour ne pas dévorer la marge basse du nouveau dessin', () => {
  // Retour terrain réel : l'étiquette imprimée ne correspondait pas à
  // l'aperçu — le prix flottait loin du bord bas, laissant un grand vide EN
  // DESSOUS de lui. Cause : un calage (print_offset_y_mm, réglé pour
  // l'ancien dessin, prix centré dans une bande généreuse) se traduit en
  // grossissement de la marge basse — et le nouveau dessin ancre le prix et
  // le QR DIRECTEMENT dessus. Sur une étiquette courte (23 mm imprimable),
  // la même valeur de calage pouvait avaler plus de la moitié de la hauteur.
  it('un gros calage négatif ne fait plus flotter le prix loin du bord bas', () => {
    const base = computeLabelLayout(SHORT, settings({ height_mm: 23 }), 0);
    const calé = computeLabelLayout(SHORT, settings({ height_mm: 23 }), -15); // valeur max autorisée
    const priceBase = base.blocks.find((b) => b.kind === 'price')!;
    const priceCalé = calé.blocks.find((b) => b.kind === 'price')!;
    const gapBase = 23 - bottom(priceBase);
    const gapCalé = 23 - bottom(priceCalé);
    // Avant correctif : ce gap dépassait 18 mm sur une étiquette de 23 mm
    // (plus des 3/4 de la hauteur). Il reste désormais dans une fourchette
    // raisonnable, quelle que soit l'ampleur du calage stocké.
    expect(gapCalé).toBeLessThan(10);
    expect(gapCalé).toBeGreaterThanOrEqual(gapBase); // le calage reste un ajustement, pas un recul
  });

  it('le QR reste aligné avec le prix même avec un calage important', () => {
    const r = computeLabelLayout(SHORT, settings({ height_mm: 23 }), -15);
    const price = r.blocks.find((b) => b.kind === 'price')!;
    const qr = r.blocks.find((b) => b.kind === 'barcode')!;
    expect(bottom(qr)).toBeCloseTo(bottom(price), 1);
  });

  it('un calage modeste (usage réel probable) reste pratiquement sans effet visible sur le vide sous le prix', () => {
    for (const f of LABEL_SIZE_PRESETS) {
      const base = computeLabelLayout(SHORT, settings({ width_mm: f.w, height_mm: f.h }), 0);
      const calé = computeLabelLayout(SHORT, settings({ width_mm: f.w, height_mm: f.h }), -2);
      const gapBase = f.h - bottom(base.blocks.find((b) => b.kind === 'price')!);
      const gapCalé = f.h - bottom(calé.blocks.find((b) => b.kind === 'price')!);
      expect.soft(gapCalé - gapBase, `${f.w}×${f.h}`).toBeLessThan(2.1);
    }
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
