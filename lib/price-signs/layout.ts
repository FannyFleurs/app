export type PriceSignPaperSize = 'A4' | 'A5';

export interface PaperDimensions {
  widthMm: number;
  heightMm: number;
  /** Marge de page (impression ET aperçu — même géométrie des deux côtés). */
  marginMm: number;
  /** Disposition de la grille d'affiches sur une page. */
  cols: number;
  rows: number;
}

/**
 * 2 colonnes pour les deux formats (mise en page cohérente, seule la hauteur
 * change) : 8 affiches/page en A4 (≈95×67mm pièce), 6 en A5 (≈64×60mm pièce) —
 * assez grand pour rester lisible en rayon, assez dense pour ne pas gâcher de
 * papier.
 */
export const PRICE_SIGN_PAPERS: Record<PriceSignPaperSize, PaperDimensions> = {
  A4: { widthMm: 210, heightMm: 297, marginMm: 10, cols: 2, rows: 4 },
  A5: { widthMm: 148, heightMm: 210, marginMm: 10, cols: 2, rows: 3 },
};

export function signsPerPage(paper: PriceSignPaperSize): number {
  const d = PRICE_SIGN_PAPERS[paper];
  return d.cols * d.rows;
}

/** Découpe la liste d'articles en pages pleines selon le format choisi — la
 *  dernière page garde ses cases restantes vides (gérées côté rendu). */
export function paginateSigns<T>(items: T[], paper: PriceSignPaperSize): T[][] {
  const perPage = signsPerPage(paper);
  if (items.length === 0) return [];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage));
  }
  return pages;
}
