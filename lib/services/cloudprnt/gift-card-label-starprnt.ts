import { FEED_BLACK_MARK, STARPRNT_CONTENT_TYPE, PRINTABLE_HEIGHT_MM, viaCputil } from './starprnt';
import { buildGiftCardLabelMarkup } from './gift-card-label-markup';
import { renderGiftCardLabelBitmap, type GiftCardLabelData } from './gift-card-label-render';
import { type LabelSettings } from '@/lib/settings/label';

export { STARPRNT_CONTENT_TYPE as GIFT_CARD_LABEL_CONTENT_TYPE };

/**
 * Job StarPRNT de l'étiquette CARTE CADEAU — même principe que
 * starprnt.ts/promo-starprnt.ts (1 étiquette = 1 bitmap = 1 cycle
 * impression/coupe), toujours une SEULE étiquette (jamais de lot).
 *
 * La hauteur vient de PRINTABLE_HEIGHT_MM, pas du réglage `height_mm` de
 * l'organisation : c'est une contrainte du média à marque noire de la
 * mC-Label3, pas un choix — même override que `mediaImprimable()` dans
 * starprnt.ts (non exportée, donc reproduite ici plutôt qu'importée).
 */
export async function buildGiftCardLabelStarPrnt(
  data: GiftCardLabelData, settings: LabelSettings,
): Promise<Buffer> {
  const media: LabelSettings = { ...settings, height_mm: PRINTABLE_HEIGHT_MM };

  const parCputil = await viaCputil(() => buildGiftCardLabelMarkup(data, media));
  if (parCputil) return parCputil;

  const mod = await import('star-prnt-encoder');
  const StarPrntEncoder = mod.default;
  const enc = new StarPrntEncoder({});
  enc.initialize();

  const bmp = await renderGiftCardLabelBitmap(data, media);
  enc.image({ data: bmp.data, width: bmp.width, height: bmp.height }, bmp.width, bmp.height, 'threshold');
  enc.raw([FEED_BLACK_MARK]);
  enc.cut();

  return Buffer.from(enc.encode());
}
