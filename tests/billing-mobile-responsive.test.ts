import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Demande du 03/12 : la page Facturation était difficile à utiliser sur
 * mobile — liste clients ET détail toujours empilés (il fallait dérouler
 * toute la liste pour atteindre la facturation du client sélectionné,
 * jusqu'à plus de mille clients potentiellement), et solder une facture
 * exigeait de faire défiler un tableau horizontalement pour atteindre le
 * bouton « Solder », en bout de ligne. Gros composant client, sans rendu
 * complet en test (même choix que CashRegister.tsx ailleurs dans ce
 * projet) : on vérifie le câblage exact sur la source.
 */
describe('BillingManager.tsx — bascule liste ↔ détail sur mobile', () => {
  const src = readFileSync('app/(app)/billing/BillingManager.tsx', 'utf8');

  it('la colonne clients (aside) se cache sur mobile dès qu\'un client est sélectionné', () => {
    expect(src).toMatch(/<aside className=\{`border-b md:border-b-0 md:border-r border-border md:overflow-y-auto \$\{\s*selectedId \? 'hidden md:block' : 'block'\s*\}`\}>/);
  });

  it('le détail client n\'apparaît sur mobile qu\'une fois un client sélectionné', () => {
    expect(src).toMatch(/<section className=\{`md:overflow-y-auto p-4 md:p-6 space-y-6 \$\{selectedId \? 'block' : 'hidden md:block'\}`\}>/);
  });

  it('un bouton « Retour à la liste » (mobile uniquement) vide la sélection', () => {
    const matches = src.match(/md:hidden[\w\s-]*inline-flex items-center gap-1\.5 text-sm font-medium text-ink-soft hover:text-ink/g);
    expect(matches?.length).toBeGreaterThanOrEqual(2); // chargement + détail chargé
    expect(src).toMatch(/← Retour à la liste/);
  });
});

describe('BillingManager.tsx — solder une facture sans défilement horizontal sur mobile', () => {
  const src = readFileSync('app/(app)/billing/BillingManager.tsx', 'utf8');

  it('une carte par facture (md:hidden), bouton Solder en btn-primary, pleine largeur du groupe', () => {
    const idx = src.indexOf('Factures en attente de règlement');
    expect(idx).toBeGreaterThan(-1);
    // Fenêtre élargie : la carte mobile porte aussi la date d'envoi et le
    // bouton « Relancer », avant « Solder ».
    const block = src.slice(idx, idx + 4500);
    expect(block).toMatch(/<div className="md:hidden space-y-3">/);
    expect(block).toMatch(/<button className="btn-primary h-10 px-3 text-sm flex-1" onClick=\{\(\) => openSettle\(i\)\}>\s*Solder/);
  });

  it('le tableau desktop reste caché sur mobile (hidden md:block), pas de défilement horizontal requis pour Solder', () => {
    const idx = src.indexOf('Factures en attente de règlement');
    const block = src.slice(idx, idx + 4500);
    expect(block).toMatch(/<div className="hidden md:block overflow-x-auto">/);
  });

  it('les tickets à facturer et les factures soldées ont aussi leur carte mobile', () => {
    expect(src).toMatch(/Mobile : cases à cocher, pas de tableau à faire défiler/);
    const settledIdx = src.indexOf('Factures soldées');
    const settledBlock = src.slice(settledIdx, settledIdx + 2000);
    expect(settledBlock).toMatch(/<div className="md:hidden space-y-2">/);
  });
});
