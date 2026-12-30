import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Le bouton "Imprimer le ticket Z" (réimpression manuelle, écran de
 * clôture) est maintenant masqué par défaut : les tickets de clôture
 * s'impriment déjà automatiquement selon Réglages → Ticket. Un réglage
 * `show_z_print_button` (pos_ui, défaut false) dans Paramètres caisse →
 * Clôture de caisse permet de le réafficher.
 */
describe('Bouton "Imprimer le ticket Z" piloté par un réglage, masqué par défaut', () => {
  const posUi = readFileSync('lib/settings/pos-ui.ts', 'utf8');
  const apiRoute = readFileSync('app/api/settings/pos/route.ts', 'utf8');
  const form = readFileSync('app/(app)/pos-settings/POSSettingsForm.tsx', 'utf8');
  const closuresPage = readFileSync('app/(app)/closures/page.tsx', 'utf8');
  const admin = readFileSync('app/(app)/closures/ClosuresAdmin.tsx', 'utf8');

  it('show_z_print_button existe dans PosUiSettings, par défaut false', () => {
    expect(posUi).toMatch(/show_z_print_button: boolean/);
    expect(posUi).toMatch(/show_z_print_button: false,/);
  });

  it('validé côté API PATCH /api/settings/pos', () => {
    expect(apiRoute).toMatch(/show_z_print_button: z\.boolean\(\)\.optional\(\)/);
  });

  it('un toggle est présent dans Paramètres caisse', () => {
    expect(form).toMatch(/label="Afficher le bouton « Imprimer le ticket Z » sur l'écran de clôture"/);
    expect(form).toMatch(/checked=\{settings\.show_z_print_button\}/);
    expect(form).toMatch(/onChange=\{\(v\) => patch\('show_z_print_button', v\)\}/);
  });

  it('la page clôtures lit le réglage côté serveur et le transmet à ClosuresAdmin', () => {
    expect(closuresPage).toMatch(/showZPrintButton=\{showZPrintButton\}/);
  });

  it('le bouton (écran "Caisse clôturée avec succès") est gardé par showZPrintButton', () => {
    const idx = admin.indexOf('Imprimer le ticket Z');
    const before = admin.slice(Math.max(0, idx - 700), idx);
    expect(before).toMatch(/\{showZPrintButton && \(/);
  });

  it('le bouton du toast "✓ Journée clôturée." est gardé par showZPrintButton', () => {
    const idx = admin.indexOf('✓ Journée clôturée.');
    const after = admin.slice(idx, idx + 300);
    expect(after).toMatch(/\{showZPrintButton && \(/);
  });
});
