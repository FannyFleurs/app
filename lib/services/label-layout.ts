import { formatEUR } from './money';
import { type LabelSettings } from '@/lib/settings/label';
import { type LabelProduct, discountedPrice } from './label-print-core';

/**
 * Mise en page d'une étiquette produit, exprimée EN MILLIMÈTRES.
 *
 * Un seul calcul sert les trois rendus — bitmap thermique, repli HTML/PDF et
 * aperçu du paramétrage — pour que ce qu'on voit à l'écran soit ce qui sort de
 * l'imprimante. Les rendus ne font que transposer des millimètres dans leur
 * unité ; ils ne décident plus de rien.
 *
 * Pourquoi un moteur en millimètres plutôt que des positions libres : la
 * disposition précédente plaçait chaque élément à une fraction de l'étiquette,
 * avec une taille de police mise à l'échelle d'une hauteur de référence fixe.
 * Trois conséquences, toutes constatées à l'impression :
 *   — changer de format divisait les polices sans changer les positions, d'où
 *     un rendu minuscule perdu au milieu de l'étiquette ;
 *   — un texte posé à un point n'a pas de largeur disponible, donc pas de
 *     retour à la ligne possible : les noms longs étaient coupés à 22
 *     caractères et suffixés « … » ;
 *   — rien ne garantissait qu'un élément reste dans les bords.
 *
 * Ici, les blocs sont empilés du haut vers le bas dans des bandes proportion-
 * nelles à la hauteur réellement disponible. Tout est relatif au format : une
 * étiquette deux fois plus petite donne le même dessin, deux fois plus petit.
 */

/**
 * Marge minimale, en mm, en haut et sur les côtés.
 *
 * Volontairement serrée : sur une étiquette de quelques centimètres, chaque
 * millimètre rendu au contenu est du texte plus gros. Le bord de fuite, lui,
 * a sa propre marge (MIN_BOTTOM_MM) — c'est le seul qui court un risque.
 */
const MIN_MARGIN_MM = 1.2;

/**
 * Marge BASSE minimale, nettement plus généreuse.
 *
 * L'entraînement du média se fait vers le bas : toute erreur de calage se
 * cumule donc sur le bord de fuite, et c'est là — et seulement là — que le
 * contenu se fait rogner. Constaté sur étiquettes imprimées : les chiffres du
 * code-barres, dernier élément posé, disparaissaient alors que l'image envoyée
 * les contenait bien, à 2 mm du bord. On leur donne de quoi encaisser le
 * décalage plutôt que de compter sur un calage parfait.
 */
const MIN_BOTTOM_MM = 3;

/**
 * Hauteur de police minimale (em) sous laquelle une imprimante thermique
 * 203 dpi ne rend plus rien de lisible. On préfère tronquer un nom trop long
 * plutôt que d'imprimer du gris illisible.
 */
const MIN_FONT_MM = 1.9;

/** Interligne, en multiples de la taille de police. */
const LINE_HEIGHT = 1.12;

/** Nombre maximal de lignes pour le nom de l'article. */
const NAME_MAX_LINES = 2;

export type LabelBlockKind =
  | 'name' | 'sku' | 'price-old' | 'price' | 'barcode' | 'barcode-text' | 'separator';

export interface LabelBlock {
  kind: LabelBlockKind;
  /** Lignes de texte déjà découpées (vide pour le code-barres). */
  lines: string[];
  /** Boîte du bloc, en mm, depuis le coin haut-gauche de l'étiquette. */
  xMm: number;
  yMm: number;
  wMm: number;
  hMm: number;
  /** Taille de police (em) en mm. Zéro pour le code-barres. */
  fontMm: number;
  bold: boolean;
  /** Barré : ancien prix d'un article remisé. */
  strike?: boolean;
}

export interface LabelLayoutResult {
  widthMm: number;
  heightMm: number;
  /** Marge haute et latérale. */
  marginMm: number;
  /** Marge basse — volontairement plus large (cf. MIN_BOTTOM_MM). */
  marginBottomMm: number;
  blocks: LabelBlock[];
}

/* --------------------------------------------------------------- mesures */

/**
 * Largeur estimée d'un texte, en mm, pour une police donnée.
 *
 * Estimation volontairement indépendante du moteur de rendu : c'est la seule
 * façon d'obtenir le MÊME découpage de lignes côté serveur (canvas), côté
 * navigateur (aperçu) et dans le repli HTML. Les rendus qui savent mesurer
 * précisément resserrent ensuite si besoin ; ils ne réélargissent jamais.
 */
