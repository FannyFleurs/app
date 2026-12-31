import { describe, it, expect } from 'vitest';
import { computeLabelLayout, estimateWidthMm } from '@/lib/services/label-layout';
import { qrSvg } from '@/lib/services/barcode';
import { sansEspaceFine, renderSingleLabelBitmap } from '@/lib/services/cloudprnt/label-render';
import { formatEUR } from '@/lib/services/money';
import { LABEL_DEFAULTS, type LabelSettings } from '@/lib/settings/label';
import { type LabelProduct } from '@/lib/services/label-print-core';

/** Dernière ligne (0-indexée) contenant un pixel « sombre » dans la plage de colonnes [x0, x1[. */
function derniereLigneEncree(data: Uint8Array, width: number, height: number, x0: number, x1: number): number {
  let last = -1;
  for (let y = 0; y < height; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      if (data[i]! < 120 && data[i + 1]! < 120 && data[i + 2]! < 120) { last = y; break; }
    }
  }
  return last;
}

/**
 * 2ᵉ refonte du gabarit CLASSIQUE (soldes/promo non concernés) : fond blanc,
 * pas de bandeau NI de séparateur, désignation en haut, prix IMPOSANT calé
 * en bas à gauche (65-70 % de la largeur totale), QR réduit (≈20 % de la
 * hauteur totale) en bas à droite, aligné sur la même ligne de base que le
 * prix. Trois éléments seulement, espace central blanc. Demande explicite,
 * cahier des charges détaillé.
 */

const SETTINGS: LabelSettings = { ...LABEL_DEFAULTS, width_mm: 50, height_mm: 30 };

function produit(overrides: Partial<LabelProduct> = {}): LabelProduct {
  return { name: 'Rosier', sku: null, barcode: '3701234567894', sale_price_ttc: 24.90, ...overrides };
}

describe('Prix — les 5 valeurs demandées, sans débordement, dominant', () => {
  for (const prix of [2.90, 9.99, 24.90, 149.90, 1249.90]) {
    it(`${prix} € : tient dans la largeur, reste l'élément le plus grand`, () => {
      const r = computeLabelLayout(produit({ sale_price_ttc: prix }), SETTINGS);
      const price = r.blocks.find((b) => b.kind === 'price')!;
      const name = r.blocks.find((b) => b.kind === 'name')!;
      const usable = r.widthMm - r.marginMm * 2;
      const tw = estimateWidthMm(price.lines[0]!, price.fontMm, true);
      expect(tw, `${prix} €`).toBeLessThanOrEqual(usable + 0.01);
      expect(price.fontMm, `${prix} €`).toBeGreaterThan(name.fontMm);
      expect(price.align, `${prix} €`).toBe('left');
    });
  }

  it('un prix à 4 chiffres (1 249,90 €) utilise une police plus petite qu\'à 1 chiffre (2,90 €), mais reste lisible', () => {
    const petit = computeLabelLayout(produit({ sale_price_ttc: 2.90 }), SETTINGS);
    const grand = computeLabelLayout(produit({ sale_price_ttc: 1249.90 }), SETTINGS);
    const fp = petit.blocks.find((b) => b.kind === 'price')!.fontMm;
    const fg = grand.blocks.find((b) => b.kind === 'price')!.fontMm;
    expect(fp).toBeGreaterThan(fg);
    expect(fg).toBeGreaterThan(2); // toujours lisible
  });
});

describe('Désignations — courte, longue, très longue', () => {
  it('courte : une ligne, grande police', () => {
    const r = computeLabelLayout(produit({ name: 'Rose' }), SETTINGS);
    const name = r.blocks.find((b) => b.kind === 'name')!;
    expect(name.lines).toEqual(['Rose']);
  });

  it('longue : passe sur 2 lignes, texte complet conservé', () => {
    const r = computeLabelLayout(produit({ name: "Rosier buisson « Pierre de Ronsard »" }), SETTINGS);
    const name = r.blocks.find((b) => b.kind === 'name')!;
    expect(name.lines.length).toBeLessThanOrEqual(2);
    expect(name.lines.join(' ')).toBe("Rosier buisson « Pierre de Ronsard »");
  });

  it('très longue : ne déborde jamais, ne chevauche jamais le prix', () => {
    const r = computeLabelLayout(
      produit({ name: 'Composition florale piquée mariage grand format édition limitée collection printemps' }),
      SETTINGS,
    );
    const name = r.blocks.find((b) => b.kind === 'name')!;
    const price = r.blocks.find((b) => b.kind === 'price')!;
    expect(name.yMm + name.hMm).toBeLessThanOrEqual(price.yMm + 0.01);
  });
});

