import QRCode from 'qrcode';
import { barcodeSvg } from './barcode';
import { estimateWidthMm, wrap } from './label-layout';
import { formatEUR } from './money';

/**
 * Étiquette d'opération commerciale (soldes, déstockage…) : gabarit FIXE,
 * distinct du moteur générique (label-print.ts/label-layout.ts) utilisé par
 * la page Étiquettes classique — ne touche à rien de cette dernière.
 *
 * Disposition (maquette validée) : bandeau vertical 1 cm à gauche (nom de
 * l'opération + date, l'un à côté de l'autre, tous deux pivotés) ; article en
 * haut ; prix au centre (taux, prix barré, prix soldé) ; QR ou EAN en bas à
 * droite.
 *
 * La MISE EN PAGE (computePromoLabelLayout) est calculée une seule fois et
 * consommée par DEUX rendus : le HTML ci-dessous (aperçu page + repli
 * navigateur) et le bitmap CloudPRNT (cloudprnt/promo-label-render.ts, pour
 * les imprimantes CloudPRNT — la plupart des boutiques n'ont PAS de repli
 * navigateur fonctionnel sur ces postes). Même mise en page des deux côtés,
 * par construction plutôt que par vigilance.
 */

export interface PromoLabelProduct {
  name: string;
  barcode: string | null;
  sale_price_ttc: number;
  /** Taux de remise de CETTE ligne (%), pas un objet discount_type/value : la
   *  page règle le taux article par article, toujours en pourcentage. */
  discountPct: number;
}

export interface PromoLabelSettings {
  /** Dimensions de l'étiquette en millimètres (50 × 30 par défaut). */
  widthMm: number;
  heightMm: number;
  /** Mot affiché dans le bandeau (ex. SOLDES, DÉSTOCKAGE) — saisi sur la page. */
  opName: string;
  /** Période déjà formatée pour affichage (ex. « Du 01/07 au 31/08 »). */
  dateLabel: string;
  codeKind: 'qr' | 'ean13';
}

export const PROMO_LABEL_DEFAULTS: Omit<PromoLabelSettings, 'opName' | 'dateLabel'> = {
  widthMm: 50,
  heightMm: 30,
  codeKind: 'qr',
};

export interface PromoLabelLayout {
  widthMm: number; heightMm: number;
  stripWMm: number;
  opNameXMm: number; dateXMm: number; centerYMm: number; opFontMm: number; dateFontMm: number;
  mainLeftMm: number; mainWMm: number;
  nameTopMm: number; nameFontMm: number; nameLines: string[];
  oldPriceTopMm: number; oldFontMm: number; oldText: string;
  newPriceTopMm: number; newFontMm: number; newText: string;
  /** Bas de la partie principale : taux de remise (gauche) + code (droite), alignés. */
  bottomRowTopMm: number; bottomRowHMm: number;
  tagFontMm: number; tagText: string;
  codeKind: 'qr' | 'ean13'; barcode: string | null;
  codeRightMm: number; codeWMm: number; codeHMm: number;
}

function discountedPrice(p: PromoLabelProduct): number {
  const raw = p.sale_price_ttc * (1 - p.discountPct / 100);
  return Math.round(Math.max(0, raw) * 100) / 100;
}

function truncateToWidth(text: string, fontMm: number, maxWidthMm: number): string {
  let cut = '';
  for (const ch of text) {
    if (estimateWidthMm(`${cut}${ch}…`, fontMm, true) > maxWidthMm) break;
    cut += ch;
  }
  return cut ? `${cut}…` : text;
}

/**
 * Calcule la mise en page, en millimètres — ne dessine rien.
 *
 * Gabarit « Soldes » (maquette de référence) : bandeau NOIR texte BLANC,
 * SOLDES et dates ajustés pour occuper quasiment toute la hauteur
 * disponible ; désignation en haut ; prix barré au-dessus du prix remisé,
 * ce dernier étant l'élément dominant (ajusté automatiquement en largeur
 * ET en hauteur selon le nombre de chiffres) ; en bas de la partie
 * principale, le taux de remise (encadré noir) à gauche et le code à
 * droite, alignés sur la même ligne.
 */
