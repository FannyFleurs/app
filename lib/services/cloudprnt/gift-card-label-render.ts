import { Readable } from 'node:stream';
import { type LabelSettings } from '@/lib/settings/label';
import { getPureImageDeps, sansEspaceFine, type LabelBitmap } from '@/lib/services/cloudprnt/label-render';
import { formatEUR } from '@/lib/services/money';

/**
 * Rendu bitmap de l'étiquette CARTE CADEAU, imprimée automatiquement sur
 * l'imprimante étiquettes (quand configurée) en plus du ticket, lors de la
 * vente d'une carte cadeau — voir lib/services/cloudprnt/print-gift-card.ts.
 *
 * Gabarit FIXE (pas de moteur de mise en page proportionnelle comme
 * label-layout.ts/promo-label-print.ts) : contenu toujours identique en
 * nature (titre, montant, code-barres, date), contrairement à un nom de
 * produit de longueur variable — un calcul mm fixe suffit et reste simple.
 */

export interface GiftCardLabelData {
  /** Code EAN-13 de la carte — même valeur ET même symbologie (code128) que
   *  sur le ticket (voir buildGiftCardStarPrnt, receipt-star.ts). */
  code: string;
  amount: number;
  expires_at: string | null;
}

const DPMM = 8; // 203 dpi ≈ 8 points/mm
const CAP_RATIO = 0.72;
const BWIP_PX_PER_MM = 72 / 25.4;

/** Largeur du raster : multiple de 8 points, contrainte du format Star. */
function largeurRaster(widthMm: number): number {
  const W = Math.round(widthMm * DPMM);
  return Math.max(64, Math.round(W / 8) * 8);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawCenteredLine(ctx: any, text0: string, centerXpx: number, baselineYpx: number, fontPx: number, bold: boolean, maxWidthPx: number) {
  // U+202F (espace fine insécable, produite par Intl.NumberFormat('fr-FR')
  // pour "50,00 €") est absente de la police Arimo embarquée — voir la même
  // précaution dans label-render.ts::drawCenteredLine.
  const text = sansEspaceFine(text0);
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
}

export async function renderGiftCardLabelBitmap(
  data: GiftCardLabelData, settings: LabelSettings,
): Promise<LabelBitmap> {
  const { PImage, bwip } = await getPureImageDeps();

  const widthMm = settings.width_mm || 50;
  const heightMm = settings.height_mm || 23;
  const offsetYMm = settings.print_offset_y_mm ?? 0;

  const W = largeurRaster(widthMm);
  const H = Math.max(80, Math.round(heightMm * DPMM));
  const toPxX = (mm: number) => mm * DPMM;
  const toPxY = (mm: number) => mm * DPMM;

  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000000';

  const marginMm = 1.5;
  const top = offsetYMm; // calage mécanique, comme les autres moteurs d'étiquette
  const centerX = toPxX(widthMm / 2);
  const maxWidthPx = toPxX(widthMm - marginMm * 2);

  // Budget vertical en lignes FIXES (contenu toujours identique en nature) :
  // le code-barres reçoit la plus grande part, c'est le seul élément dont la
  // lisibilité conditionne un usage réel (le scanner en caisse).
  const usableMm = Math.max(10, heightMm - marginMm * 2);
  const titleRowMm = usableMm * 0.16;
  const amountRowMm = usableMm * 0.27;
  const dateRowMm = usableMm * 0.14;
  const barcodeRowMm = Math.max(4, usableMm - titleRowMm - amountRowMm - dateRowMm);

  let rowTop = top + marginMm;

  // Titre.
  const titleFontMm = Math.min(3.2, titleRowMm * 0.85);
  drawCenteredLine(ctx, 'CARTE CADEAU', centerX, toPxY(rowTop + titleFontMm * CAP_RATIO), toPxY(titleFontMm), true, maxWidthPx);
  rowTop += titleRowMm;

  // Montant — élément dominant.
  const amountFontMm = Math.min(6.5, amountRowMm * 0.85);
  drawCenteredLine(ctx, formatEUR(data.amount), centerX, toPxY(rowTop + amountFontMm * CAP_RATIO), toPxY(amountFontMm), true, maxWidthPx);
  rowTop += amountRowMm;

  // Code-barres (Code128, texte imprimé en clair en dessous, via bwip).
  const barcodeTopMm = rowTop;
  const barcodeHMm = barcodeRowMm;
  const barcodeWMm = widthMm - marginMm * 2;
  rowTop += barcodeRowMm;
  const dateFontMm = Math.min(2.2, dateRowMm * 0.85);
  if (barcodeHMm > 4) {
    const raw = String(data.code ?? '').trim();
    if (raw) {
      const widthModules = 11 * (raw.length + 3) + 2;
      const modulePx = Math.max(1, Math.floor(toPxX(barcodeWMm) / widthModules));
      const png: Buffer = await bwip.toBuffer({
        bcid: 'code128',
        text: raw,
        scale: modulePx,
        height: Math.max(2, (toPxY(barcodeHMm) * 0.72) / (modulePx * BWIP_PX_PER_MM)),
        includetext: true,
        textsize: Math.max(4, Math.round((toPxY(barcodeHMm) * 0.22) / modulePx)),
        backgroundcolor: 'FFFFFF',
      });
      const bimg = await PImage.decodePNGFromStream(Readable.from(png));
      const r = Math.min(toPxX(barcodeWMm) / bimg.width, toPxY(barcodeHMm) / bimg.height, 1);
      const w = Math.round(bimg.width * r);
      const h = Math.round(bimg.height * r);
      ctx.drawImage(bimg, Math.round(centerX - w / 2), Math.round(toPxY(barcodeTopMm)), w, h);
    }
  }

  // Date de validité, tout en bas.
  if (data.expires_at) {
    const label = `Valable jusqu'au ${new Date(data.expires_at).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })}`;
    drawCenteredLine(ctx, label, centerX, toPxY(rowTop + dateFontMm * CAP_RATIO), toPxY(dateFontMm), false, maxWidthPx);
  }

  return { data: img.data as Uint8Array, width: W, height: H };
}
