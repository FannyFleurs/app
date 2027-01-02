import { renderGiftCardLabelBitmap, type GiftCardLabelData } from '@/lib/services/cloudprnt/gift-card-label-render';
import { bitmapToPngBuffer } from '@/lib/services/cloudprnt/label-render';
import { type LabelSettings } from '@/lib/settings/label';

/**
 * Star Document Markup pour l'étiquette CARTE CADEAU — toujours UNE seule
 * étiquette (pas de lot), même règle que markup.ts/promo-markup.ts : une
 * image, `[feed: black-mark]`, `[cut]`, pas de feed avant l'image ni après
 * la coupe (le capteur de marque noire recale, jamais une avance calculée).
 */
export async function buildGiftCardLabelMarkup(
  data: GiftCardLabelData, settings: LabelSettings,
): Promise<string> {
  const bmp = await renderGiftCardLabelBitmap(data, settings);
  const png = await bitmapToPngBuffer(bmp);
  return [
    `[image: url "data:image/png;base64,${png.toString('base64')}"]\\`,
    '[feed: black-mark]\\',
    '[cut: nofeed; full]',
  ].join('\n');
}
