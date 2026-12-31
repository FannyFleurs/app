// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import LabelPrintModal from '@/app/(app)/products/LabelPrintModal';

/**
 * Nouveau bouton « Imprimer sans code-barres » sur la modale d'impression
 * d'étiquettes : imprime avec la quantité saisie, sans le code-barres, sans
 * rien changer au réglage enregistré ni aux boutons existants.
 */
const buildLabelsDocument = vi.fn((..._args: unknown[]) => '<html></html>');
const openPrintWindow = vi.fn((..._args: unknown[]) => true);

vi.mock('@/lib/services/label-print', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/label-print')>('@/lib/services/label-print');
  return { ...actual, buildLabelsDocument: (...args: unknown[]) => buildLabelsDocument(...(args as [])), openPrintWindow: (...args: unknown[]) => openPrintWindow(...(args as [])) };
});

const PRODUCT = {
  name: 'Bouquet champêtre', sku: 'BQ-1', barcode: '1234567890123',
  sale_price_ttc: 35, discount_type: null, discount_value: null,
};

let posted: { url: string; body: unknown }[] = [];

function mockFetch({ printer }: { printer: boolean }) {
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/settings/labels') {
      return { ok: true, json: async () => ({ settings: { width_mm: 50, height_mm: 30, show_name: true, show_barcode: true, show_price: true, show_discount: true, show_sku: false, layout: {}, print_offset_y_mm: 0 } }) } as unknown as Response;
    }
    if (url.startsWith('/api/cloudprnt/printers/label')) {
      return { ok: true, json: async () => ({ printer: printer ? { label: 'Comptoir' } : null }) } as unknown as Response;
    }
    if (url === '/api/cloudprnt/print-labels') {
      posted.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return { ok: true, json: async () => ({ count: 1, printer: 'Comptoir', moteur: 'markup+cputil' }) } as unknown as Response;
    }
    return { ok: true, json: async () => ({}) } as unknown as Response;
  }));
}

beforeEach(() => {
  buildLabelsDocument.mockClear();
  openPrintWindow.mockClear();
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Modale étiquette — bouton « Imprimer sans code-barres »', () => {
  it('impression navigateur (pas d\'imprimante CloudPRNT) : construit le document avec show_barcode=false', async () => {
    mockFetch({ printer: false });
    render(<LabelPrintModal product={PRODUCT} onClose={() => {}} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/settings/labels'));

    fireEvent.click(screen.getByText('2'));
    fireEvent.click(screen.getByText('Imprimer sans code-barres'));

    expect(buildLabelsDocument).toHaveBeenCalledTimes(1);
    const [entries, settings] = buildLabelsDocument.mock.calls[0]!;
    expect(entries).toEqual([{ product: PRODUCT, qty: 2 }]);
    expect((settings as { show_barcode: boolean }).show_barcode).toBe(false);
    expect(openPrintWindow).toHaveBeenCalledTimes(1);
  });

  it('le bouton « Imprimer l\'étiquette » existant reste inchangé (code-barres conservé)', async () => {
    mockFetch({ printer: false });
    render(<LabelPrintModal product={PRODUCT} onClose={() => {}} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/settings/labels'));

    fireEvent.click(screen.getByText('1'));
    fireEvent.click(screen.getByText("Imprimer l'étiquette"));

    expect(buildLabelsDocument).toHaveBeenCalledTimes(1);
    const [, settings] = buildLabelsDocument.mock.calls[0]!;
    expect((settings as { show_barcode: boolean }).show_barcode).toBe(true);
  });

  it('impression directe (imprimante CloudPRNT) : envoie no_barcode=true sans changer le bouton normal', async () => {
    mockFetch({ printer: true });
    render(<LabelPrintModal product={PRODUCT} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText(/🖨 Imprimer/)).toBeTruthy());

    fireEvent.click(screen.getByText('3'));
    fireEvent.click(screen.getByText('Imprimer sans code-barres'));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect((posted[0]!.body as { no_barcode?: boolean }).no_barcode).toBe(true);

    fireEvent.click(screen.getByText(/🖨 Imprimer/));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect((posted[1]!.body as { no_barcode?: boolean }).no_barcode).toBeUndefined();
  });
});

/**
 * Retour terrain : l'imprimante CloudPRNT se révèle indisponible (NO_PRINTER)
 * seulement au moment d'imprimer (pas au chargement de la modale, où elle
 * était détectée active). L'ancien code tentait alors un repli navigateur
 * automatique — mais APRÈS un `await` réseau, ce qui casse le geste
 * utilisateur : la plupart des navigateurs bloquent silencieusement le
 * popup, avec le message « Autorisez les fenêtres pop-up… » sans qu'aucun
 * nouveau clic ne puisse jamais y remédier (la tentative automatique échoue
 * à chaque fois, le bouton restant affiché en mode cloud).
 */
describe('Modale étiquette — imprimante CloudPRNT indisponible au moment d\'imprimer (NO_PRINTER)', () => {
  it('ne tente PAS un repli navigateur automatique (popup bloqué de façon fiable) — bascule le bouton pour un nouveau clic DIRECT', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/settings/labels') {
        return { ok: true, json: async () => ({ settings: { width_mm: 50, height_mm: 30, show_name: true, show_barcode: true, show_price: true, show_discount: true, show_sku: false, layout: {}, print_offset_y_mm: 0 } }) } as unknown as Response;
      }
      if (url.startsWith('/api/cloudprnt/printers/label')) {
        return { ok: true, json: async () => ({ printer: { label: 'Comptoir' } }) } as unknown as Response;
      }
      if (url === '/api/cloudprnt/print-labels') {
        return { ok: false, json: async () => ({ error: 'NO_PRINTER' }) } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as unknown as Response;
    }));

    render(<LabelPrintModal product={PRODUCT} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText(/🖨 Imprimer/)).toBeTruthy());

    fireEvent.click(screen.getByText('1'));
    fireEvent.click(screen.getByText(/🖨 Imprimer/));

    // Le message invite à RECLIQUER, et le repli n'a PAS été tenté tout seul.
    await waitFor(() => expect(screen.getByText(/cliquez à nouveau/i)).toBeTruthy());
    expect(openPrintWindow).not.toHaveBeenCalled();

    // Le bouton est redevenu « navigateur » (texte sans l'icône imprimante
    // directe) : un nouveau clic est un geste DIRECT, qui peut ouvrir la
    // fenêtre sans être bloqué.
    fireEvent.click(screen.getByText("Imprimer l'étiquette"));
    expect(openPrintWindow).toHaveBeenCalledTimes(1);
  });
});
