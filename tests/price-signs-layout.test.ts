import { describe, it, expect } from 'vitest';
import { signsPerPage, paginateSigns, PRICE_SIGN_PAPERS } from '@/lib/price-signs/layout';

describe('Affiches prix — pagination A4/A5 (vue liste)', () => {
  it('calcule le nombre de lignes par page à partir de la hauteur utile et de la hauteur de ligne', () => {
    const a4 = PRICE_SIGN_PAPERS.A4;
    const a5 = PRICE_SIGN_PAPERS.A5;
    expect(signsPerPage('A4')).toBe(Math.floor((a4.heightMm - 2 * a4.marginMm) / a4.rowHeightMm));
    expect(signsPerPage('A5')).toBe(Math.floor((a5.heightMm - 2 * a5.marginMm) / a5.rowHeightMm));
    // A5 est plus petit que A4 : forcément moins de lignes par page.
    expect(signsPerPage('A5')).toBeLessThan(signsPerPage('A4'));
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
    const perPage = signsPerPage('A4');
    const items = Array.from({ length: perPage + 2 }, (_, i) => i);
    const pages = paginateSigns(items, 'A4');
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(perPage);
    expect(pages[1]).toEqual([perPage, perPage + 1]);
  });

  it('un remplissage EXACT d\'une page ne crée pas de page vide supplémentaire', () => {
    const perPage = signsPerPage('A5');
    const items = Array.from({ length: perPage }, (_, i) => i);
    expect(paginateSigns(items, 'A5')).toHaveLength(1);
  });
});
