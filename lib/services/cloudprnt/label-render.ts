import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { type LabelSettings } from '@/lib/settings/label';
import { type LabelProduct } from '@/lib/services/label-print-core';
import { computeLabelLayout, type LabelBlock } from '@/lib/services/label-layout';

/**
 * Rendu d'UNE étiquette en BITMAP (canvas serveur pureimage), destiné à être
 * inséré dans un job StarPRNT via `encoder.image(...)`.
 *
 * Une étiquette logique = un bitmap indépendant. Le lot n'est plus empilé dans
 * une image continue : le logiciel ne fabrique plus lui-même le pas entre deux
 * étiquettes, c'est le capteur de marque noire de l'imprimante qui positionne
 * le support. Reconstituer ce pas en pixels ajoutait une erreur qui
 * s'additionnait d'une étiquette à l'autre.
 *
 * Ce fichier ne DÉCIDE pas de la mise en page : il transpose en pixels les
 * blocs calculés en millimètres par `label-layout`. Le même calcul sert
 * l'aperçu à l'écran et le repli HTML, de sorte que les trois rendus
 * s'accordent.
 */

const DPMM = 8;        // 203 dpi ≈ 8 points/mm

/** Hauteur de capitale d'une police, en fraction de sa taille em. */
const CAP_RATIO = 0.72;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let PImageMod: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let bwip: any = null;
let fontsReady = false;

async function ensureDeps() {
  if (!PImageMod) PImageMod = await import('pureimage');
  if (!bwip) { const m = await import('bwip-js/node'); bwip = m.default ?? m; }
  if (!fontsReady) {
    const dir = path.join(process.cwd(), 'assets', 'fonts');
    // Arimo : métriques identiques à Arial, licence Apache 2.0.
    // La police précédente (Bricolage Grotesque) laissait des entailles
    // BLANCHES là où les tracés d'une lettre se recouvrent — le rastériseur
    // remplit ces zones en règle pair/impair. Visible à l'œil nu sur les
    // étiquettes imprimées, et sans rapport avec la mise en page.
    PImageMod.registerFont(path.join(dir, 'Arimo-Bold.ttf'), 'LabelBold').loadSync();
    PImageMod.registerFont(path.join(dir, 'Arimo-Regular.ttf'), 'LabelReg').loadSync();
    fontsReady = true;
  }
}

/**
 * Accès aux modules déjà chargés (pureimage, bwip-js, polices 'LabelBold' /
 * 'LabelReg' déjà enregistrées) — pour un AUTRE rendu bitmap (ex.
 * cloudprnt/promo-label-render.ts) qui ne doit pas réenregistrer les mêmes
 * polices une seconde fois sous son propre module.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getPureImageDeps(): Promise<{ PImage: any; bwip: any }> {
  await ensureDeps();
  return { PImage: PImageMod, bwip };
}

export interface LabelBitmap { data: Uint8Array; width: number; height: number; }

/**
 * Encode un bitmap RGBA en PNG, en mémoire.
 *
 * Star Document Markup embarque les images en Data URL : il faut donc un PNG,
 * pas un tableau de pixels. Rien n'est écrit sur disque — la fonction tourne
 * dans une lambda Vercel, dont le seul répertoire inscriptible est /tmp et
 * qu'on garde pour le fichier .stm.
 */
export async function bitmapToPngBuffer(bmp: LabelBitmap): Promise<Buffer> {
  await ensureDeps();
  const PImage = PImageMod;
  const img = PImage.make(bmp.width, bmp.height);
  (img as { data: Uint8Array }).data.set(bmp.data);

  const morceaux: Buffer[] = [];
  const flux = new PassThrough();
  flux.on('data', (c: Buffer) => morceaux.push(c));
  await PImage.encodePNGToStream(img, flux);
  return Buffer.concat(morceaux);
}

/**
 * Espace fine insécable (U+202F) — séparateur de milliers choisi par
 * `Intl.NumberFormat('fr-FR')` (ex. « 1 249,90 € ») : absente de la police
 * Arimo embarquée, elle sort en glyphe manquant (carré) sur le bitmap
 * thermique, alors que le navigateur la rend très bien (repli système). On
 * la remplace par une espace normale avant de dessiner — jamais dans le
 * texte affiché ailleurs (aperçu HTML), seulement sur le chemin bitmap.
 */
