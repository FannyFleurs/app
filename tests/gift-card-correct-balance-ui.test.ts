import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('GiftCardsAdmin.tsx — bouton "Corriger le solde"', () => {
  const src = readFileSync('app/(app)/gift-cards/GiftCardsAdmin.tsx', 'utf8');

  it('le bouton n\'apparaît que pour canCorrect', () => {
    expect(src).toMatch(/\{canCorrect && \(\s*<button className="btn-soft text-xs" onClick=\{\(\) => setCorrecting\(c\)\}>/);
  });

  it('enregistre via PATCH avec motif obligatoire', () => {
    expect(src).toMatch(/method: 'PATCH', headers: \{ 'Content-Type': 'application\/json' \},\s*body: JSON\.stringify\(\{ new_balance: newBalance, reason: reason\.trim\(\) \}\)/);
    expect(src).toMatch(/if \(!reason\.trim\(\)\) \{ setErr\('Le motif est obligatoire\.'\); return; \}/);
  });
});
