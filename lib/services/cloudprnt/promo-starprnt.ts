import { MAX_LABELS_PER_JOB, FEED_BLACK_MARK, STARPRNT_CONTENT_TYPE, viaCputil } from './starprnt';
import { buildPromoLabelsMarkup } from './promo-markup';
import { renderPromoLabelBitmap } from './promo-label-render';
import type { PromoLabelProduct, PromoLabelSettings } from '@/lib/services/promo-label-print';

/**
 * Job StarPRNT d'un lot d'étiquettes d'opération commerciale — même principe
 * que starprnt.ts (1 étiquette = 1 bitmap = 1 cycle impression/coupe, le
 * recalage venant du capteur de marque noire, jamais d'un pas calculé ici).
 *
 * Chemin nominal IDENTIQUE au moteur classique : Markup + CPUtil. Une
 * première version de ce fichier n'utilisait QUE l'encodage direct
 * (star-prnt-encoder), en le jugeant « déjà un chemin de production éprouvé »
 * — erreur : ce repli enveloppe `[feed: black-mark]` de LF/CR (bug connu,
 * documenté dans starprnt.ts), et la ligne de saut qui SUIT l'avance décale
 * l'étiquette suivante d'une ligne — marge haute en trop, visible dès la
 * deuxième étiquette d'un lot. Le moteur classique s'en protège en préférant
 * TOUJOURS CPUtil quand il est disponible (binaire versionné, voir
 * bin/cputil/) ; ce moteur fait maintenant de même.
 */

export { STARPRNT_CONTENT_TYPE as PROMO_STARPRNT_CONTENT_TYPE };

function aplatir(entries: Array<{ product: PromoLabelProduct; qty: number }>): PromoLabelProduct[] {
  const flat: PromoLabelProduct[] = [];
  for (const { product, qty } of entries) {
    const n = Math.max(1, Math.min(MAX_LABELS_PER_JOB, Math.round(qty || 0)));
    for (let i = 0; i < n; i++) {
      if (flat.length >= MAX_LABELS_PER_JOB) return flat;
      flat.push(product);
    }
  }
  return flat;
}

export async function buildPromoLabelsStarPrnt(
  entries: Array<{ product: PromoLabelProduct; qty: number }>,
  settings: PromoLabelSettings,
): Promise<Buffer> {
  const flat = aplatir(entries);
  if (flat.length === 0) throw new Error('Aucune étiquette à imprimer.');

  const parCputil = await viaCputil(() => buildPromoLabelsMarkup(flat, settings));
  return parCputil ?? encoderDirect(flat, settings);
}

/** Repli : une image, une coupe, par étiquette, sans passer par le Markup. */
async function encoderDirect(
  flat: PromoLabelProduct[], settings: PromoLabelSettings,
): Promise<Buffer> {
  const mod = await import('star-prnt-encoder');
  const StarPrntEncoder = mod.default;
  const enc = new StarPrntEncoder({});
  enc.initialize();

  for (const product of flat) {
    const bmp = await renderPromoLabelBitmap(product, settings);
    enc.image({ data: bmp.data, width: bmp.width, height: bmp.height }, bmp.width, bmp.height, 'threshold');
    enc.raw([FEED_BLACK_MARK]);
  }
  enc.cut();

  return Buffer.from(enc.encode());
}

/** Nombre total d'étiquettes d'un lot (pour le libellé du job). */
export function countPromoLabels(entries: Array<{ qty: number }>): number {
  return entries.reduce(
    (n, e) => n + Math.max(1, Math.min(MAX_LABELS_PER_JOB, Math.round(e.qty || 0))),
    0,
  );
}