export function sansEspaceFine(text: string): string {
  return text.replace(/\u202F/g, ' ');
}

/**
 * Trace une ligne dans la boîte (centrée, ou calée à gauche), en resserrant
 * la police si la mesure réelle dépasse l'estimation du moteur de mise en
 * page. On ne réélargit jamais : la boîte fait foi, quitte à imprimer un
 * poil plus petit. Renvoie la largeur ET le bord gauche réellement dessinés
 * (utiles à l'appelant pour positionner un filet barré).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function drawCenteredLine(
  ctx: any, text0: string, boxXpx: number, boxWpx: number, baselineY: number, fontPx: number, bold: boolean,
  align: 'left' | 'center' = 'center',
): { w: number; x0: number } {
  const text = sansEspaceFine(text0);
  const family = bold ? 'LabelBold' : 'LabelReg';
  let px = fontPx;
  ctx.font = `${Math.round(px)}px ${family}`;
  let w = ctx.measureText(text).width;
  if (w > boxWpx && w > 0) {
    px = Math.max(6, Math.floor(px * (boxWpx / w)));
    ctx.font = `${Math.round(px)}px ${family}`;
    w = ctx.measureText(text).width;
  }
  const x0 = align === 'left' ? boxXpx : boxXpx + (boxWpx - w) / 2;
  ctx.fillText(text, Math.round(x0), Math.round(baselineY));
  return { w, x0 };
}

/** Dessine le contenu d'UNE étiquette dans la case [offsetY, offsetY+contentH]. */
async function drawLabel(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx: any, W: number, offsetY: number, contentH: number, p: LabelProduct, s: LabelSettings,
) {
  // Le calage de l'imprimante entre dans le CALCUL de la mise en page, pas
  // dans un décalage de pixels : translater l'image rognerait le haut, alors
  // que resserrer les marges tasse le contenu sans rien perdre.
  const layout = computeLabelLayout(p, s, s.print_offset_y_mm ?? 0);
  // Le moteur raisonne sur le format demandé ; la case réellement disponible
  // peut différer d'un pixel ou deux (largeur arrondie au multiple de 8 exigé
  // par le raster). On projette donc plutôt que de supposer.
  const kx = W / (layout.widthMm * DPMM);
  const ky = contentH / (layout.heightMm * DPMM);
  const toPxX = (mm: number) => mm * DPMM * kx;
  const toPxY = (mm: number) => mm * DPMM * ky;

  const top = offsetY;

  ctx.fillStyle = '#000000';

  for (const b of layout.blocks) {
    if (b.kind === 'barcode') {
      await drawQrCode(ctx, b, p, toPxX, toPxY, top);
      continue;
    }
    const fontPx = Math.max(6, Math.round(toPxY(b.fontMm)));
    const lineH = toPxY(b.fontMm * 1.12);
    const boxX = toPxX(b.xMm);
    const boxW = toPxX(b.wMm);
    const align = b.align ?? 'center';
    // Le prix (et son ancien prix barré) sont ancrés par le BAS dans
    // label-layout.ts, précisément pour que leur bas coïncide avec celui du
    // QR code (même « priceBottom »). Mais une boîte de ligne mesure
    // fontMm*1.12 (hauteur de ligne typographique, avec sa réserve de
    // descendante), alors que des chiffres n'ont PAS de descendante : ancrer
    // l'encre au HAUT de la boîte (comme pour le nom, qui s'empile vers le
    // bas) laisse ~0,4 em d'espace vide sous les chiffres — le prix apparaît
    // alors visiblement AU-DESSUS du QR à l'impression réelle, pas à son
    // niveau. Pour ces deux blocs, on ancre donc l'encre au BAS de la boîte.
    const ancreParLeBas = b.kind === 'price' || b.kind === 'price-old';
    b.lines.forEach((line, i) => {
      const baseline = ancreParLeBas
        ? top + toPxY(b.yMm + b.hMm) - (b.lines.length - 1 - i) * lineH
        // Ligne de base = haut de la ligne + hauteur de capitale : le texte
        // s'appuie sur le haut de sa boîte, ce qui rend les bandes prévisibles.
        : top + toPxY(b.yMm) + i * lineH + fontPx * CAP_RATIO;
      const { w, x0 } = drawCenteredLine(ctx, line, boxX, boxW, baseline, fontPx, b.bold, align);
      if (b.strike) {
        const y = Math.round(baseline - fontPx * CAP_RATIO * 0.42);
        ctx.fillRect(Math.round(x0), y, Math.round(w), Math.max(1, Math.round(fontPx * 0.07)));
      }
    });
  }
}

