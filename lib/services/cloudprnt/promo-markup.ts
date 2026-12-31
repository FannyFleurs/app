import { renderPromoLabelBitmap } from '@/lib/services/cloudprnt/promo-label-render';
import { bitmapToPngBuffer } from '@/lib/services/cloudprnt/label-render';
import type { PromoLabelProduct, PromoLabelSettings } from '@/lib/services/promo-label-print';

/**
 * Star Document Markup pour un lot d'étiquettes d'OPÉRATION COMMERCIALE —
 * même document, même règles que markup.ts (classique) : une étiquette = une
 * image indépendante, `[feed: black-mark]` entre deux (le capteur recale,
 * jamais une avance calculée), une seule `[cut]` à la fin, pas de feed avant
 * la première image ni après la coupe.
 *
 * Pourquoi un fichier séparé plutôt que de généraliser markup.ts : les deux
 * gabarits (classique, promo) ont des types de produit et des réglages
 * différents (LabelProduct/LabelSettings vs PromoLabelProduct/
 * PromoLabelSettings) — dupliquer cette petite fonction d'assemblage évite de
 * complexifier le moteur classique pour un besoin qui lui est étranger.
 */

async function ligneImage(png: Buffer): Promise<string> {
  return `[image: url "data:image/png;base64,${png.toString('base64')}"]`;
}

function document(directives: string[]): string {
  return directives
    .map((d, i) => (i < directives.length - 1 ? `${d}\\` : d))
    .join('\n');
}

function assembler(images: string[]): string {
  const directives: string[] = [];
  for (const img of images) {
    directives.push(img);
    directives.push('[feed: black-mark]');
  }
  directives.push('[cut: nofeed; full]');
  return document(directives);
}

export async function buildPromoLabelsMarkup(
  flat: PromoLabelProduct[], settings: PromoLabelSettings,
): Promise<string> {
  const images: string[] = [];
  for (const produit of flat) {
    const bmp = await renderPromoLabelBitmap(produit, settings);
    images.push(await ligneImage(await bitmapToPngBuffer(bmp)));
  }
  return assembler(images);
}
