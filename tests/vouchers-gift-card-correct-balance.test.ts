import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Le bouton "Corriger le solde" (GiftCardsAdmin.tsx) était invisible en
 * production malgré la permission gift_cards.correct_balance correctement
 * accordée à l'Admin : la page réellement utilisée (Avoirs & cartes
 * cadeaux, menu "/vouchers" — voir components/Sidebar.tsx) rend
 * GiftCardsAdmin SANS lui passer `canCorrect`, qui retombait donc
 * silencieusement sur son défaut `false`. /gift-cards (où la prop était
 * bien branchée) n'est lié nulle part dans la navigation.
 */
describe('VouchersAdmin.tsx — canCorrect bien transmis à GiftCardsAdmin', () => {
  const page = readFileSync('app/(app)/vouchers/page.tsx', 'utf8');
  const admin = readFileSync('app/(app)/vouchers/VouchersAdmin.tsx', 'utf8');

  it('la page calcule canCorrect via gift_cards.correct_balance et le transmet', () => {
    expect(page).toMatch(/const canCorrect = await userCan\(user, 'gift_cards\.correct_balance'\);/);
    expect(page).toMatch(/<VouchersAdmin canCorrect=\{canCorrect\} \/>/);
  });

  it('VouchersAdmin accepte canCorrect et le passe à GiftCardsAdmin', () => {
    expect(admin).toMatch(/export default function VouchersAdmin\(\{ canCorrect = false \}: \{ canCorrect\?: boolean \}\)/);
    expect(admin).toMatch(/<GiftCardsAdmin canCorrect=\{canCorrect\} \/>/);
  });
});
