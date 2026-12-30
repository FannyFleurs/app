import QRCode from 'qrcode';
import { barcodeSvg } from './barcode';
import { estimateWidthMm, wrap } from './label-layout';
import { formatEUR } from './money';

/**
 * Étiquette d'opération commerciale (soldes, déstockage…) : gabarit FIXE,
 * distinct du moteur générique (label-print.ts/label-layout.ts) utilisé par
 * la page Étiquettes classique — ne touche à rien de cette dernière.
 *
 * Disposition (maquette validée) : bandeau vertical 1 cm à gauche (nom de
 * l'opération + date, l'un à côté de l'autre, tous deux pivotés) ; article en
 * haut ; prix au centre (taux, prix barré, prix soldé) ; QR ou EAN en bas à
 * droite.
 */

export interface PromoLabelProduct {
  name: string;
  barcode: string | null;
  sale_price_ttc: number;
  /** Taux de remise de CETTE ligne (%), pas un objet discount_type/value : la
   *  page règle le taux article par article, toujours en pourcentage. */
  discountPct: number;
}

export interface PromoLabelSettings {
  /** Dimensions de l'étiquette en millimètres (50 × 30 par défaut). */
  widthMm: number;
  heightMm: number;
  /** Mot affiché dans le bandeau (ex. SOLDES, DÉSTOCKAGE) — saisi sur la page. */
  opName: string;
  /** Période déjà formatée pour affichage (ex. « Du 01/07 au 31/08 »). */
  dateLabel: string;
  codeKind: 'qr' | 'ean13';
}

export const PROMO_LABEL_DEFAULTS: Omit<PromoLabelSettings, 'opName' | 'dateLabel'> = {
  widthMm: 50,
  heightMm: 30,
  codeKind: 'qr',
};

