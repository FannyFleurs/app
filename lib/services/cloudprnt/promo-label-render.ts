import { Readable } from 'node:stream';
import { isValidEan13 } from '@/lib/services/ean';
import {
  computePromoLabelLayout, type PromoLabelProduct, type PromoLabelSettings,
} from '@/lib/services/promo-label-print';
import { getPureImageDeps, type LabelBitmap } from '@/lib/services/cloudprnt/label-render';

/**
 * Rendu bitmap (CloudPRNT, imprimantes thermiques — monochrome : tout ce qui
 * est rouge/gris à l'écran sort en noir, le bandeau "SOLDES" en inversé
 * noir-sur-blanc pour garder l'emphase) de l'étiquette d'opération
 * commerciale. Même calcul de mise en page que le rendu HTML
 * (computePromoLabelLayout) — seul le TRAIT change, jamais les positions.
 */

const DPMM = 8; // 203 dpi ≈ 8 points/mm
const CAP_RATIO = 0.72;
const BWIP_PX_PER_MM = 72 / 25.4;

/** Largeur du raster : multiple de 8 points, contrainte du format Star. */
function largeurRaster(widthMm: number): number {
  const W = Math.round(widthMm * DPMM);
  return Math.max(64, Math.round(W / 8) * 8);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawLine(ctx: any, text: string, centerXpx: number, baselineYpx: number, fontPx: number, bold: boolean, maxWidthPx: number) {
  const family = bold ? 'LabelBold' : 'LabelReg';
  let px = fontPx;
  ctx.font = `${Math.round(px)}px ${family}`;
  let w = ctx.measureText(text).width;
  if (w > maxWidthPx && w > 0) {
    px = Math.max(6, Math.floor(px * (maxWidthPx / w)));
    ctx.font = `${Math.round(px)}px ${family}`;
    w = ctx.measureText(text).width;
  }
  ctx.fillText(text, Math.round(centerXpx - w / 2), Math.round(baselineYpx));
  return w;
}

/** Texte pivoté (lecture bas → haut), centré sur (centerXpx, centerYpx). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawVerticalLine(ctx: any, text: string, centerXpx: number, centerYpx: number, fontPx: number, bold: boolean) {
  const family = bold ? 'LabelBold' : 'LabelReg';
  ctx.font = `${Math.round(fontPx)}px ${family}`;
  const w = ctx.measureText(text).width;
  ctx.save();
  ctx.translate(centerXpx, centerYpx);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(text, Math.round(-w / 2), Math.round(fontPx * CAP_RATIO / 2));
  ctx.restore();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function drawCode(ctx: any, PImage: any, bwip: any, barcode: string | null, kind: 'qr' | 'ean13', boxXpx: number, boxYpx: number, boxWpx: number, boxHpx: number) {
  const raw = String(barcode ?? '').trim();
  if (!raw) return;

  if (kind === 'qr') {
    const modulePx = Math.max(1, Math.floor(Math.min(boxWpx, boxHpx) / 29)); // ~25 modules + marge
    const png: Buffer = await bwip.toBuffer({ bcid: 'qrcode', text: raw, scale: modulePx });
    const img = await PImage.decodePNGFromStream(Readable.from(png));
    const r = Math.min(boxWpx / img.width, boxHpx / img.height, 1);
    const w = Math.round(img.width * r), h = Math.round(img.height * r);
    ctx.drawImage(img, Math.round(boxXpx + (boxWpx - w) / 2), Math.round(boxYpx + (boxHpx - h) / 2), w, h);
    return;
  }

  let bcid = 'code128';
  let text = raw;
  let widthModules = 11 * (text.length + 3) + 2;
  if (isValidEan13(raw)) {
    bcid = 'ean13'; widthModules = 113;
  } else if (/^\d{12}$/.test(raw) && isValidEan13(`0${raw}`)) {
    bcid = 'ean13'; text = `0${raw}`; widthModules = 113;
  }
  const modulePx = Math.max(1, Math.floor(boxWpx / widthModules));
  const png: Buffer = await bwip.toBuffer({
    bcid, text, scale: modulePx,
    height: Math.max(2, (boxHpx * 0.75) / (modulePx * BWIP_PX_PER_MM)),
    includetext: true,
    textsize: Math.max(4, Math.round((boxHpx * 0.22) / modulePx)),
    backgroundcolor: 'FFFFFF',
  });
  const img = await PImage.decodePNGFromStream(Readable.from(png));
  const r = Math.min(boxWpx / img.width, boxHpx / img.height, 1);
  const w = Math.round(img.width * r), h = Math.round(img.height * r);
  ctx.drawImage(img, Math.round(boxXpx + (boxWpx - w) / 2), Math.round(boxYpx), w, h);
}

export async function renderPromoLabelBitmap(p: PromoLabelProduct, s: PromoLabelSettings): Promise<LabelBitmap> {
  const { PImage, bwip } = await getPureImageDeps();
  const l = computePromoLabelLayout(p, s);

  const W = largeurRaster(l.widthMm);
  const H = Math.max(80, Math.round(l.heightMm * DPMM));
  const kx = W / (l.widthMm * DPMM);
  const ky = H / (l.heightMm * DPMM);
  const toPxX = (mm: number) => mm * DPMM * kx;
  const toPxY = (mm: number) => mm * DPMM * ky;

  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  // Bandeau : fond NOIR, nom de l'opération + date en BLANC, pivotés —
  // ajustés (computePromoLabelLayout) pour occuper quasiment toute la
  // hauteur disponible.
  const stripXpx = toPxX(l.stripWMm);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, Math.round(stripXpx), H);
  ctx.fillStyle = '#FFFFFF';
  drawVerticalLine(ctx, s.opName.toUpperCase(), toPxX(l.opNameXMm), toPxY(l.centerYMm), toPxY(l.opFontMm), true);
  drawVerticalLine(ctx, s.dateLabel, toPxX(l.dateXMm), toPxY(l.centerYMm), toPxY(l.dateFontMm), false);
  ctx.fillStyle = '#000000';

  // Article : jusqu'à 2 lignes déjà calculées (computePromoLabelLayout).
  const nameCenterX = toPxX(l.mainLeftMm + l.mainWMm / 2);
  const nameMaxW = toPxX(l.mainWMm);
  const nameLineH = toPxY(l.nameFontMm * 1.15);
  l.nameLines.forEach((line, i) => {
    const baseline = toPxY(l.nameTopMm) + i * nameLineH + toPxY(l.nameFontMm) * CAP_RATIO;
    drawLine(ctx, line, nameCenterX, baseline, toPxY(l.nameFontMm), true, nameMaxW);
  });

  // Prix barré au-dessus du prix remisé — ce dernier est l'élément dominant
  // de l'étiquette (ajusté en largeur ET hauteur dans computePromoLabelLayout).
  const priceCenterX = nameCenterX;
  const oldFontPx = toPxY(l.oldFontMm);
  const oldBaseline = toPxY(l.oldPriceTopMm) + oldFontPx * CAP_RATIO;
  const oldW = drawLine(ctx, l.oldText, priceCenterX, oldBaseline, oldFontPx, false, nameMaxW);
  const strikeY = Math.round(oldBaseline - oldFontPx * CAP_RATIO * 0.42);
  ctx.fillRect(Math.round(priceCenterX - oldW / 2), strikeY, Math.round(oldW), Math.max(1, Math.round(oldFontPx * 0.08)));

  const newFontPx = toPxY(l.newFontMm);
  const newBaseline = toPxY(l.newPriceTopMm) + newFontPx * CAP_RATIO;
  drawLine(ctx, l.newText, priceCenterX, newBaseline, newFontPx, true, nameMaxW);

  // Ligne du bas : taux de remise (encadré inversé noir/blanc) à gauche,
  // aligné avec le code à droite.
  const tagFontPx = toPxY(l.tagFontMm);
  ctx.font = `${Math.round(tagFontPx)}px LabelBold`;
  const tagTextW = ctx.measureText(l.tagText).width;
  const padX = tagFontPx * 0.45, padY = tagFontPx * 0.3;
  const tagBoxW = tagTextW + padX * 2, tagBoxH = tagFontPx * 1.15 + padY * 2;
  const tagBoxY = toPxY(l.bottomRowTopMm) + (toPxY(l.bottomRowHMm) - tagBoxH) / 2;
  ctx.fillStyle = '#000000';
  ctx.fillRect(Math.round(toPxX(l.mainLeftMm)), Math.round(tagBoxY), Math.round(tagBoxW), Math.round(tagBoxH));
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(l.tagText, Math.round(toPxX(l.mainLeftMm) + padX), Math.round(tagBoxY + padY + tagFontPx * CAP_RATIO));
  ctx.fillStyle = '#000000';

  // Code (QR ou EAN/Code128), bas-droite, bas-aligné dans la même ligne.
  const codeTopPx = toPxY(l.bottomRowTopMm) + (toPxY(l.bottomRowHMm) - toPxY(l.codeHMm));
  await drawCode(
    ctx, PImage, bwip, l.barcode, l.codeKind,
    W - toPxX(l.codeRightMm) - toPxX(l.codeWMm), codeTopPx,
    toPxX(l.codeWMm), toPxY(l.codeHMm),
  );

  return { data: img.data as Uint8Array, width: W, height: H };
}
