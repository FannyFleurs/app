// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import PaymentModal from '@/app/(app)/caisse/PaymentModal';

/**
 * Demande utilisateur : le bouton « Espèces » doit rester grisé tant que
 * l'hôtesse n'a pas saisi le montant donné par le client — ce montant sert
 * au calcul du rendu monnaie. Les autres modes de règlement ne doivent pas
 * changer (toujours utilisables sans saisie = montant exact alloué).
 */
const METHODS = [
  { id: 'pm-cash', code: 'cash', kind: 'cash', label: 'Espèces', is_active: true, position: 0 },
  { id: 'pm-card', code: 'card', kind: 'card', label: 'Carte bancaire', is_active: true, position: 1 },
];

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).startsWith('/api/payment-methods')) {
      return { ok: true, json: async () => ({ methods: METHODS }) } as unknown as Response;
    }
    return { ok: true, json: async () => ({ ok: true, receipt_id: 'r1', receipt_number: 'T-1' }) } as unknown as Response;
  }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('PaymentModal — Espèces nécessite un montant saisi', () => {
  it('le bouton « Espèces » est désactivé tant qu\'aucun montant n\'est saisi', async () => {
    stubFetch();
    render(<PaymentModal saleId="s1" totalTtc={20} onClose={vi.fn()} onValidated={vi.fn()} />);
    const cashBtn = await waitFor(() => screen.getByText('Espèces'));
    expect((cashBtn.closest('button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('se réactive dès qu\'un chiffre est saisi au pavé numérique', async () => {
    stubFetch();
    render(<PaymentModal saleId="s1" totalTtc={20} onClose={vi.fn()} onValidated={vi.fn()} />);
    const cashBtn = await waitFor(() => screen.getByText('Espèces'));
    expect((cashBtn.closest('button') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByText('2'));
    fireEvent.click(screen.getByText('0'));
    expect((cashBtn.closest('button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('le montant donné sert au calcul du rendu monnaie', async () => {
    stubFetch();
    const onValidated = vi.fn();
    render(<PaymentModal saleId="s1" totalTtc={20} onClose={vi.fn()} onValidated={onValidated} />);
    await waitFor(() => screen.getByText('Espèces'));

    // Le client donne 50 € pour un total de 20 €.
    fireEvent.click(screen.getByText('5'));
    fireEvent.click(screen.getByText('0'));
    fireEvent.click(screen.getByText('Espèces'));

    await waitFor(() => expect(screen.getByText('Rendu monnaie')).toBeTruthy());
    expect(screen.getByText('30,00 €')).toBeTruthy();
  });

  it('les autres modes de règlement restent inchangés (utilisables sans saisie)', async () => {
    stubFetch();
    render(<PaymentModal saleId="s1" totalTtc={20} onClose={vi.fn()} onValidated={vi.fn()} />);
    const cardBtn = await waitFor(() => screen.getByText('Carte bancaire'));
    expect((cardBtn.closest('button') as HTMLButtonElement).disabled).toBe(false);
  });
});