function discountedPrice(p: PromoLabelProduct): number {
  const raw = p.sale_price_ttc * (1 - p.discountPct / 100);
  return Math.round(Math.max(0, raw) * 100) / 100;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Pivote un bloc de texte (lecture bas → haut) centré sur (xMm, yMm). */
function verticalTextHtml(text: string, xMm: number, yMm: number, fontMm: number, bold: boolean, color: string): string {
  const style = [
    `position:absolute`, `left:${xMm}mm`, `top:${yMm}mm`,
    `transform:translate(-50%,-50%) rotate(-90deg)`, `white-space:nowrap`,
    `font-size:${fontMm}mm`, bold ? 'font-weight:700' : 'font-weight:400', `color:${color}`,
  ].join(';');
  return `<div style="${style}">${escapeHtml(text)}</div>`;
}

async function codeHtml(p: PromoLabelProduct, kind: 'qr' | 'ean13', xMm: number, yMm: number): Promise<string> {
  if (!p.barcode) return '';
  if (kind === 'ean13') {
    const wMm = 11, hMm = 3.6; // bandes + chiffres
    const svg = barcodeSvg(p.barcode, { module: 2, height: 30 });
    if (!svg) return '';
    const sized = svg.replace('<svg', '<svg preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block"');
    return `<div style="position:absolute;right:${xMm}mm;bottom:${yMm}mm;width:${wMm}mm;height:${hMm}mm">${sized}</div>`;
  }
  const sizeMm = 7.5;
  let svg: string;
  try {
    svg = await QRCode.toString(p.barcode, { type: 'svg', margin: 0 });
  } catch {
    return '';
  }
  const sized = svg.replace('<svg', '<svg preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block"');
  return `<div style="position:absolute;right:${xMm}mm;bottom:${yMm}mm;width:${sizeMm}mm;height:${sizeMm}mm">${sized}</div>`;
}

export async function promoLabelHtml(p: PromoLabelProduct, s: PromoLabelSettings): Promise<string> {
  const W = s.widthMm, H = s.heightMm;
  const stripW = Math.min(W * 0.3, 10); // 1 cm par défaut, jamais plus de 30 % de la largeur sur un petit format
  const insetRight = 1.2;
  const mainLeft = stripW + 1.5;
  const mainW = W - mainLeft - insetRight;

  // Bandeau vertical : nom de l'opération + date, côte à côte, centrés en hauteur.
  const opFontMm = Math.min(3.4, stripW * 0.36);
  const dateFontMm = 1.3; // volontairement sous le seuil de lisibilité normal : repère, pas à lire de loin.
  const strip = [
    `<div style="position:absolute;left:0;top:0;width:${stripW}mm;height:${H}mm;border-right:0.2mm solid #D8D4C8"></div>`,
    verticalTextHtml(s.opName.toUpperCase(), stripW * 0.35, H / 2, opFontMm, true, '#B3261E'),
    verticalTextHtml(s.dateLabel, stripW * 0.72, H / 2, dateFontMm, false, '#6B6B63'),
  ].join('');

  // Article, en haut de la zone principale, sur 2 lignes maximum à taille fixe.
  const nameFontMm = 2.1;
  const nameLines = wrap(p.name, nameFontMm, true, mainW, 2)
    ?? [(() => {
      let cut = '';
      for (const ch of p.name) {
        if (estimateWidthMm(`${cut}${ch}…`, nameFontMm, true) > mainW) break;
        cut += ch;
      }
      return cut ? `${cut}…` : p.name;
    })()];
  const name = `<div style="position:absolute;left:${mainLeft}mm;top:1.6mm;width:${mainW}mm;text-align:center;font-size:${nameFontMm}mm;font-weight:700;line-height:1.15;color:#1C2B2B">${
    nameLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')
  }</div>`;

  // Prix, centré : taux, prix barré, prix soldé.
  const solde = discountedPrice(p);
  const priceTop = H * 0.34;
  const price = `<div style="position:absolute;left:${mainLeft}mm;top:${priceTop}mm;width:${mainW}mm;display:flex;flex-direction:column;align-items:center;gap:0.5mm">
<span style="background:#B3261E;color:#fff;font-size:1.9mm;font-weight:700;padding:0.3mm 1.4mm;border-radius:0.4mm">−${Math.round(p.discountPct)}%</span>
<span style="font-size:1.8mm;color:#8a8a7c;text-decoration:line-through">${formatEUR(p.sale_price_ttc)}</span>
<span style="font-size:4mm;font-weight:700;color:#1C2B2B;line-height:1">${formatEUR(solde)}</span>
</div>`;

  const code = await codeHtml(p, s.codeKind, insetRight, 1.6);

  return `<div style="position:relative;width:${W}mm;height:${H}mm;overflow:hidden;font-family:Arial,Helvetica,sans-serif">${strip}${name}${price}${code}</div>`;
}

/**
 * Document HTML imprimable pour une liste d'articles d'opération commerciale,
 * chacun avec sa quantité et son propre taux de remise.
 */
export async function buildPromoLabelsDocument(
  entries: Array<{ product: PromoLabelProduct; qty: number }>,
  settings: PromoLabelSettings,
): Promise<string> {
  const w = settings.widthMm, h = settings.heightMm;
  const labels: string[] = [];
  for (const { product, qty } of entries) {
    const n = Math.max(1, Math.min(200, Math.round(qty || 0)));
    const html = await promoLabelHtml(product, settings);
    for (let i = 0; i < n; i++) labels.push(html);
  }
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Étiquettes</title>
<style>
@font-face { font-family: 'LabelPrint'; font-weight: 400;
  src: url('${origin}/fonts/Arimo-Regular.ttf') format('truetype'); }
@font-face { font-family: 'LabelPrint'; font-weight: 700;
  src: url('${origin}/fonts/Arimo-Bold.ttf') format('truetype'); }
@page { size: ${w}mm ${h}mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
.lbl { page-break-after: always; font-family: LabelPrint, Arial, Helvetica, sans-serif; }
.lbl:last-child { page-break-after: auto; }
</style></head>
<body onload="window.print()" onafterprint="window.close()">${labels.map((l) => `<div class="lbl">${l}</div>`).join('')}</body></html>`;
}
