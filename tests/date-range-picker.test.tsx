// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import DateRangePicker from '@/components/DateRangePicker';

/**
 * Le filtre "Perso" du tableau de bord affichait deux <input type="date">
 * indépendants, chacun ouvrant son propre calendrier natif sans lien
 * visuel entre eux. Remplacé par un calendrier unique : clic sur la date
 * de début, puis sur la date de fin, avec la période surlignée au survol
 * entre les deux.
 */
describe('DateRangePicker', () => {
  afterEach(cleanup);

  it('affiche les bornes actuelles sur le bouton déclencheur', () => {
    render(<DateRangePicker from="2026-11-05" to="2026-11-13" onChange={() => {}} />);
    expect(screen.getByText('05/11/2026')).toBeTruthy();
    expect(screen.getByText('13/11/2026')).toBeTruthy();
  });

  it("un clic ouvre UN SEUL calendrier (pas deux champs indépendants)", () => {
    render(<DateRangePicker from="2026-11-05" to="2026-11-13" onChange={() => {}} />);
    expect(screen.queryByText('Choisissez la date de début.')).toBeFalsy();
    fireEvent.click(screen.getByText('05/11/2026').closest('button')!);
    expect(screen.getByText('Choisissez la date de début.')).toBeTruthy();
    // Un seul calendrier affiché, pas deux <input type="date">.
    expect(document.querySelectorAll('input[type="date"]').length).toBe(0);
  });

  it('un premier clic pose le début, le second pose la fin et appelle onChange(début, fin)', () => {
    let called: [string, string] | null = null;
    const { container } = render(
      <DateRangePicker
        from="2026-11-05" to="2026-11-05"
        onChange={(f, t) => { called = [f, t]; }}
      />,
    );
    fireEvent.click(container.querySelector('button')!);
    fireEvent.click(screen.getByText('5', { selector: 'button' }));
    expect(screen.getByText('Choisissez la date de fin.')).toBeTruthy();
    fireEvent.click(screen.getByText('13', { selector: 'button' }));
    expect(called).toEqual(['2026-11-05', '2026-11-13']);
  });

  it('cliquer la fin avant le début inverse automatiquement les deux bornes', () => {
    let called: [string, string] | null = null;
    const { container } = render(
      <DateRangePicker
        from="2026-11-05" to="2026-11-05"
        onChange={(f, t) => { called = [f, t]; }}
      />,
    );
    fireEvent.click(container.querySelector('button')!);
    fireEvent.click(screen.getByText('20', { selector: 'button' }));
    fireEvent.click(screen.getByText('13', { selector: 'button' }));
    expect(called).toEqual(['2026-11-13', '2026-11-20']);
  });

  it('un jour après `max` est désactivé', () => {
    const { container } = render(
      <DateRangePicker from="2026-11-05" to="2026-11-05" max="2026-11-13" onChange={() => {}} />,
    );
    fireEvent.click(container.querySelector('button')!);
    const day20 = screen.getByText('20', { selector: 'button' });
    expect((day20 as HTMLButtonElement).disabled).toBe(true);
  });
});