export function estimateWidthMm(text: string, fontMm: number, bold: boolean): number {
  let em = 0;
  for (const ch of text) {
    if ('iljt.,;:\'!|[]()/ '.includes(ch)) em += 0.30;
    else if ('mwMW@'.includes(ch)) em += 0.86;
    else if (ch >= '0' && ch <= '9') em += 0.58;
    else if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) em += 0.66;
    else em += 0.53;
  }
  return em * fontMm * (bold ? 1.04 : 1);
}

/**
 * Découpe un texte en au plus `maxLines` lignes tenant dans `maxWidthMm`.
 * Renvoie null si ça ne tient pas — l'appelant réduit alors la police.
 */
export function wrap(text: string, fontMm: number, bold: boolean, maxWidthMm: number, maxLines: number): string[] | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let cur = '';

  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (estimateWidthMm(candidate, fontMm, bold) <= maxWidthMm) { cur = candidate; continue; }
    if (cur) { lines.push(cur); cur = ''; }
    if (lines.length >= maxLines) return null;
    // Mot seul plus large que la ligne (référence collée, nom sans espace) :
    // on le coupe caractère par caractère plutôt que de déborder.
    if (estimateWidthMm(word, fontMm, bold) > maxWidthMm) {
      let chunk = '';
      for (const ch of word) {
        if (estimateWidthMm(chunk + ch, fontMm, bold) > maxWidthMm && chunk) {
          lines.push(chunk);
          if (lines.length >= maxLines) return null;
          chunk = ch;
        } else chunk += ch;
      }
      cur = chunk;
    } else cur = word;
  }
  if (cur) lines.push(cur);
  return lines.length <= maxLines ? lines : null;
}

/**
 * Plus grande police tenant dans la boîte, et les lignes correspondantes.
 * On part du plafond et on descend par pas fins : la recherche est bornée et
 * donne le même résultat partout, ce qu'une dichotomie flottante ne garantit
 * pas d'un moteur à l'autre.
 */
function fitText(
  text: string, maxWidthMm: number, maxHeightMm: number, bold: boolean, maxLines: number, ceilingMm: number,
): { lines: string[]; fontMm: number } {
  for (let f = ceilingMm; f >= MIN_FONT_MM; f -= 0.05) {
    const linesAllowed = Math.max(1, Math.min(maxLines, Math.floor(maxHeightMm / (f * LINE_HEIGHT))));
    const lines = wrap(text, f, bold, maxWidthMm, linesAllowed);
    if (lines && lines.length * f * LINE_HEIGHT <= maxHeightMm + 0.01) {
      return { lines, fontMm: Math.round(f * 100) / 100 };
    }
  }
  // Plancher atteint : on tronque proprement plutôt que de déborder.
  const f = MIN_FONT_MM;
  const linesAllowed = Math.max(1, Math.min(maxLines, Math.floor(maxHeightMm / (f * LINE_HEIGHT))));
  const lines = wrap(text, f, bold, maxWidthMm, linesAllowed) ?? [];
  if (lines.length) return { lines, fontMm: f };
  // Dernier recours : une ligne coupée à la largeur disponible.
  let cut = '';
  for (const ch of text) {
    if (estimateWidthMm(`${cut}${ch}…`, f, bold) > maxWidthMm) break;
    cut += ch;
  }
  return { lines: [cut ? `${cut}…` : '…'], fontMm: f };
}

/* ------------------------------------------------------------ composition */

/**
 * Part de la hauteur UTILE réservée à chaque zone — désignation / prix / bas
 * (séparateur + QR) — demande explicite, visuel de référence à l'appui.
 * Une zone absente (élément masqué) rend sa part aux autres plutôt que de
 * laisser un blanc : la somme reste normalisée à 1.
 */
const ZONE_SHARE = { top: 0.20, price: 0.49, bottom: 0.31 };

/** Largeur occupée par le prix : quasiment toute la largeur disponible. */
const PRICE_WIDTH_RATIO = 0.88;

/** QR : hauteur ≈ 25 % de la hauteur TOTALE de l'étiquette (pas de la zone). */
const QR_HEIGHT_RATIO = 0.25;

