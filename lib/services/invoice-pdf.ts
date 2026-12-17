import path from 'node:path';
import PDFDocument from 'pdfkit';
import { formatEurPdf } from './money';
import type { InvoiceSaleGroup } from './invoice-lines';
import {
  invoicePaymentMethodLabel, lineDiscountHt, totalDiscountHt,
} from './invoice-discount';

// Arimo (métriques compatibles Arial), déjà utilisée pour l'impression des
// étiquettes et des tickets thermiques — remplace la police de base de
// pdfkit (Helvetica), rendue grossièrement par la plupart des lecteurs PDF.
const FONTS_DIR = path.join(process.cwd(), 'assets', 'fonts');

/** Formate une date (string 'YYYY-MM-DD', ISO ou Date) en jj/mm/aaaa. '—' si vide. */
function fmtDate(d: string | null | undefined): string {
  if (!d) return '—';
  const s = String(d);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? '—' : dt.toLocaleDateString('fr-FR');
}

export interface InvoicePdfData {
  number: string;
  invoice_type: string;
  status: string;
  issue_date: string;
  service_date: string | null;
  due_date: string | null;
  total_ht: number;
  total_tva: number;
  total_ttc: number;
  tva_breakdown: { rate: number; base_ht: number; tva: number; ttc: number }[];
  payment_terms: string | null;
  legal_mentions: string | null;
  notes?: string | null;
  lines: Array<{
    label: string;
    quantity: number;
    unit_price_ht: number;
    discount_pct: number;
    /** Remise de la ligne en euros TTC (0 / absent si aucune). */
    discount_amount?: number;
    tax_rate: number;
    line_ht: number;
    line_tva: number;
    line_ttc: number;
  }>;
  /**
   * Lignes regroupées par vente d'origine. Quand il y a plus d'un groupe
   * (facture de période), chaque vente est affichée sur un fond gris clair
   * alterné avec l'en-tête de son ticket. Le commentaire éventuel de chaque
   * vente est imprimé au sein de ses lignes. Optionnel : à défaut on retombe
   * sur `lines` (un seul groupe).
   */
  groups?: InvoiceSaleGroup[];
  /** Mode de règlement (libellé) — ex. « Espèces + Carte bancaire », « En compte ». */
  payment_method?: string | null;
  /** Date de règlement (facture acquittée), YYYY-MM-DD/ISO. */
  paid_at?: string | null;
  fiscal_hash: string | null;
}

export interface InvoicePartyInfo {
  name: string;
  legal_name?: string;
  siret?: string | null;
  vat_number?: string | null;
  address?: { line1?: string; line2?: string; zip?: string; city?: string } | null;
  email?: string | null;
  phone?: string | null;
  // Client uniquement : n° de service Chorus Pro (secteur public), affiché
  // sous le SIRET — sans lui, une facture adressée à une collectivité reste
  // injustifiable par le service destinataire et risque le rejet Chorus.
  public_service_code?: string | null;
  // Émetteur uniquement : mentions légales de pied de facture.
  capital_social?: string | null;
  ape_code?: string | null;
  // Émetteur uniquement : coordonnées bancaires (RIB) à afficher.
  bank?: {
    show: boolean;
    holder?: string;
    name?: string;
    iban?: string;
    bic?: string;
  } | null;
}

/**
 * Construit l'émetteur d'une facture : nom / adresse / téléphone repris du
 * paramétrage ticket de la BOUTIQUE (ex. « Plante Verte »), avec repli sur
 * l'organisation. Le pied légal (raison sociale, SIRET, capital, APE, TVA)
 * reste toujours celui de l'organisation.
 */
export function buildInvoiceEmitter(
  rs: {
    shop_name?: string | null; address_line1?: string | null;
    address_zip_city?: string | null; phone?: string | null;
  } | null,
  org: {
    org_name: string; org_legal: string; org_siret: string | null; org_vat: string | null;
    org_capital: string | null; org_ape: string | null;
    org_address: { line1?: string; zip?: string; city?: string } | null;
    org_contact: { email?: string; phone?: string } | null;
  },
  bank: { show: boolean; holder: string; name: string; iban: string; bic: string },
): InvoicePartyInfo {
  const shopName = rs?.shop_name?.trim();
  const line1 = rs?.address_line1?.trim();
  const zipCity = rs?.address_zip_city?.trim();
  const address = (line1 || zipCity)
    ? { line1: line1 || undefined, zip: '', city: zipCity || undefined }
    : org.org_address;
  return {
    name: shopName || org.org_name,
    legal_name: org.org_legal,
    siret: org.org_siret,
    vat_number: org.org_vat,
    capital_social: org.org_capital,
    ape_code: org.org_ape,
    address,
    email: org.org_contact?.email ?? null,
    phone: rs?.phone?.trim() || org.org_contact?.phone || null,
    bank,
  };
}

