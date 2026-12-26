import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Demande utilisateur : pouvoir corriger manuellement le CA réalisé d'un
 * jour précis, sur la page Objectifs de CA (Journal). Gros composant
 * client, sans rendu complet en test (même choix que BillingManager.tsx
 * ailleurs dans ce projet) : vérification du câblage exact sur la source.
 */
describe('ObjectivesClient.tsx — correction manuelle du CA d\'un jour (Journal)', () => {
  const src = readFileSync('app/(app)/reports/objectifs/ObjectivesClient.tsx', 'utf8');

  it("le bouton « Corriger » n'apparaît que pour canEdit, un par ligne du journal", () => {
    expect(src).toMatch(/\{canEdit && \(\s*<td className="py-2 text-right">\s*<button\s*onClick=\{\(\) => setEditDay\(d\)\}/);
  });

  it('ouvre DayOverrideModal avec la valeur calculée et la correction existante pré-remplies', () => {
    expect(src).toMatch(/currentCaTtc=\{editDay\.realized\}/);
    expect(src).toMatch(/existingOverride=\{data\.overrides\[editDay\.date\] \?\? null\}/);
  });

  it('enregistre via PUT /api/analytics/objectives/day-override avec motif obligatoire', () => {
    expect(src).toMatch(/method: 'PUT', headers: \{ 'Content-Type': 'application\/json' \},\s*body: JSON\.stringify\(\{ store_id: storeId, day, ca_ttc, reason: reason\.trim\(\) \}\)/);
    expect(src).toMatch(/if \(!reason\.trim\(\)\) \{ setErr\('Le motif est obligatoire\.'\); return; \}/);
  });

  it('« Rétablir la valeur calculée » (DELETE) seulement si une correction existe déjà', () => {
    const modalIdx = src.indexOf('function DayOverrideModal');
    const block = src.slice(modalIdx);
    expect(block).toMatch(/\{existingOverride && \(/);
    expect(block).toMatch(/method: 'DELETE'/);
  });

  it('un badge « corrigé » signale visuellement un jour corrigé', () => {
    expect(src).toMatch(/const override = data\.overrides\[d\.date\];/);
    expect(src).toMatch(/\{override && \(/);
  });
});