export function computePromoLabelLayout(p: PromoLabelProduct, s: PromoLabelSettings): PromoLabelLayout {
  const W = s.widthMm, H = s.heightMm;
  // 1 cm par défaut, jamais plus de 30 % de la largeur sur un petit format.
  const stripWMm = Math.min(W * 0.3, 10);
  const insetRight = 1.2;
  const mainLeftMm = stripWMm + 1.5;
  const mainWMm = W - mainLeftMm - insetRight;

  // Le gabarit est pensé pour une hauteur de 30 mm ; sur un format plus
  // court (ex. 23 mm imprimable sur un rouleau à marque noire au pas de
  // 25 mm), tout se resserre proportionnellement plutôt que de déborder sur
  // l'étiquette suivante — un débordement qui s'est produit en vrai faute de
  // lire la hauteur réellement imprimable du rouleau en service.
  const vScale = Math.min(1, H / 30);

  // Bandeau : SOLDES et dates ajustés pour occuper QUASIMENT TOUTE LA
  // HAUTEUR — pas une taille fixe : un nom d'opération plus long
  // (DÉSTOCKAGE) que SOLDES, ou une étiquette plus courte, réduit
  // automatiquement la police plutôt que de déborder.
  const marginStripMm = 0.8 * vScale;
  const opFontCap = Math.min(9, stripWMm * 0.62) * vScale;
  let opFontMm = opFontCap;
  while (opFontMm > 1.6 && estimateWidthMm(s.opName.toUpperCase(), opFontMm, true) > H - marginStripMm * 2) {
    opFontMm = Math.round((opFontMm - 0.1) * 10) / 10;
  }
  const dateFontCap = Math.min(4, stripWMm * 0.34) * vScale;
  let dateFontMm = dateFontCap;
  while (dateFontMm > 1.1 && estimateWidthMm(s.dateLabel, dateFontMm, false) > H - marginStripMm * 2) {
    dateFontMm = Math.round((dateFontMm - 0.1) * 10) / 10;
  }

  // Désignation : en haut, centrée, grasse — l'espace qu'elle occupe
  // RÉELLEMENT (1 ou 2 lignes) détermine où commence le prix juste en
  // dessous, pour ne jamais gâcher de place sur une désignation courte.
  const nameFontMm = 2.3 * vScale;
  const nameTopMm = 1.0 * vScale;
  const nameLines = wrap(p.name, nameFontMm, true, mainWMm, 2) ?? [truncateToWidth(p.name, nameFontMm, mainWMm)];
  const gapMm = 0.3 * vScale;

  // Bas de la partie principale : remise (gauche) + code (droite), sur la
  // même ligne — hauteur de référence = celle du QR, pour une marge de
  // lisibilité constante autour du code quel que soit le code choisi.
  const bottomRowHMm = 7.5 * vScale;
  const marginBottomMm = 0.8 * vScale;
  const bottomRowTopMm = H - marginBottomMm - bottomRowHMm;
  const tagFontMm = bottomRowHMm / 1.75;

  // Prix barré : juste sous la désignation, nettement agrandi (secondaire
  // au prix remisé, qui reste l'élément dominant de l'étiquette).
  const oldFontMm = 2.4 * vScale;
  const oldPriceTopMm = nameTopMm + nameLines.length * nameFontMm * 1.15 + gapMm;

  // Prix remisé : l'ÉLÉMENT DOMINANT — ajusté d'abord pour occuper quasiment
  // toute la LARGEUR disponible (donc automatiquement plus petit pour un
  // prix à 3 chiffres qu'à 1 chiffre), plafonné par la hauteur qui reste
  // avant la ligne du bas, pour ne jamais chevaucher.
  const newPriceTopMm = oldPriceTopMm + oldFontMm * 1.15 + gapMm;
  const newPriceMaxWidthMm = mainWMm * 0.96;
  const newPriceMaxHeightMm = Math.max(2, bottomRowTopMm - newPriceTopMm - gapMm);

  const solde = discountedPrice(p);
  const newText = formatEUR(solde);
  const newTextEm = estimateWidthMm(newText, 1, true);
  const newFontMm = Math.min(newPriceMaxWidthMm / newTextEm, newPriceMaxHeightMm / 1.15);

  const codeWMm = (s.codeKind === 'ean13' ? 11 : 7.5) * vScale;
  const codeHMm = (s.codeKind === 'ean13' ? 3.6 : 7.5) * vScale;

  return {
    widthMm: W, heightMm: H, stripWMm,
    opNameXMm: stripWMm * 0.35, dateXMm: stripWMm * 0.72, centerYMm: H / 2, opFontMm, dateFontMm,
    mainLeftMm, mainWMm,
    nameTopMm, nameFontMm, nameLines,
    oldPriceTopMm, oldFontMm, oldText: formatEUR(p.sale_price_ttc),
    newPriceTopMm, newFontMm, newText,
    bottomRowTopMm, bottomRowHMm,
    tagFontMm, tagText: `−${Math.round(p.discountPct)}%`,
    codeKind: s.codeKind, barcode: p.barcode,
    codeRightMm: insetRight * vScale, codeWMm, codeHMm,
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Pivote un bloc de texte (lecture bas → haut) centré sur (xMm, yMm). */
function verticalTextHtml(text: string, xMm: number, yMm: number, fontMm: number, bold: boolean, color: string): string {
  const style = [
    `position:absolute`, `left:${xMm}mm`, `top:${yMm}mm`,
    `transform:translate(-50%,-50%) rotate(-90deg)`, `white-space:nowrap`,
    `font-size:${fontMm}mm`, bold ? 'font-weight:700' : 'font-weight:400', `color:${color}`,
  ].join(';');
  return `<div style="${style}">${escapeHtml(text)}</div>`;
}

async function codeHtml(l: PromoLabelLayout): Promise<string> {
  if (!l.barcode) return '';
  // Bas-aligné dans la ligne du bas, pour s'aligner avec l'encadré de remise.
  const topMm = l.bottomRowTopMm + (l.bottomRowHMm - l.codeHMm);
  if (l.codeKind === 'ean13') {
    const svg = barcodeSvg(l.barcode, { module: 2, height: 30 });
    if (!svg) return '';
    const sized = svg.replace('<svg', '<svg preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block"');
    return `<div style="position:absolute;right:${l.codeRightMm}mm;top:${topMm}mm;width:${l.codeWMm}mm;height:${l.codeHMm}mm">${sized}</div>`;
  }
  let svg: string;
  try {
    svg = await QRCode.toString(l.barcode, { type: 'svg', margin: 0 });
  } catch {
    return '';
  }
  const sized = svg.replace('<svg', '<svg preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block"');
  return `<div style="position:absolute;right:${l.codeRightMm}mm;top:${topMm}mm;width:${l.codeWMm}mm;height:${l.codeHMm}mm">${sized}</div>`;
}

export async function promoLabelHtml(p: PromoLabelProduct, s: PromoLabelSettings): Promise<string> {
  const l = computePromoLabelLayout(p, s);

  const strip = [
    `<div style="position:absolute;left:0;top:0;width:${l.stripWMm}mm;height:${l.heightMm}mm;background:#000"></div>`,
    verticalTextHtml(s.opName.toUpperCase(), l.opNameXMm, l.centerYMm, l.opFontMm, true, '#fff'),
    verticalTextHtml(s.dateLabel, l.dateXMm, l.centerYMm, l.dateFontMm, false, '#fff'),
  ].join('');

  const name = `<div style="position:absolute;left:${l.mainLeftMm}mm;top:${l.nameTopMm}mm;width:${l.mainWMm}mm;text-align:center;font-size:${l.nameFontMm}mm;font-weight:700;line-height:1.15;color:#000">${
    l.nameLines.map((line) => `<div>${escapeHtml(line)}</div>`).join('')
  }</div>`;

  // Prix barré au-dessus du prix remisé — ce dernier est l'élément dominant
  // de l'étiquette (ajusté en largeur ET hauteur dans computePromoLabelLayout).
  const oldPrice = `<div style="position:absolute;left:${l.mainLeftMm}mm;top:${l.oldPriceTopMm}mm;width:${l.mainWMm}mm;text-align:center;font-size:${l.oldFontMm}mm;line-height:1.15;color:#444;text-decoration:line-through">${escapeHtml(l.oldText)}</div>`;
  const newPrice = `<div style="position:absolute;left:${l.mainLeftMm}mm;top:${l.newPriceTopMm}mm;width:${l.mainWMm}mm;text-align:center;font-size:${l.newFontMm}mm;font-weight:800;line-height:1;color:#000">${escapeHtml(l.newText)}</div>`;

  // Ligne du bas : taux de remise (gauche) aligné avec le code (droite).
  const tag = `<div style="position:absolute;left:${l.mainLeftMm}mm;top:${l.bottomRowTopMm}mm;height:${l.bottomRowHMm}mm;display:flex;align-items:center">
<span style="background:#000;color:#fff;font-size:${l.tagFontMm}mm;font-weight:800;padding:0.3mm 1.6mm;line-height:1.15">${escapeHtml(l.tagText)}</span>
</div>`;

  const code = await codeHtml(l);

  return `<div style="position:relative;width:${l.widthMm}mm;height:${l.heightMm}mm;overflow:hidden;font-family:Arial,Helvetica,sans-serif">${strip}${name}${oldPrice}${newPrice}${tag}${code}</div>`;
}

/**
 * Document HTML imprimable pour une liste d'articles d'opération commerciale,
 * chacun avec sa quantité et son propre taux de remise. Repli navigateur —
 * voir cloudprnt/promo-label-render.ts pour le chemin CloudPRNT.
 */
export async function buildPromoLabelsDocument(
  entries: Array<{ product: PromoLabelProduct; qty: number }>,
  settings: PromoLabelSettings,
): Promise<string> {
  const w = settings.widthMm, h = settings.heightMm;
  const labels: string[] = [];
  for (const { product, qty } of entries) {
    const n = Math.max(1, Math.min(200, Math.round(qty || 0)));
    const html = await promoLabelHtml(product, settings);
    for (let i = 0; i < n; i++) labels.push(html);
  }
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Étiquettes</title>
<style>
@font-face { font-family: 'LabelPrint'; font-weight: 400;
  src: url('${origin}/fonts/Arimo-Regular.ttf') format('truetype'); }
@font-face { font-family: 'LabelPrint'; font-weight: 700;
  src: url('${origin}/fonts/Arimo-Bold.ttf') format('truetype'); }
@page { size: ${w}mm ${h}mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
.lbl { page-break-after: always; font-family: LabelPrint, Arial, Helvetica, sans-serif; }
.lbl:last-child { page-break-after: auto; }
</style></head>
<body onload="window.print()" onafterprint="window.close()">${labels.map((l) => `<div class="lbl">${l}</div>`).join('')}</body></html>`;
}