/**
 * @param shiftMm Compensation du calage de l'imprimante, en mm (négatif =
 *   remonte le contenu). Elle n'est PAS une translation : on ne peut pas
 *   pousser du contenu au-dessus du bord de l'image, ça le rognerait. On
 *   resserre donc la marge haute d'autant et on rend la place à la marge
 *   basse — le contenu se tasse vers le haut et, une fois posé plus bas par
 *   la machine, retombe au bon endroit sur l'étiquette.
 *   Réservé au rendu thermique : l'aperçu montre la mise en page cible.
 */
export function computeLabelLayout(p: LabelProduct, s: LabelSettings, shiftMm = 0): LabelLayoutResult {
  const W = Math.max(10, s.width_mm || 50);
  const H = Math.max(10, s.height_mm || 30);
  // Marge proportionnelle, jamais sous le seuil de sécurité : elle absorbe la
  // dérive d'entraînement du média, qui décale l'impression de quelques
  // dixièmes de millimètre d'une étiquette à l'autre.
  const baseMargin = Math.max(MIN_MARGIN_MM, Math.min(W, H) * 0.03);
  const baseBottom = Math.max(MIN_BOTTOM_MM, H * 0.09);
  // Le calage se traduit en marges : ce qu'on retire en haut, on l'ajoute en
  // bas. Un filet de 0,4 mm reste réservé en haut — coller le texte au bord
  // n'apporte rien et le premier dixième de millimètre est rarement net.
  const margin = Math.max(0.4, baseMargin + shiftMm);
  const marginBottom = Math.max(MIN_BOTTOM_MM, baseBottom - shiftMm);
  const usableW = Math.max(4, W - baseMargin * 2);
  const usableH = Math.max(4, H - margin - marginBottom);

  const hasName = !!(s.show_name && p.name);
  const hasSku = !!(s.show_sku && p.sku);
  const hasPrice = !!s.show_price;
  const disc = hasPrice && s.show_discount ? discountedPrice(p) : null;
  const hasCode = !!(s.show_barcode && p.barcode);

  const xLeft = baseMargin;
  // Facteur d'emphase par élément, réglable dans le paramétrage. Borné : il
  // module la hiérarchie, il ne doit pas pouvoir faire déborder un bloc.
  const emph = (k: 'name' | 'price' | 'barcode' | 'sku') =>
    Math.min(1.8, Math.max(0.5, s.layout?.[k]?.size ?? 1));

  // Zones FIXES (désignation 20 % / prix 49 % / bas 31 %) : une zone sans
  // contenu rend sa part aux autres, au prorata, plutôt que de laisser un
  // blanc au milieu de l'étiquette.
  const hasTop = hasName || hasSku;
  let topShare = hasTop ? ZONE_SHARE.top : 0;
  let priceShare = hasPrice ? ZONE_SHARE.price : 0;
  // Le bas garde toujours sa part : même sans QR, le séparateur sous le prix
  // ferme la composition (demande explicite, visuel de référence à l'appui).
  let bottomShare = ZONE_SHARE.bottom;
  const totalShare = topShare + priceShare + bottomShare;
  if (totalShare > 0) {
    const norm = 1 / totalShare;
    topShare *= norm; priceShare *= norm; bottomShare *= norm;
  }
  const topZoneH0 = usableH * topShare;

  const blocks: LabelBlock[] = [];
  let y = margin;
  let topUsed = 0;

  /* --- Zone haute : désignation, puis référence sous elle.
     La référence reçoit un petit budget propre, jamais écrasé par le nom —
     sur une zone haute resserrée à 20 %, lui laisser une part PROPORTIONNELLE
     du nom ne lui laissait souvent pas la place d'exister (la police plancher
     dépassait alors la part restante, chevauchant la zone prix). --- */
  if (hasTop) {
    let zoneY = y;
    const skuH = hasSku
      ? Math.max(MIN_FONT_MM * LINE_HEIGHT * 1.15, Math.min(usableH * 0.1, topZoneH0 * 0.45))
      : 0;
    const nameH = Math.max(0, topZoneH0 - skuH);
    if (hasName) {
      const fit = fitText(p.name, usableW, nameH, true, NAME_MAX_LINES, Math.min(nameH, usableH * 0.5) * emph('name'));
      const used = fit.lines.length * fit.fontMm * LINE_HEIGHT;
      blocks.push({
        kind: 'name', lines: fit.lines,
        xMm: xLeft, yMm: zoneY, wMm: usableW, hMm: used,
        fontMm: fit.fontMm, bold: true,
      });
      zoneY += used + (hasSku ? fit.fontMm * 0.3 : 0);
    }
    if (hasSku) {
      const fit = fitText(p.sku!, usableW, skuH, false, 1, Math.min(skuH, usableH * 0.11) * emph('sku'));
      blocks.push({
        kind: 'sku', lines: fit.lines,
        xMm: xLeft, yMm: zoneY, wMm: usableW, hMm: fit.fontMm * LINE_HEIGHT,
        fontMm: fit.fontMm, bold: false,
      });
      zoneY += fit.fontMm * LINE_HEIGHT;
    }
    topUsed = zoneY - y;
  }
  // La zone haute ne grossit qu'en cas de dépassement (police plancher sur un
  // tout petit format) — jamais moins que prévu, jamais de chevauchement.
  const topZoneH = Math.max(topZoneH0, topUsed);
  y += topZoneH;
  // Le prix récupère ce que la zone haute a RÉELLEMENT laissé.
  const priceZoneH = Math.max(0, usableH * priceShare - (topZoneH - topZoneH0));

  /* --- Zone prix : L'ÉLÉMENT DOMINANT — centré, quasiment toute la largeur,
     ajusté d'abord pour la largeur disponible (donc automatiquement plus
     petit pour un prix à 4 chiffres qu'à 1), plafonné par la hauteur de zone
     pour ne jamais déborder. --- */
  if (hasPrice) {
    const priceMaxW = usableW * PRICE_WIDTH_RATIO;
    const text = formatEUR(disc ?? p.sale_price_ttc);

    let oldFit: ReturnType<typeof fitText> | null = null;
    let oldUsed = 0;
    if (disc != null) {
      oldFit = fitText(
        formatEUR(p.sale_price_ttc), priceMaxW, priceZoneH * 0.3, false, 1,
        Math.min(priceZoneH * 0.24, usableH * 0.12),
      );
      oldUsed = oldFit.fontMm * LINE_HEIGHT;
    }

    const mainMaxH = Math.max(MIN_FONT_MM * LINE_HEIGHT, priceZoneH - oldUsed);
    const textEm = estimateWidthMm(text, 1, true);
    const widthFont = textEm > 0 ? priceMaxW / textEm : mainMaxH / LINE_HEIGHT;
    const heightFont = mainMaxH / LINE_HEIGHT;
    const mainFont = Math.max(MIN_FONT_MM, Math.min(widthFont, heightFont) * emph('price'));
    const mainUsed = mainFont * LINE_HEIGHT;

    const groupTop = y + Math.max(0, (priceZoneH - (mainUsed + oldUsed)) / 2);
    if (oldFit) {
      blocks.push({
        kind: 'price-old', lines: oldFit.lines,
        xMm: xLeft, yMm: groupTop, wMm: usableW, hMm: oldUsed,
        fontMm: oldFit.fontMm, bold: false, strike: true,
      });
    }
    blocks.push({
      kind: 'price', lines: [text],
      xMm: xLeft, yMm: groupTop + oldUsed, wMm: usableW, hMm: mainUsed,
      fontMm: mainFont, bold: true,
    });
  }
  y += priceZoneH;

  /* --- Séparateur sous le prix : 94 % de la largeur, marges latérales
     égales — ferme la composition même quand le QR est masqué. --- */
  if (hasPrice) {
    // 94 % de la largeur TOTALE de l'étiquette (pas seulement la zone utile) :
    // demande explicite, le trait déborde donc légèrement vers les côtés par
    // rapport au texte, qui lui reste dans les marges.
    const sepW = W * 0.94;
    blocks.push({
      kind: 'separator', lines: [],
      xMm: (W - sepW) / 2, yMm: y, wMm: sepW, hMm: 0,
      fontMm: 0, bold: false,
    });
  }

  /* --- QR, bas-droite : carré, hauteur ≈ 25 % de la hauteur TOTALE, marge
     blanche autour (il reste dans la zone basse, au-dessus de la marge de
     fuite où l'entraînement du média peut rogner). --- */
  if (hasCode) {
    const bottomZoneH = usableH * bottomShare;
    const qrSize = Math.max(4, Math.min(bottomZoneH - 0.6, usableW, H * QR_HEIGHT_RATIO * emph('barcode')));
    blocks.push({
      kind: 'barcode', lines: [],
      xMm: xLeft + usableW - qrSize, yMm: H - marginBottom - qrSize,
      wMm: qrSize, hMm: qrSize, fontMm: 0, bold: false,
    });
  }

  return { widthMm: W, heightMm: H, marginMm: margin, marginBottomMm: marginBottom, blocks };
}
