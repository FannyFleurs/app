// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import CustomerFormModal from '@/components/CustomerFormModal';

/**
 * Sur la fiche client (particulier), le Nom doit précéder le Prénom
 * (ordre inversé à la demande utilisateur).
 */
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) } as unknown as Response)));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Fiche client — ordre des champs Nom / Prénom', () => {
  it('affiche le champ Nom avant le champ Prénom', () => {
    render(<CustomerFormModal customer={null} onClose={() => {}} onSaved={() => {}} />);
    const lastName = screen.getByText('Nom *');
    const firstName = screen.getByText('Prénom *');
    expect(lastName.compareDocumentPosition(firstName) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