export async function renderInvoicePdf(
  invoice: InvoicePdfData,
  emitter: InvoicePartyInfo,
  customer: InvoicePartyInfo,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    doc.registerFont('Arimo', path.join(FONTS_DIR, 'Arimo-Regular.ttf'));
    doc.registerFont('Arimo-Bold', path.join(FONTS_DIR, 'Arimo-Bold.ttf'));
    const chunks: Buffer[] = [];
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Bandeau
    doc.font('Arimo-Bold').fontSize(22).text('FACTURE', 48, 48);
    doc.font('Arimo').fontSize(10).fillColor('#666');
    doc.text(invoice.number, 48, 75);
    doc.fillColor('#000');

    // Bloc émetteur (gauche)
    const blockY = 110;
    doc.font('Arimo-Bold').fontSize(11).text(emitter.name, 48, blockY);
    doc.font('Arimo').fontSize(9);
    if (emitter.legal_name && emitter.legal_name !== emitter.name) doc.text(emitter.legal_name);
    if (emitter.address?.line1) doc.text(emitter.address.line1);
    if (emitter.address?.zip || emitter.address?.city) doc.text(`${emitter.address?.zip ?? ''} ${emitter.address?.city ?? ''}`.trim());
    if (emitter.email) doc.text(emitter.email);
    if (emitter.phone) doc.text(emitter.phone);
    doc.moveDown(0.3);
    if (emitter.siret) doc.text(`SIRET ${emitter.siret}`);
    if (emitter.vat_number) doc.text(`TVA intra. ${emitter.vat_number}`);

    // Bloc client (droite)
    doc.font('Arimo-Bold').fontSize(9).fillColor('#666').text('FACTURÉ À', 340, blockY);
    doc.fillColor('#000').font('Arimo-Bold').fontSize(11).text(customer.name, 340, blockY + 14);
    doc.font('Arimo').fontSize(9);
    if (customer.address?.line1) doc.text(customer.address.line1, 340, doc.y);
    if (customer.address?.line2) doc.text(customer.address.line2, 340, doc.y);
    if (customer.address?.zip || customer.address?.city) doc.text(`${customer.address?.zip ?? ''} ${customer.address?.city ?? ''}`.trim(), 340, doc.y);
    if (customer.siret) doc.text(`SIRET ${customer.siret}`, 340, doc.y);
    if (customer.public_service_code) doc.text(`N° service ${customer.public_service_code}`, 340, doc.y);
    if (customer.vat_number) doc.text(`TVA intra. ${customer.vat_number}`, 340, doc.y);

    // Méta facture (dates) — largeurs fixées pour éviter tout chevauchement.
    const metaY = 220;
    doc.font('Arimo').fontSize(9).fillColor('#666');
    doc.text('Date d\'émission', 48, metaY, { width: 140 });
    doc.text('Date de prestation', 200, metaY, { width: 140 });
    if (invoice.due_date) doc.text('Échéance', 350, metaY, { width: 140 });
    doc.fillColor('#000').font('Arimo-Bold');
    doc.text(fmtDate(invoice.issue_date), 48, metaY + 12, { width: 140 });
    doc.text(fmtDate(invoice.service_date), 200, metaY + 12, { width: 140 });
    if (invoice.due_date) doc.text(fmtDate(invoice.due_date), 350, metaY + 12, { width: 140 });

    // 2ᵉ ligne méta : mode de règlement + date de règlement (si acquittée).
    const meta2Y = metaY + 30;
    const paid = invoice.status === 'paid';
    if (invoice.payment_method || (paid && invoice.paid_at)) {
      doc.font('Arimo').fontSize(9).fillColor('#666');
      if (invoice.payment_method) doc.text('Mode de règlement', 48, meta2Y, { width: 140 });
      if (paid && invoice.paid_at) doc.text('Date de règlement', 200, meta2Y, { width: 140 });
      doc.fillColor('#000').font('Arimo-Bold');
      if (invoice.payment_method) doc.text(invoicePaymentMethodLabel(invoice.payment_method), 48, meta2Y + 12, { width: 140 });
      if (paid && invoice.paid_at) doc.text(fmtDate(invoice.paid_at), 200, meta2Y + 12, { width: 140 });
    }

    const bank = emitter.bank;
    // Remises : total HT des remises de ligne (remise article + part de la
    // remise panier). Affiché dans le bloc des totaux s'il est non nul.
    const allLines = invoice.groups && invoice.groups.length > 0
      ? invoice.groups.flatMap((g) => g.lines)
      : invoice.lines;
    const discountTotalHt = totalDiscountHt(allLines);
    // Hauteur du bloc de pied (totaux, conditions de règlement, mention
    // « acquittée », RIB), mesurée AVANT tout tracé — voir son usage plus
    // bas. `doc.heightOfString` modifie la police/taille courante du
    // document comme `doc.text` ; on la restaure après usage.
    function measureFooterHeight(): number {
      let h = 12 + 14 + invoice.tva_breakdown.length * 13 + 14 + 8 + 28; // hr+Total HT+TVA(s)+Total TVA+hr+TOTAL TTC
      if (discountTotalHt > 0) h += 14 + 14; // Total HT avant remises + Remises
      if (invoice.payment_terms) {
        doc.font('Arimo').fontSize(9);
        h += 12 + doc.heightOfString(invoice.payment_terms, { width: 480 }) + 10;
      }
      if (paid) h += 16;
      if (bank?.show && (bank.iban || bank.holder || bank.name)) {
        const fieldsCount = [bank.holder, bank.name, bank.iban, bank.bic].filter(Boolean).length;
        h += 18 + 16 + 18 + fieldsCount * 26 + 16 + 10; // espace + topPad + titre + champs + bottomPad + marge basse
      }
      if (invoice.legal_mentions) {
        doc.font('Arimo').fontSize(8);
        h += doc.heightOfString(invoice.legal_mentions, { width: 480, align: 'justify' });
      }
      doc.font('Arimo').fontSize(9).fillColor('#000');
      return h;
    }

    // Table des lignes (décalée pour laisser la place à la 2ᵉ ligne méta).
    const tableTop = 300;
    doc.font('Arimo-Bold').fontSize(9).fillColor('#666');
    // Colonnes : la remise de chaque article (HT) a sa propre colonne, de
    // sorte que PU HT x QTÉ - REMISE = TOTAL HT se lit sur la ligne.
    doc.text('DÉSIGNATION', COL.label.x, tableTop);
    doc.text('QTÉ', COL.qty.x, tableTop, { width: COL.qty.w, align: 'right' });
    doc.text('PU HT', COL.unit.x, tableTop, { width: COL.unit.w, align: 'right' });
    doc.text('REMISE', COL.disc.x, tableTop, { width: COL.disc.w, align: 'right' });
    doc.text('TVA', COL.tva.x, tableTop, { width: COL.tva.w, align: 'right' });
    doc.text('TOTAL HT', COL.total.x, tableTop, { width: COL.total.w, align: 'right' });

    drawHr(doc, tableTop + 14);

    // Groupes = lignes par vente d'origine. À défaut (ancienne facture), un
    // seul groupe reprenant `invoice.lines` et le commentaire de la facture.
    const groups: InvoiceSaleGroup[] =
      invoice.groups && invoice.groups.length > 0
        ? invoice.groups
        : [{ saleId: null, receipt: null, notes: invoice.notes ?? null, lines: invoice.lines }];
    // Fond gris alterné + en-têtes de ticket seulement s'il y a plusieurs
    // ventes (facture de période).
    const grouped = groups.length > 1;

    doc.fillColor('#000').font('Arimo').fontSize(9);
    let y = tableTop + 22;
    let gi = 0;
    for (const g of groups) {
      // Mesure la hauteur du groupe (en-tête + lignes + commentaire) pour
      // tracer le fond d'un seul tenant et gérer un saut de page propre.
      const headerH = grouped && g.receipt ? 15 : 0;
      doc.font('Arimo').fontSize(9);
      const lineHeights = g.lines.map(
        (l) => Math.max(doc.heightOfString(l.label, { width: COL.label.w }), 12) + 4,
      );
      const bodyH = lineHeights.reduce((a, b) => a + b, 0);
      let commentH = 0;
      if (g.notes) {
        doc.font('Arimo').fontSize(8.5);
        commentH = doc.heightOfString(`Commentaire : ${g.notes}`, { width: 470 }) + 4;
      }
      const groupH = headerH + bodyH + commentH + (grouped ? 6 : 0);

      // Saut de page si le groupe ne tient pas (sauf s'il est déjà en tête).
      if (y + groupH > 720 && y > tableTop + 22) {
        doc.addPage();
        y = 50;
      }

      // Fond gris clair alterné (2ᵉ, 4ᵉ… vente) pour distinguer chaque vente.
      if (grouped && gi % 2 === 1) {
        doc.rect(44, y - 3, 508, groupH).fill('#F4F4F5');
        doc.fillColor('#000');
      }

      // En-tête de groupe : numéro de ticket de la vente.
      if (grouped && g.receipt) {
        doc.font('Arimo-Bold').fontSize(8).fillColor('#555')
          .text(`Ticket ${g.receipt}`, 48, y, { width: 490 });
        doc.fillColor('#000');
        y += headerH;
      }

      // Lignes de la vente.
      for (let i = 0; i < g.lines.length; i++) {
        const l = g.lines[i]!;
        const startY = y;
        doc.font('Arimo').fontSize(9).fillColor('#000');
        doc.text(l.label, COL.label.x, startY, { width: COL.label.w });
        doc.text(String(l.quantity), COL.qty.x, startY, { width: COL.qty.w, align: 'right' });
        doc.text(formatEurPdf(l.unit_price_ht), COL.unit.x, startY, { width: COL.unit.w, align: 'right' });
        const discHt = lineDiscountHt(l);
        if (discHt > 0) {
          doc.fillColor('#2F6B3F')
            .text(`-${formatEurPdf(discHt)}`, COL.disc.x, startY, { width: COL.disc.w, align: 'right' });
          doc.fillColor('#000');
        }
        doc.text(`${l.tax_rate}%`, COL.tva.x, startY, { width: COL.tva.w, align: 'right' });
        doc.text(formatEurPdf(l.line_ht), COL.total.x, startY, { width: COL.total.w, align: 'right' });
        y = startY + lineHeights[i]!;
      }

      // Commentaire de la vente, imprimé au sein de ses lignes.
      if (g.notes) {
        doc.font('Arimo').fontSize(8.5).fillColor('#444')
          .text(`Commentaire : ${g.notes}`, 56, y, { width: 470 });
        doc.fillColor('#000').font('Arimo');
        y += commentH;
      }

      if (grouped) y += 6;
      gi++;
    }

    // Bloc de pied (totaux, conditions de règlement, RIB, mentions légales) :
    // mesuré d'un seul tenant AVANT de rien dessiner, pour le garder groupé
    // sur une même page plutôt que scindé élément par élément (chacun sur
    // sa propre page dès que `y` dépassait la hauteur de page — le "TOTAL
    // TTC", son montant, les conditions de règlement et le RIB atterrissant
    // chacun, isolés, sur une page quasi vierge).
    const footerH = measureFooterHeight();
    if (y + footerH > 720) {
      doc.addPage();
      y = 50;
    }

    drawHr(doc, y);
    y += 12;

    // Totaux à droite
    doc.font('Arimo').fontSize(10);
    const totalsX = 340;
    const labelW = 100;
    const valueX = 460;
    const valueW = 80;

    if (discountTotalHt > 0) {
      doc.text('Total HT avant remises', totalsX, y, { width: labelW + 20 });
      doc.text(formatEurPdf(invoice.total_ht + discountTotalHt), valueX, y, { width: valueW, align: 'right' });
      y += 14;
      doc.fillColor('#2F6B3F').text('Remises', totalsX, y, { width: labelW });
      doc.text(`-${formatEurPdf(discountTotalHt)}`, valueX, y, { width: valueW, align: 'right' });
      doc.fillColor('#000');
      y += 14;
    }

    doc.text('Total HT', totalsX, y, { width: labelW });
    doc.text(formatEurPdf(invoice.total_ht), valueX, y, { width: valueW, align: 'right' });
    y += 14;

    for (const t of invoice.tva_breakdown) {
      doc.fillColor('#666').text(`TVA ${t.rate}%`, totalsX, y, { width: labelW });
      doc.fillColor('#000').text(formatEurPdf(t.tva), valueX, y, { width: valueW, align: 'right' });
      y += 13;
    }

    doc.fillColor('#000').text('Total TVA', totalsX, y, { width: labelW });
    doc.text(formatEurPdf(invoice.total_tva), valueX, y, { width: valueW, align: 'right' });
    y += 14;

    drawHr(doc, y);
    y += 8;

    doc.font('Arimo-Bold').fontSize(13);
    doc.text('TOTAL TTC', totalsX, y, { width: labelW });
    doc.text(formatEurPdf(invoice.total_ttc), valueX, y, { width: valueW, align: 'right' });
    y += 28;

    // (Le commentaire de chaque vente est désormais imprimé au sein de ses
    // lignes, plus haut dans le tableau.)

    // Conditions
    if (invoice.payment_terms) {
      doc.font('Arimo-Bold').fontSize(9).fillColor('#666').text('CONDITIONS DE RÈGLEMENT', 48, y);
      doc.fillColor('#000').font('Arimo').fontSize(9).text(invoice.payment_terms, 48, y + 12, { width: 480 });
      y = doc.y + 10;
    }

    if (paid) {
      doc.font('Arimo-Bold').fontSize(10).fillColor('#2F6B3F')
         .text(
           invoice.paid_at ? `FACTURE ACQUITTÉE le ${fmtDate(invoice.paid_at)}` : 'FACTURE ACQUITTÉE',
           48, y,
         );
      doc.fillColor('#000');
      y += 16;
    }

    // Coordonnées bancaires (RIB) — si activé pour la boutique. Bloc centré,
    // encadré ; le cadre est dessiné APRÈS le texte, sa hauteur dérivée du
    // point d'arrivée réel (jamais d'une formule devinée à l'avance, qui
    // avait déjà fait tomber le bord du cadre entre l'IBAN et le BIC).
    if (bank?.show && (bank.iban || bank.holder || bank.name)) {
      y += 18; // espace avant le bloc, détaché de la mention « FACTURE ACQUITTÉE ».
      const boxW = 300;
      const boxX = 48 + (480 - boxW) / 2;
      const topPad = 16;
      const bottomPad = 16;
      const fields: [string, string][] = [];
      if (bank.holder) fields.push(['Titulaire', bank.holder]);
      if (bank.name) fields.push(['Banque', bank.name]);
      if (bank.iban) fields.push(['IBAN', bank.iban]);
      if (bank.bic) fields.push(['BIC', bank.bic]);

      const boxTop = y;
      let ty = boxTop + topPad;
      doc.font('Arimo-Bold').fontSize(8).fillColor('#888')
         .text('COORDONNÉES BANCAIRES', boxX, ty, { width: boxW, align: 'center', characterSpacing: 0.6 });
      ty += 18;
      for (const [label, value] of fields) {
        doc.font('Arimo').fontSize(7.5).fillColor('#999')
           .text(label.toUpperCase(), boxX, ty, { width: boxW, align: 'center', characterSpacing: 0.4 });
        ty += 10;
        doc.font(label === 'IBAN' ? 'Arimo-Bold' : 'Arimo').fontSize(label === 'IBAN' ? 10 : 9.5).fillColor('#111')
           .text(value, boxX, ty, { width: boxW, align: 'center' });
        ty += 16;
      }
      doc.fillColor('#000');
      const boxH = (ty - boxTop) - 2 + bottomPad;
      doc.roundedRect(boxX, boxTop, boxW, boxH, 8).strokeColor('#E2E2E2').lineWidth(1).stroke();
      doc.strokeColor('#000');
      y = boxTop + boxH + 10;
    }

    // Mentions légales
    if (invoice.legal_mentions) {
      doc.font('Arimo').fontSize(8).fillColor('#666')
         .text(invoice.legal_mentions, 48, y, { width: 480, align: 'justify' });
      doc.fillColor('#000');
    }

    // Pied : identité légale de l'entreprise (mentions obligatoires).
    const legalBits: string[] = [];
    const legalName = emitter.legal_name || emitter.name;
    if (legalName) legalBits.push(legalName);
    if (emitter.capital_social) legalBits.push(`Capital social ${emitter.capital_social}`);
    if (emitter.siret) legalBits.push(`SIRET ${emitter.siret}`);
    if (emitter.ape_code) legalBits.push(`APE ${emitter.ape_code}`);
    if (emitter.vat_number) legalBits.push(`TVA intra. ${emitter.vat_number}`);
    if (legalBits.length > 0) {
      doc.font('Arimo').fontSize(7.5).fillColor('#888').text(
        legalBits.join(' · '),
        48, 780, { width: 500, align: 'center' },
      );
      doc.fillColor('#000');
    }

    doc.end();
  });
}

/** Colonnes du tableau des lignes (x, largeur), de 48 à 540. */
const COL = {
  label: { x: 48, w: 222 },
  qty: { x: 275, w: 30 },
  unit: { x: 310, w: 58 },
  disc: { x: 372, w: 58 },
  tva: { x: 434, w: 30 },
  total: { x: 468, w: 72 },
} as const;

function drawHr(doc: PDFKit.PDFDocument, y: number) {
  doc.moveTo(48, y).lineTo(548, y).strokeColor('#DDD').lineWidth(0.5).stroke().strokeColor('#000');
}
