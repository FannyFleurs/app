// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { query, pool } from '@/lib/db/client';

/**
 * Mode sombre — préférence PERSONNELLE, BACK-OFFICE UNIQUEMENT (migration
 * 0114). Demande explicite de reprendre un mode sombre déjà préparé puis
 * retiré (#187) : il était réglable par poste de caisse, et deux caisses
 * d'une même boutique pouvaient alors afficher des habillages différents
 * aux yeux des clients. La caisse garde donc un habillage unique, imposé —
 * seul le back-office (vu par une seule personne, sur son propre écran)
 * expose le réglage, mémorisé par utilisateur.
 */
const hasDb = !!process.env.DATABASE_URL;

let currentUser: { id: string; organizationId: string; email: string; fullName: string; role: string };
vi.mock('@/lib/auth/session', () => ({
  readSessionFromCookie: async () => currentUser,
}));

const { PATCH: patchMe, GET: getMe } = await import('@/app/api/me/route');

describe.skipIf(!hasDb)('Mode sombre back-office — API /api/me', () => {
  let userId: string;

  beforeAll(async () => {
    const org = await query<{ id: string }>(
      `INSERT INTO organizations (name, legal_name) VALUES ($1, $1) RETURNING id`,
      [`Test Dark Mode ${randomUUID()}`],
    );
    const organizationId = org.rows[0]!.id;
    const user = await query<{ id: string }>(
      `INSERT INTO users (organization_id, email, password_hash, full_name, role)
       VALUES ($1, $2, 'x', 'Testeur', 'owner') RETURNING id`,
      [organizationId, `dark-${randomUUID()}@example.test`],
    );
    userId = user.rows[0]!.id;
    currentUser = { id: userId, organizationId, email: 'x', fullName: 'Testeur', role: 'owner' };
  });

  afterAll(async () => {
    await pool.end();
  });

  it('désactivé par défaut (migration 0114)', async () => {
    const { rows } = await query<{ bo_dark_mode: boolean }>(
      `SELECT bo_dark_mode FROM users WHERE id = $1`, [userId],
    );
    expect(rows[0]!.bo_dark_mode).toBe(false);
  });

  it('PATCH active la préférence, persistée pour CE compte', async () => {
    const res = await patchMe(new Request('https://x.test/api/me', {
      method: 'PATCH', body: JSON.stringify({ bo_dark_mode: true }),
    }));
    expect(res.status).toBe(200);
    const { rows } = await query<{ bo_dark_mode: boolean }>(
      `SELECT bo_dark_mode FROM users WHERE id = $1`, [userId],
    );
    expect(rows[0]!.bo_dark_mode).toBe(true);
  });

  it('GET /api/me renvoie l\'utilisateur après activation (pas d\'erreur)', async () => {
    const res = await getMe();
    expect(res.status).toBe(200);
  });

  it('PATCH redésactive la préférence', async () => {
    await patchMe(new Request('https://x.test/api/me', {
      method: 'PATCH', body: JSON.stringify({ bo_dark_mode: false }),
    }));
    const { rows } = await query<{ bo_dark_mode: boolean }>(
      `SELECT bo_dark_mode FROM users WHERE id = $1`, [userId],
    );
    expect(rows[0]!.bo_dark_mode).toBe(false);
  });

  it('valeur non booléenne rejetée (422)', async () => {
    const res = await patchMe(new Request('https://x.test/api/me', {
      method: 'PATCH', body: JSON.stringify({ bo_dark_mode: 'oui' }),
    }));
    expect(res.status).toBe(422);
  });
});

