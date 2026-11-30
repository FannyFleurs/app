import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Câblage de l'alerte doublon dans CustomerFormModal.tsx : pas de rendu
 * complet en test pour ce composant partagé (caisse + back-office), on
 * vérifie le câblage exact sur la source — même convention que pour
 * CashRegister.tsx (voir caisse-line-qty-discount.test.ts).
 */
describe('Alerte doublon client — CustomerFormModal.tsx', () => {
  const src = readFileSync('components/CustomerFormModal.tsx', 'utf8');

  it("ne vérifie les doublons qu'à la création réelle — jamais en modification, jamais en mode école", () => {
    expect(src).toMatch(/if \(!customer && !localOnly && !opts\?\.skipDuplicateCheck\)/);
  });

  it('interroge /api/customers/duplicates avant toute écriture', () => {
    const idx = src.indexOf('/api/customers/duplicates');
    expect(idx).toBeGreaterThan(-1);
    const createIdx = src.indexOf("fetch(url, {");
    expect(createIdx).toBeGreaterThan(idx); // la vérification précède la création/modification réelle
  });

  it('un doublon trouvé affiche le panneau au lieu de créer (retour avant le fetch de création)', () => {
    const block = src.slice(src.indexOf('/api/customers/duplicates'), src.indexOf('/api/customers/duplicates') + 600);
    expect(block).toMatch(/if \(found\.length > 0\) \{ setDuplicates\(found\); return; \}/);
  });

  it('« Sélectionner cette fiche » renvoie directement l\'id existant au parent, sans créer', () => {
    expect(src).toMatch(/onClick=\{\(\) => onSaved\(d\.id\)\}/);
  });

  it('« Créer quand même » referme le panneau et relance submit en court-circuitant la vérification', () => {
    expect(src).toMatch(/setDuplicates\(null\); void submit\(\{ skipDuplicateCheck: true \}\); \}/);
  });

  it('« Modifier les informations » referme le panneau sans rien envoyer', () => {
    expect(src).toMatch(/onClick=\{\(\) => setDuplicates\(null\)\}/);
  });
});
