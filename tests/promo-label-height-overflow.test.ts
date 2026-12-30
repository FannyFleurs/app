import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { computePromoLabelLayout, type PromoLabelProduct, type PromoLabelSettings } from '@/lib/services/promo-label-print';

/**
 * En production, l'étiquette débordait sur la suivante : le gabarit
 * supposait 30 mm de haut partout, alors que le rouleau à marque noire en
 * service n'imprime réellement que 23 mm (PRINTABLE_HEIGHT_MM, pas du tout
 * son pas de 25 mm) — un format plus haut que le pas déborde forcément sur
 * l'étiquette suivante avant même le prochain repère.
 *
 * Corrigé : tout se resserre proportionnellement à la hauteur RÉELLEMENT
 * demandée (vScale), et le serveur CloudPRNT impose désormais la hauteur
 * imprimable réelle au lieu de faire confiance à ce qu'envoie le poste.
 */
const PRODUIT: PromoLabelProduct = {
  name: "Rosier buisson « Pierre de Ronsard »", barcode: '3701234567894', sale_price_ttc: 24.90, discountPct: 30,
};

function totalContentHeight(l: ReturnType<typeof computePromoLabelLayout>): number {
  const nameH = l.nameTopMm + l.nameLines.length * l.nameFontMm * 1.15;
  const tagBoxH = l.tagFontMm * 1.15 + l.tagFontMm * 0.6;
  const priceH = l.priceTopMm + tagBoxH + 0.5 + l.oldFontMm * 1.15 + 0.5 + l.newFontMm * 1.15;
  return Math.max(nameH, priceH);
}

describe('computePromoLabelLayout — tient dans la hauteur réellement demandée', () => {
  it('à 30 mm (gabarit de référence), le contenu tient confortablement', () => {
    const s: PromoLabelSettings = { widthMm: 50, heightMm: 30, opName: 'SOLDES', dateLabel: 'Du 01/07 au 31/08', codeKind: 'qr' };
    const l = computePromoLabelLayout(PRODUIT, s);
    expect(totalContentHeight(l)).toBeLessThan(30);
  });

  it('à 23 mm (hauteur imprimable réelle du rouleau à marque noire), le contenu tient AUSSI — ne déborde plus sur l\'étiquette suivante', () => {
    const s: PromoLabelSettings = { widthMm: 50, heightMm: 23, opName: 'SOLDES', dateLabel: 'Du 01/07 au 31/08', codeKind: 'qr' };
    const l = computePromoLabelLayout(PRODUIT, s);
    expect(totalContentHeight(l)).toBeLessThan(23);
  });

  it('un nom d\'opération plus long (DÉSTOCKAGE) tient aussi dans le bandeau à 23 mm', () => {
    const s: PromoLabelSettings = { widthMm: 50, heightMm: 23, opName: 'DÉSTOCKAGE', dateLabel: 'Du 01/09 au 15/09', codeKind: 'qr' };
    const l = computePromoLabelLayout(PRODUIT, s);
    // Largeur du texte pivoté (donc sa hauteur occupée dans le bandeau) : estimation
    // grossière cohérente avec estimateWidthMm (10 caractères, gras).
    const approxTextHeightMm = 'DÉSTOCKAGE'.length * 0.6 * l.opFontMm * 1.04;
    expect(approxTextHeightMm).toBeLessThan(23 - 2);
  });

  it('date et remise plus lisibles qu\'avant (retour utilisateur : « trop petit »)', () => {
    const s: PromoLabelSettings = { widthMm: 50, heightMm: 30, opName: 'SOLDES', dateLabel: 'x', codeKind: 'qr' };
    const l = computePromoLabelLayout(PRODUIT, s);
    expect(l.dateFontMm).toBeGreaterThan(1.3); // ancienne valeur
    expect(l.tagFontMm).toBeGreaterThan(1.9); // ancienne valeur
  });
});

describe('Le serveur CloudPRNT impose la hauteur imprimable réelle, jamais celle du client', () => {
  const src = readFileSync('app/api/cloudprnt/print-promo-labels/route.ts', 'utf8');

  it('lit les réglages étiquettes de l\'organisation (largeur réelle)', () => {
    expect(src).toMatch(/LABEL_KEY/);
    expect(src).toMatch(/mergeLabelDefaults/);
  });

  it('force heightMm à PRINTABLE_HEIGHT_MM, ignore parsed.data.settings.heightMm', () => {
    expect(src).toMatch(/heightMm:\s*PRINTABLE_HEIGHT_MM/);
  });

  it('le schéma n\'accepte plus widthMm/heightMm du client pour ce réglage', () => {
    const schemaIdx = src.indexOf('const schema = z.object');
    const schemaEnd = src.indexOf('});', schemaIdx);
    const schemaSrc = src.slice(schemaIdx, schemaEnd);
    expect(schemaSrc).not.toMatch(/widthMm/);
    expect(schemaSrc).not.toMatch(/heightMm/);
  });
});
