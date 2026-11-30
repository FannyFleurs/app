import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PRICE_SIGN_FONTS, DEFAULT_PRICE_SIGN_FONT_KEY, findPriceSignFont, priceSignFontFaceCss } from '@/lib/price-signs/fonts';

const FONTS_DIR = join(process.cwd(), 'public', 'fonts', 'price-signs');

/**
 * Chaque police listée doit réellement exister sous public/fonts/price-signs
 * — sinon le sélecteur propose une police qui ne se charge jamais (repli
 * silencieux sur la police système, aperçu et impression ne correspondant
 * plus à ce qui a été choisi).
 */
describe('Affiches prix — registre des polices', () => {
  it('propose environ une dizaine de polices', () => {
    expect(PRICE_SIGN_FONTS.length).toBeGreaterThanOrEqual(8);
    expect(PRICE_SIGN_FONTS.length).toBeLessThanOrEqual(12);
  });

  it('chaque fichier de police référencé existe réellement', () => {
    for (const f of PRICE_SIGN_FONTS) {
      expect(existsSync(join(FONTS_DIR, f.regularFile)), f.regularFile).toBe(true);
      if (f.boldFile) {
        expect(existsSync(join(FONTS_DIR, f.boldFile)), f.boldFile).toBe(true);
      }
    }
  });

  it('chaque police a une licence (OFL) présente à côté des fichiers', () => {
    const licenseFiles = PRICE_SIGN_FONTS.map((f) => f.regularFile.split('-')[0]);
    for (const base of licenseFiles) {
      const hasLicense = existsSync(join(FONTS_DIR, `${base}-OFL.txt`));
      expect(hasLicense, `${base}-OFL.txt`).toBe(true);
    }
  });

  it('les clés et les noms de famille CSS sont uniques (pas deux polices qui s\'écrasent)', () => {
    expect(new Set(PRICE_SIGN_FONTS.map((f) => f.key)).size).toBe(PRICE_SIGN_FONTS.length);
    expect(new Set(PRICE_SIGN_FONTS.map((f) => f.family)).size).toBe(PRICE_SIGN_FONTS.length);
  });

  it('la police par défaut existe bien dans le registre', () => {
    expect(PRICE_SIGN_FONTS.some((f) => f.key === DEFAULT_PRICE_SIGN_FONT_KEY)).toBe(true);
  });

  it('findPriceSignFont retombe sur la première police pour une clé inconnue', () => {
    expect(findPriceSignFont('inexistante')).toEqual(PRICE_SIGN_FONTS[0]);
  });

  it('le CSS généré déclare une @font-face par police, et par graisse quand elle existe', () => {
    const css = priceSignFontFaceCss();
    for (const f of PRICE_SIGN_FONTS) {
      expect(css).toContain(`font-family: '${f.family}'`);
      expect(css).toContain(`/fonts/price-signs/${f.regularFile}`);
      if (f.boldFile) expect(css).toContain(`/fonts/price-signs/${f.boldFile}`);
    }
  });
});