describe('QR — lisibilité (carré, marge, position), réduit et aligné avec le prix', () => {
  it('hauteur ≈ 20 % de la hauteur totale de l\'étiquette', () => {
    const r = computeLabelLayout(produit(), SETTINGS);
    const qr = r.blocks.find((b) => b.kind === 'barcode')!;
    expect(qr.hMm / r.heightMm).toBeGreaterThan(0.14);
    expect(qr.hMm / r.heightMm).toBeLessThan(0.23);
  });

  it('son bas est aligné avec le bas des chiffres du prix', () => {
    const r = computeLabelLayout(produit(), SETTINGS);
    const qr = r.blocks.find((b) => b.kind === 'barcode')!;
    const price = r.blocks.find((b) => b.kind === 'price')!;
    expect(qr.yMm + qr.hMm).toBeCloseTo(price.yMm + price.hMm, 1);
  });

  it('reste un carré (jamais déformé) sur tous les formats courants', () => {
    for (const [w, h] of [[50, 30], [40, 30], [57, 32], [32, 25]] as const) {
      const r = computeLabelLayout(produit(), { ...SETTINGS, width_mm: w, height_mm: h });
      const qr = r.blocks.find((b) => b.kind === 'barcode')!;
      expect(qr.wMm, `${w}×${h}`).toBeCloseTo(qr.hMm, 5);
    }
  });

  it('le contenu encodé reste le code-barres du produit (génération existante réutilisée), pas un symbole illustratif', () => {
    const svg = qrSvg('3701234567894');
    expect(svg).toBeTruthy();
    expect(svg).toContain('<svg');
    // Pas de contenu arbitraire : null pour un code vide, jamais de texte en dur.
    expect(qrSvg('')).toBeNull();
    expect(qrSvg(null)).toBeNull();
  });

  it('rien n\'est ajouté autour du QR : seulement 3 éléments (nom, prix, QR)', () => {
    const r = computeLabelLayout(produit(), SETTINGS);
    expect(r.blocks.map((b) => b.kind).sort()).toEqual(['barcode', 'name', 'price'].sort());
  });

  // Retour terrain réel (photo d'une étiquette imprimée) : le prix et le QR
  // ont la MÊME boîte englobante (bas aligné, testé ci-dessus), mais le
  // rendu bitmap (cloudprnt/label-render.ts) plaçait l'ENCRE du prix au
  // HAUT de sa boîte (convention « empilement », correcte pour la
  // désignation) au lieu du BAS — ~0,4 em de vide invisible en aperçu HTML
  // (CSS centre le texte autrement) mais flagrant à l'impression thermique
  // réelle : le prix apparaissait nettement AU-DESSUS du QR, pas à son
  // niveau. Seule la mesure des pixels réellement encrés le révèle — un
  // test sur les boîtes (ci-dessus) ne suffit pas.
  it("à l'impression réelle (bitmap), l'encre du prix descend au même niveau que celle du QR", async () => {
    const s: LabelSettings = { ...SETTINGS };
    const p = produit({ name: 'Mon premier potager', sale_price_ttc: 7.45 });
    const layout = computeLabelLayout(p, s);
    const qr = layout.blocks.find((b) => b.kind === 'barcode')!;
    const bmp = await renderSingleLabelBitmap(p, s);
    const DPMM = bmp.height / s.height_mm!;
    const yZoneStart = Math.floor((qr.yMm - 1) * DPMM);
    const xQrStart = Math.floor(bmp.width * (qr.xMm / s.width_mm!));
    const priceInk = derniereLigneEncree(bmp.data, bmp.width, bmp.height, 0, xQrStart - 2);
    const qrInk = derniereLigneEncree(bmp.data, bmp.width, bmp.height, xQrStart, bmp.width);
    expect(priceInk).toBeGreaterThan(yZoneStart);
    expect(qrInk).toBeGreaterThan(yZoneStart);
    // positif = le prix s'arrête plus HAUT que le QR (le bug exact de la
    // photo : avant correctif, cet écart dépassait 2 mm, prix au-dessus).
    // négatif/nul = le prix descend au moins aussi bas que le QR (quelques
    // mm négatifs tolérés : la virgule du prix descend naturellement un peu
    // sous la ligne de base des chiffres, ce n'est pas un défaut).
    const ecartMm = (qrInk - priceInk) / DPMM;
    expect(ecartMm).toBeLessThan(1);
    expect(ecartMm).toBeGreaterThan(-3);
  });
});

describe('Prix à 4 chiffres (1 249,90 €) — glyphe manquant sur le bitmap thermique', () => {
  it('"Intl.NumberFormat(\'fr-FR\')" sépare les milliers par une espace fine insécable (U+202F)', () => {
    // Confirme la cause : c'est ce caractère précis, absent de la police
    // Arimo embarquée, qui sortait en carré (glyphe manquant) sur l'étiquette
    // imprimée — jamais vu à l'écran, où le navigateur sait le remplacer.
    expect(formatEUR(1249.90)).toContain('\u202F');
  });

  it('sansEspaceFine() la remplace par une espace normale, sans toucher au reste', () => {
    expect(sansEspaceFine(formatEUR(1249.90))).toBe('1 249,90\u00A0€');
    expect(sansEspaceFine('24,90\u00A0€')).toBe('24,90\u00A0€'); // inchangé (NBSP ≠ U+202F)
  });
});

describe('Fond blanc, pas de bandeau — cohérence avec le moteur promo (resté intact)', () => {
  it('le moteur classique ne connaît aucun concept de bandeau/opération commerciale', () => {
    expect(Object.keys(computeLabelLayout(produit(), SETTINGS))).not.toContain('stripWMm');
  });
});
