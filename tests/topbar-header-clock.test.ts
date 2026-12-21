import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Date + heure dans la TopBar, à côté du logo — demande utilisateur : un
 * repère utile au comptoir de la caisse. Scopé à l'écran de caisse comme le
 * CA du jour (voir topbar-ca-reveal.test.ts), hors intérêt ailleurs.
 *
 * TopBar.tsx est un composant client sans rendu complet en test (même choix
 * que CashRegister.tsx/MaJourneeClient.tsx) : on vérifie la présence et la
 * condition exacte sur la source.
 */
describe('TopBar — date et heure (à côté du logo)', () => {
  const page = readFileSync('components/TopBar.tsx', 'utf8');

  it("n'apparaît que sur l'écran de caisse, juste après le logo", () => {
    const logoIdx = page.indexOf('href="/caisse" className="flex items-center gap-2.5');
    const clockIdx = page.indexOf("path === '/caisse' && <HeaderClock />");
    const navIdx = page.indexOf('<nav className="hidden md:flex items-center justify-center');
    expect(logoIdx).toBeGreaterThan(-1);
    expect(clockIdx).toBeGreaterThan(-1);
    expect(navIdx).toBeGreaterThan(-1);
    expect(clockIdx).toBeGreaterThan(logoIdx);
    expect(clockIdx).toBeLessThan(navIdx);
  });

  it('formate la date et l\'heure en français (fr-FR)', () => {
    expect(page).toMatch(/toLocaleDateString\('fr-FR', \{ weekday: 'short', day: 'numeric', month: 'short' \}\)/);
    expect(page).toMatch(/toLocaleTimeString\('fr-FR', \{ hour: '2-digit', minute: '2-digit' \}\)/);
  });

  it("n'affiche rien avant le montage (évite un mismatch d'hydratation serveur/client)", () => {
    expect(page).toMatch(/const \[now, setNow\] = useState<Date \| null>\(null\);/);
    expect(page).toMatch(/if \(!now\) return null;/);
  });
});
