import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * L'email du client ne doit plus apparaître dans le bloc « FACTURÉ À » de la
 * facture PDF (demande explicite) — l'email de l'ÉMETTEUR (la boutique),
 * lui, reste affiché : ce sont deux choses différentes.
 */
describe('invoice-pdf.ts — plus d\'email client sur la facture', () => {
  const src = readFileSync('lib/services/invoice-pdf.ts', 'utf8');

  it("aucun doc.text(customer.email", () => {
    expect(src).not.toMatch(/customer\.email/);
  });

  it("l'email de l'émetteur (la boutique), lui, reste affiché", () => {
    expect(src).toMatch(/if \(emitter\.email\) doc\.text\(emitter\.email\);/);
  });
});
