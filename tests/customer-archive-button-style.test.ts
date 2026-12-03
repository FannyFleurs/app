import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Remonté par l'utilisateur : le bouton « Archiver » de la fiche client
 * (btn-soft, même famille de teinte que le bouton « Modifier client » juste
 * à côté) donnait envie de cliquer dessus par erreur. Corrigé : teinte
 * danger (même convention que UsersAdmin.tsx pour ce même geste), et
 * « Modifier client » passe en premier (l'action courante, pas l'exception).
 */
describe('CustomersList.tsx — bouton Archiver moins ambigu', () => {
  const src = readFileSync('app/(app)/customers/CustomersList.tsx', 'utf8');
  const idx = src.indexOf('flex items-center gap-2 sm:shrink-0');
  const block = src.slice(idx, idx + 900);

  it('« Modifier client » apparaît avant « Archiver » dans le bloc d\'actions', () => {
    expect(idx).toBeGreaterThan(-1);
    const editIdx = block.indexOf('Modifier client');
    const archiveIdx = block.indexOf('toggleArchive');
    expect(editIdx).toBeGreaterThan(-1);
    expect(archiveIdx).toBeGreaterThan(-1);
    expect(editIdx).toBeLessThan(archiveIdx);
  });

  it('« Archiver » (pas « Désarchiver ») utilise une teinte danger, jamais la même teinte que « Modifier client »', () => {
    expect(block).toMatch(/archived \? 'text-ink' : 'text-danger'/);
  });
});
