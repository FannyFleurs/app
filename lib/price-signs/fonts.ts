/**
 * Polices disponibles pour les affiches prix (page `/price-signs`).
 * Fichiers auto-hébergés sous `public/fonts/price-signs/` (licence SIL Open
 * Font License — voir les `*-OFL.txt` du même dossier) : aucune dépendance
 * réseau au chargement, comme les polices d'étiquettes (Arimo).
 */
export interface PriceSignFont {
  key: string;
  /** Nom affiché dans le sélecteur. */
  label: string;
  /** `font-family` utilisé dans le CSS (doit matcher les @font-face). */
  family: string;
  /** Fichier de la graisse normale, sous public/fonts/price-signs/. */
  regularFile: string;
  /** Fichier gras, si la police en fournit un. Sinon la taille du prix
   *  compense (pas de gras synthétique, souvent moche sur un fichier qui n'en
   *  a pas). */
  boldFile: string | null;
}

export const PRICE_SIGN_FONTS: PriceSignFont[] = [
  { key: 'work-sans', label: 'Work Sans', family: 'PriceSign-WorkSans', regularFile: 'WorkSans-Regular.ttf', boldFile: 'WorkSans-Bold.ttf' },
  { key: 'lora', label: 'Lora', family: 'PriceSign-Lora', regularFile: 'Lora-Regular.ttf', boldFile: 'Lora-Bold.ttf' },
  { key: 'italiana', label: 'Italiana', family: 'PriceSign-Italiana', regularFile: 'Italiana-Regular.ttf', boldFile: null },
  { key: 'outfit', label: 'Outfit', family: 'PriceSign-Outfit', regularFile: 'Outfit-Regular.ttf', boldFile: 'Outfit-Bold.ttf' },
  { key: 'libre-baskerville', label: 'Libre Baskerville', family: 'PriceSign-LibreBaskerville', regularFile: 'LibreBaskerville-Regular.ttf', boldFile: null },
  { key: 'handwritten', label: 'Manuscrite', family: 'PriceSign-Handwritten', regularFile: 'NothingYouCouldDo-Regular.ttf', boldFile: null },
  { key: 'young-serif', label: 'Young Serif', family: 'PriceSign-YoungSerif', regularFile: 'YoungSerif-Regular.ttf', boldFile: null },
  { key: 'poiret-one', label: 'Poiret One', family: 'PriceSign-PoiretOne', regularFile: 'PoiretOne-Regular.ttf', boldFile: null },
  { key: 'bricolage', label: 'Bricolage Grotesque', family: 'PriceSign-Bricolage', regularFile: 'BricolageGrotesque-Regular.ttf', boldFile: 'BricolageGrotesque-Bold.ttf' },
  { key: 'mono', label: 'IBM Plex Mono', family: 'PriceSign-Mono', regularFile: 'IBMPlexMono-Regular.ttf', boldFile: 'IBMPlexMono-Bold.ttf' },
];

export const DEFAULT_PRICE_SIGN_FONT_KEY = 'work-sans';

export function findPriceSignFont(key: string): PriceSignFont {
  return PRICE_SIGN_FONTS.find((f) => f.key === key) ?? PRICE_SIGN_FONTS[0]!;
}

/** Une déclaration `@font-face` par police (et par graisse quand elle existe). */
export function priceSignFontFaceCss(): string {
  return PRICE_SIGN_FONTS.map((f) => {
    const regular = `@font-face { font-family: '${f.family}'; font-weight: 400; font-display: swap; src: url('/fonts/price-signs/${f.regularFile}') format('truetype'); }`;
    const bold = f.boldFile
      ? `@font-face { font-family: '${f.family}'; font-weight: 700; font-display: swap; src: url('/fonts/price-signs/${f.boldFile}') format('truetype'); }`
      : '';
    return [regular, bold].filter(Boolean).join('\n');
  }).join('\n');
}
