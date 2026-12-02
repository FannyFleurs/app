import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * N° de service Chorus Pro (collectivités, customers.public_service_code) :
 * déjà saisissable sur la fiche client, mais jamais repris sur le PDF de
 * facture — une facture adressée à une collectivité sans ce numéro reste
 * injustifiable par le service destinataire côté Chorus. Affiché sous le
 * SIRET, dans le bloc client. Vérifié par lecture de source (PDFKit dessine
 * dans des flux compressés, pas inspectables par une simple recherche de
 * texte sur le buffer — voir invoice-pdf-pagination.test.ts).
 */
describe('invoice-pdf.ts — n° de service Chorus sous le SIRET (bloc client)', () => {
  const src = readFileSync('lib/services/invoice-pdf.ts', 'utf8');

  it('InvoicePartyInfo porte public_service_code (client uniquement)', () => {
    expect(src).toMatch(/public_service_code\?: string \| null;/);
  });

  it('dessiné seulement si renseigné, juste après le SIRET et avant la TVA intra.', () => {
    const siretIdx = src.indexOf("if (customer.siret) doc.text(`SIRET");
    const serviceIdx = src.indexOf('if (customer.public_service_code)');
    const vatIdx = src.indexOf("if (customer.vat_number) doc.text(`TVA intra.");
    expect(siretIdx).toBeGreaterThan(-1);
    expect(serviceIdx).toBeGreaterThan(-1);
    expect(vatIdx).toBeGreaterThan(-1);
    expect(siretIdx).toBeLessThan(serviceIdx);
    expect(serviceIdx).toBeLessThan(vatIdx);
  });

  it('le complément d\'adresse (line2) client est aussi dessiné, entre line1 et code postal/ville', () => {
    const line1Idx = src.indexOf('if (customer.address?.line1)');
    const line2Idx = src.indexOf('if (customer.address?.line2)');
    const zipIdx = src.indexOf('if (customer.address?.zip || customer.address?.city)');
    expect(line1Idx).toBeLessThan(line2Idx);
    expect(line2Idx).toBeLessThan(zipIdx);
  });
});

describe('Les deux générateurs de facture transmettent public_service_code et address.line2', () => {
  for (const f of ['app/api/invoices/[id]/pdf/route.ts', 'lib/services/pdf-builders.ts']) {
    it(`${f} sélectionne c.public_service_code et le passe à renderInvoicePdf`, () => {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toMatch(/c\.public_service_code AS customer_service_code/);
      expect(src, f).toMatch(/public_service_code: r\.customer_service_code/);
    });
  }
});
