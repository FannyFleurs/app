import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Repli PDF du Z et du prélèvement automatique à la clôture, pour les
 * boutiques sans imprimante CloudPRNT (ex. imprimante IP native) —
 * réactivé maintenant que le build natif intercepteur (HelloPosNativePrintScript.swift)
 * est confirmé installé (voir commit e9b76dc, qui l'avait désactivé en
 * attendant ce déploiement).
 */
describe('ClosuresAdmin.tsx — repli PDF Z/prélèvement réactivé', () => {
  const src = readFileSync('app/(app)/closures/ClosuresAdmin.tsx', 'utf8');

  it('ouvre le PDF du Z quand z_needs_fallback est vrai', () => {
    expect(src).toMatch(/if \(j\.z_needs_fallback\) \{\s*try \{ window\.open\(`\/api\/closures\/\$\{j\.daily_closure_id\}\/z-pdf`, '_blank'\); \} catch/);
  });

  it('ouvre le PDF du prélèvement automatique quand withdrawal_needs_fallback est vrai', () => {
    expect(src).toMatch(/if \(j\.withdrawal_needs_fallback\) \{\s*try \{ window\.open\(`\/api\/closures\/\$\{j\.daily_closure_id\}\/withdrawal-pdf`, '_blank'\); \} catch/);
  });

  it('n\'est plus désactivé (pas de mention "DÉSACTIVÉ TEMPORAIREMENT")', () => {
    expect(src).not.toMatch(/DÉSACTIVÉ TEMPORAIREMENT/);
  });
});
