import { describe, it, expect } from 'vitest';
import { signsPerPage, paginateSigns, PRICE_SIGN_PAPERS } from '@/lib/price-signs/layout';

describe('Affiches prix — pagination A4/A5', () => {
  it('8 affiches par page en A4 (2×4), 6 en A5 (2×3)', () => {
    expect(signsPerPage('A4')).toBe(8);
    expect(signsPerPage('A5')).toBe(6);
  });

  it('liste vide : aucune page', () => {
    expect(paginateSigns([], 'A4')).toEqual([]);
  });

  it('une sélection tenant sur une page ne crée qu\'une page, non pleine', () => {
    const items = Array.from({ length: 3 }, (_, i) => i);
    const pages = paginateSigns(items, 'A4');
    expect(pages).toEqual([[0, 1, 2]]);
  });

  it('une sélection dépassant une page se répartit sur plusieurs, la dernière peut être incomplète', () => {
    const items = Array.from({ length: 10 }, (_, i) => i); // A4 : 8/page
    const pages = paginateSigns(items, 'A4');
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(8);
    expect(pages[1]).toEqual([8, 9]);
  });

  it('un remplissage EXACT d\'une page ne crée pas de page vide supplémentaire', () => {
    const items = Array.from({ length: 6 }, (_, i) => i); // A5 : 6/page pile
    expect(paginateSigns(items, 'A5')).toHaveLength(1);
  });

  it('2 colonnes pour les deux formats — seule la hauteur de grille change', () => {
    expect(PRICE_SIGN_PAPERS.A4.cols).toBe(2);
    expect(PRICE_SIGN_PAPERS.A5.cols).toBe(2);
    expect(PRICE_SIGN_PAPERS.A4.rows).not.toBe(PRICE_SIGN_PAPERS.A5.rows);
  });
});