describe('Mode sombre — jamais exposé à la caisse', () => {
  const shell = readFileSync('components/AppShell.tsx', 'utf8');
  const leftRail = readFileSync('components/LeftRail.tsx', 'utf8');
  const css = readFileSync('app/globals.css', 'utf8');

  it('AppShell ne pose data-bo-dark que dans la branche back-office', () => {
    const idx = shell.indexOf('if (backOffice) {');
    expect(idx).toBeGreaterThan(-1);
    const elseIdx = shell.indexOf('} else {', idx);
    const branch = shell.slice(idx, elseIdx);
    expect(branch).toMatch(/setAttribute\('data-bo-dark', '1'\)/);
    const afterElse = shell.slice(elseIdx, elseIdx + 300);
    expect(afterElse).toMatch(/removeAttribute\('data-bo-dark'\)/);
  });

  it('ne réintroduit ni data-mode ni prefers-color-scheme (verrou historique #187)', () => {
    expect(shell).not.toMatch(/setAttribute\('data-mode'/);
    expect(shell).not.toMatch(/prefers-color-scheme/);
    expect(css).not.toMatch(/\bdata-mode\b/);
  });

  it('le bouton du rail n\'existe que dans la branche back-office (avant le rail caisse)', () => {
    const boIdx = leftRail.indexOf('if (backOffice) {');
    const caisseIdx = leftRail.indexOf('href="/caisse"');
    const toggleIdx = leftRail.indexOf("onClick={onToggleDarkMode}");
    expect(boIdx).toBeGreaterThan(-1);
    expect(caisseIdx).toBeGreaterThan(boIdx);
    expect(toggleIdx).toBeGreaterThan(boIdx);
    expect(toggleIdx).toBeLessThan(caisseIdx);
  });

  it('le CSS sombre est scopé à body[data-bo="1"][data-bo-dark="1"], jamais un sélecteur global', () => {
    const darkRuleCount = (css.match(/body\[data-bo="1"\]\[data-bo-dark="1"\]/g) ?? []).length;
    expect(darkRuleCount).toBeGreaterThan(5);
    // Pas de règle sombre qui s'appliquerait à data-bo-dark SEUL (sans data-bo="1").
    expect(css).not.toMatch(/(?<!data-bo="1"\])\[data-bo-dark="1"\]/);
  });

  it('les réglages caisse (POSSettingsForm) ne mentionnent pas le mode sombre', () => {
    const reglages = readFileSync('app/(app)/pos-settings/POSSettingsForm.tsx', 'utf8');
    expect(reglages).not.toMatch(/[Mm]ode sombre/);
  });

  // Retour terrain : le rail/menu (LeftRail, BoMobileHeader,
  // BoMobileBottomNav) garde volontairement les tons RÉELS de la
  // marque/du thème (--brand-primary-deep, jamais neutralisé par
  // data-bo="1" — voir :root) : sans redéfinition pour le mode sombre, il
  // restait de la même couleur vive alors que tout le reste du BO
  // s'assombrissait. Demande explicite ensuite : le même fond que la page
  // (--bg) en mode sombre, pas une version juste assombrie de la couleur de
  // marque — le mode clair garde la sidebar colorée, inchangé.
  it('--brand-primary-deep prend le même fond que la page (--bg) en mode sombre (le rail ne garde pas une couleur vive figée)', () => {
    const idx = css.indexOf('body[data-bo="1"][data-bo-dark="1"] {');
    expect(idx).toBeGreaterThan(-1);
    const fin = css.indexOf('\n}', idx);
    const bloc = css.slice(idx, fin);
    expect(bloc).toMatch(/--brand-primary-deep:\s*var\(--bg\)/);
  });

  it('le mode clair garde --brand-primary-deep dans les tons de la marque (jamais redéfini hors mode sombre)', () => {
    const idxClair = css.indexOf('body[data-bo="1"] {');
    const idxSombre = css.indexOf('body[data-bo="1"][data-bo-dark="1"] {');
    expect(idxClair).toBeGreaterThan(-1);
    expect(idxSombre).toBeGreaterThan(idxClair);
    const finClair = css.indexOf('\n}', idxClair);
    const blocClair = css.slice(idxClair, finClair);
    expect(blocClair).not.toMatch(/--brand-primary/);
  });

  // Retour terrain : la barre d'actions collante de la fiche produit
  // (ProductFormModal.tsx) utilise `bg-white/95`, une classe Tailwind à PART
  // ENTIÈRE (pas une variante de `.bg-white`) — la règle `.bg-white`
  // existante ne la rattrape pas, elle restait un cadre blanc net au milieu
  // d'une interface sombre.
  it('les variantes d\'opacité de bg-white utilisées dans le code (bg-white/95, bg-white/90) sont rattrapées en mode sombre', () => {
    const productForm = readFileSync('app/(app)/products/ProductFormModal.tsx', 'utf8');
    expect(productForm).toMatch(/bg-white\/95/);
    expect(css).toMatch(/body\[data-bo="1"\]\[data-bo-dark="1"\] \.bg-white\\\/95\s*\{/);

    const customersList = readFileSync('app/(app)/customers/CustomersList.tsx', 'utf8');
    expect(customersList).toMatch(/bg-white\/90/);
    expect(css).toMatch(/body\[data-bo="1"\]\[data-bo-dark="1"\] \.bg-white\\\/90\s*\{/);
  });

  // Retour terrain : le cadre arrondi qui entoure chaque page du BO
  // (AppShell.tsx, `md:rounded-2xl md:border md:border-border`) restait
  // bordé de blanc (--border clair) en mode sombre. Cause différente du
  // test précédent : ici c'est une variante à PRÉFIXE (`md:`), que
  // Tailwind place dans sa propre media query sous un nom de classe
  // distinct (`.md\:border-border`) — la règle `.border-border` (sans
  // préfixe) ne la rattrape pas.
  it('les variantes PRÉFIXÉES (md:, sm:…) des classes converties sont aussi rattrapées en mode sombre', () => {
    const appShell = readFileSync('components/AppShell.tsx', 'utf8');
    expect(appShell).toMatch(/md:border-border/);
    expect(css).toMatch(/body\[data-bo="1"\]\[data-bo-dark="1"\] \.md\\:border-border\s*\{/);

    const overlay = readFileSync('components/AllPagesOverlay.tsx', 'utf8');
    expect(overlay).toMatch(/sm:bg-white\b/);
    expect(css).toMatch(/body\[data-bo="1"\]\[data-bo-dark="1"\] \.sm\\:bg-white\s*\{/);
  });

  // Demande explicite : la barre système (theme-color — barre d'adresse
  // Android, titre d'une PWA installée, barre d'outils iOS) doit elle aussi
  // suivre le mode sombre. Avant, l'effet qui la pose la forçait au BLANC
  // de façon inconditionnelle à chaque navigation (y compris en mode
  // sombre, où elle restait donc blanche au-dessus d'une app sombre).
  //
  // Demande de suivi : la même couleur que la page/la sidebar, pas une
  // valeur dupliquée à la main — lue en CSS calculé (--bg), la même
  // variable qui colore déjà la page et (via var(--bg)) la sidebar.
  it('la couleur de la barre système (theme-color) suit le mode sombre en back-office, jamais en caisse', () => {
    const appShell = readFileSync('components/AppShell.tsx', 'utf8');
    const idx = appShell.indexOf("meta.name = 'theme-color'");
    expect(idx).toBeGreaterThan(-1);
    const idxEffectStart = appShell.lastIndexOf('useEffect(() => {', idx);
    const idxEffectEnd = appShell.indexOf('}, [pathname, backOffice, dark]);', idxEffectStart);
    expect(idxEffectEnd).toBeGreaterThan(idxEffectStart);
    const effect = appShell.slice(idxEffectStart, idxEffectEnd);
    // Lue depuis --bg (même source que la page et la sidebar), pas une
    // couleur dupliquée en dur ; sombre uniquement si BO + dark à la fois.
    expect(effect).toMatch(/getComputedStyle\(document\.body\)\.getPropertyValue\('--bg'\)/);
    expect(effect).toMatch(/\(backOffice && dark && bg\)\s*\?\s*bg\s*:\s*'#FFFFFF'/);
  });
});
