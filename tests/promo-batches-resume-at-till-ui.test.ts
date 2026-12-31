import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Le back-office PRÉPARE et ENREGISTRE une opération commerciale, mais ne
 * l'imprime jamais (l'imprimante d'étiquettes est reliée à la caisse, pas à
 * l'ordinateur de back-office) — l'impression se REPREND depuis la page
 * Étiquettes, au poste de caisse de la boutique concernée.
 */
describe('Lots d\'opération commerciale — préparer (back-office) / reprendre à la caisse', () => {
  const promoClient = readFileSync('app/(app)/promotions/PromotionsClient.tsx', 'utf8');
  const labelsManager = readFileSync('app/(app)/labels/LabelsManager.tsx', 'utf8');
  const labelsPage = readFileSync('app/(app)/labels/page.tsx', 'utf8');

  it('le back-office n\'imprime plus (pas de buildPromoLabelsDocument/openPrintWindow)', () => {
    expect(promoClient).not.toMatch(/buildPromoLabelsDocument/);
    expect(promoClient).not.toMatch(/openPrintWindow/);
  });

  it('le bouton du back-office dit "Enregistrer", pas "imprimer"', () => {
    expect(promoClient).toMatch(/Enregistrement…['"]?\s*:\s*`Enregistrer/);
  });

  it('le PATCH du back-office envoie store_id et op_name (nécessaires au lot)', () => {
    expect(promoClient).toMatch(/store_id:\s*storeId/);
    expect(promoClient).toMatch(/op_name:\s*opName/);
  });

  it('le message après enregistrement renvoie vers la caisse, page Étiquettes', () => {
    expect(promoClient).toMatch(/Reprenez l'impression des étiquettes depuis la caisse/);
  });

  it('LabelsManager.tsx reprend les lots en attente et les imprime avec le moteur promo', () => {
    expect(labelsManager).toMatch(/\/api\/products\/promo\/batches/);
    expect(labelsManager).toMatch(/buildPromoLabelsDocument/);
    expect(labelsManager).toMatch(/openPrintWindow/);
  });

  it('marque la catégorie imprimée après impression (PATCH category_id)', () => {
    const idx = labelsManager.indexOf('async function printPromoCategory');
    const end = labelsManager.indexOf('\n  }', idx);
    const fn = labelsManager.slice(idx, end);
    expect(fn).toMatch(/method:\s*'PATCH'/);
    expect(fn).toMatch(/category_id:\s*cat\.category_id/);
  });

  it('ouvre la fenêtre AVANT tout await (sinon la plupart des navigateurs bloquent le popup sans prévenir, et le lot repart quand même marqué imprimé)', () => {
    const idx = labelsManager.indexOf('async function printPromoCategory');
    const end = labelsManager.indexOf('\n  }', idx);
    const fn = labelsManager.slice(idx, end);
    const openIdx = fn.indexOf("window.open('', '_blank'");
    const firstAwaitIdx = fn.indexOf('await fetch(');
    expect(openIdx).toBeGreaterThan(-1);
    expect(firstAwaitIdx).toBeGreaterThan(-1);
    expect(openIdx).toBeLessThan(firstAwaitIdx);
  });

  it('popup bloquée (window.open renvoie null) : message clair, PAS de marquage "imprimé"', () => {
    const idx = labelsManager.indexOf('async function printPromoCategory');
    const end = labelsManager.indexOf('\n  }', idx);
    const fn = labelsManager.slice(idx, end);
    const ifNullIdx = fn.indexOf('if (!promoCloudPrinter && !win)');
    expect(ifNullIdx).toBeGreaterThan(-1);
    const guardBlock = fn.slice(ifNullIdx, fn.indexOf('try {', ifNullIdx));
    expect(guardBlock).toMatch(/bloquée par le navigateur/);
    expect(guardBlock).toMatch(/return;/);
    expect(guardBlock).not.toMatch(/category_id:\s*cat\.category_id/);
  });

  it('une imprimante CloudPRNT configurée pour la boutique est utilisée en priorité (pas de fenêtre de navigateur)', () => {
    const idx = labelsManager.indexOf('async function printPromoCategory');
    const end = labelsManager.indexOf('\n  }', idx);
    const fn = labelsManager.slice(idx, end);
    expect(fn).toMatch(/\/api\/cloudprnt\/print-promo-labels/);
    expect(fn).toMatch(/if \(promoCloudPrinter\)/);
  });

  it('LabelsManager accepte stores/defaultStoreId/lockStoreId (boutique du poste)', () => {
    expect(labelsManager).toMatch(/stores\?:\s*Store\[\];\s*defaultStoreId\?:\s*string;\s*lockStoreId\?:\s*string \| null/);
  });

  it('la page Étiquettes résout la boutique du poste via resolveDeviceStoreId', () => {
    expect(labelsPage).toMatch(/resolveDeviceStoreId/);
    expect(labelsPage).toMatch(/lockStoreId=\{lockStoreId\}/);
  });

  it('imprime CATÉGORIE PAR CATÉGORIE, pas tout le lot d\'un coup (retour terrain)', () => {
    expect(labelsManager).toMatch(/b\.categories\.map\(/);
    expect(labelsManager).not.toMatch(/async function printPromoBatch\b/);
  });

  // Retour terrain (étiquettes CLASSIQUES, pas promo) : l'imprimante
  // CloudPRNT se révèle indisponible seulement au moment d'imprimer (pas au
  // chargement de la page, où elle était détectée active). Reproduit le
  // même piège que printPromoCategory ci-dessus, mais sur printBatchCloud :
  // sans bascule du bouton vers le repli navigateur, l'opérateur restait
  // bloqué sur un bouton « cloud » qui échoue à chaque clic, sans AUCUN
  // moyen d'imprimer sans recharger la page.
  it('printBatchCloud bascule vers le repli navigateur sur NO_PRINTER (ne reste pas scotché sur le bouton cloud)', () => {
    const idx = labelsManager.indexOf('async function printBatchCloud');
    const end = labelsManager.indexOf('\n  }', idx);
    const fn = labelsManager.slice(idx, end);
    expect(fn).toMatch(/if \(j\?\.error === 'NO_PRINTER'\)/);
    const branchIdx = fn.indexOf("if (j?.error === 'NO_PRINTER')");
    const branch = fn.slice(branchIdx, fn.indexOf('} else {', branchIdx));
    expect(branch).toMatch(/setCloudPrinter\(null\)/);
    expect(branch).toMatch(/cliquez à nouveau/);
    // Jamais de repli automatique ici (pas d'appel à printBatch/openPrintWindow
    // dans cette branche) : passé l'await réseau, le geste utilisateur est
    // perdu et la fenêtre serait bloquée silencieusement par le navigateur.
    expect(branch).not.toMatch(/printBatch\(\)|openPrintWindow/);
  });
});
