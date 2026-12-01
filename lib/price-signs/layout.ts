export type PriceSignPaperSize = 'A4' | 'A5';

export interface PaperDimensions {
  widthMm: number;
  heightMm: number;
  /** Marge de page (impression ET aperçu — même géométrie des deux côtés). */
  marginMm: number;
  /** Hauteur d'une ligne (article à gauche, prix à droite), bordure comprise. */
  rowHeightMm: number;
}

/**
 * Vue liste (une ligne par article, nom à gauche, prix à droite) — pas une
 * grille de pavés : c'était illisible une fois imprimé (cases vides,
 * pointillés de découpe sans raison d'être pour une simple liste de prix).
 */
export const PRICE_SIGN_PAPERS: Record<PriceSignPaperSize, PaperDimensions> = {
  A4: { widthMm: 210, heightMm: 297, marginMm: 15, rowHeightMm: 11 },
  A5: { widthMm: 148, heightMm: 210, marginMm: 12, rowHeightMm: 10 },
};

export function signsPerPage(paper: PriceSignPaperSize): number {
  const d = PRICE_SIGN_PAPERS[paper];
  return Math.floor((d.heightMm - 2 * d.marginMm) / d.rowHeightMm);
}

/** Découpe la liste d'articles en pages pleines selon le format choisi — la
 *  dernière page garde ses lignes restantes vides (gérées côté rendu). */
export function paginateSigns<T>(items: T[], paper: PriceSignPaperSize): T[][] {
  const perPage = signsPerPage(paper);
  if (items.length === 0) return [];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage));
  }
  return pages;
}