/** QR code (carré) rendu à la taille exacte de son bloc. */
async function drawQrCode(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx: any, b: LabelBlock, p: LabelProduct,
  toPxX: (mm: number) => number, toPxY: (mm: number) => number, offsetY: number,
) {
  const raw = String(p.barcode ?? '').trim();
  if (!raw) return;

  const boxX = toPxX(b.xMm);
  const boxW = toPxX(b.wMm);
  const boxY = offsetY + toPxY(b.yMm);
  const boxH = toPxY(b.hMm);

  const modulePx = Math.max(1, Math.floor(Math.min(boxW, boxH) / 29)); // ~25 modules + marge
  const png: Buffer = await bwip.toBuffer({ bcid: 'qrcode', text: raw, scale: modulePx });
  const img = await PImageMod.decodePNGFromStream(Readable.from(png));

  // Ajustement final à la boîte : jamais plus large, jamais plus haut.
  const r = Math.min(boxW / img.width, boxH / img.height, 1);
  const w = Math.round(img.width * r);
  const h = Math.round(img.height * r);
  ctx.drawImage(img, Math.round(boxX + (boxW - w) / 2), Math.round(boxY + (boxH - h) / 2), w, h);
}

/** Largeur du raster : multiple de 8 points, contrainte du format Star. */
function largeurRaster(s: LabelSettings): number {
  const W = Math.round((s.width_mm || 51) * DPMM);
  return Math.max(64, Math.round(W / 8) * 8);
}

/**
 * Rend UNE étiquette, à la hauteur imprimable demandée par l'appelant.
 *
 * La hauteur passée ici est la hauteur RÉELLEMENT encrée, pas le pas du
 * support : le pas appartient au média et au capteur de marque noire, il n'a
 * plus aucune existence dans le bitmap.
 */
export async function renderSingleLabelBitmap(
  label: LabelProduct, s: LabelSettings,
): Promise<LabelBitmap> {
  await ensureDeps();
  const PImage = PImageMod;

  const W = largeurRaster(s);
  const H = Math.max(80, Math.round((s.height_mm || 23) * DPMM));

  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  await drawLabel(ctx, W, 0, H, label, s);

  return { data: img.data as Uint8Array, width: W, height: H };
}

/**
 * Étiquette de RÉGLAGE : un filet en haut, un filet en bas, un texte centré,
 * aucun code-barres.
 *
 * Elle sert à mesurer la dérive : si la vingtième sort au même endroit que la
 * première, le pas est bon. Les filets donnent le repère — un texte seul se
 * juge mal à un millimètre près.
 */
export async function renderTestLabelBitmap(
  texte: string, s: LabelSettings,
): Promise<LabelBitmap> {
  await ensureDeps();
  const PImage = PImageMod;

  const W = largeurRaster(s);
  const H = Math.max(80, Math.round((s.height_mm || 23) * DPMM));

  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  const marge = Math.round(1.5 * DPMM);   // filets à 1,5 mm des bords
  const epaisseur = Math.max(2, Math.round(0.4 * DPMM));
  ctx.fillStyle = '#000000';
  ctx.fillRect(marge, marge, W - marge * 2, epaisseur);
  ctx.fillRect(marge, H - marge - epaisseur, W - marge * 2, epaisseur);

  const fontPx = Math.round(H * 0.34);
  drawCenteredLine(ctx, texte, marge, W - marge * 2, Math.round(H / 2 + fontPx * CAP_RATIO / 2), fontPx, true);

  return { data: img.data as Uint8Array, width: W, height: H };
}
