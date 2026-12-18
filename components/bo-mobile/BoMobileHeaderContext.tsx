'use client';

import { createContext, useContext, useEffect, useState } from 'react';

/**
 * Titre affiché par `BoMobileHeader` (en-tête mobile back-office).
 *
 * Phase 1 : aucune page ne surcharge encore le titre (on retombe toujours sur
 * le libellé du menu via le chemin courant). Le mécanisme est préparé ici
 * pour les phases suivantes (ex. afficher le nom du client sur sa fiche)
 * sans avoir à retoucher `BoMobileHeader`/`AppShell` à ce moment-là.
 */
interface Ctx {
  title: string | null;
  setTitle: (title: string | null) => void;
}

const BoMobileHeaderCtx = createContext<Ctx | null>(null);

export function BoMobileHeaderProvider({ children }: { children: React.ReactNode }) {
  const [title, setTitle] = useState<string | null>(null);
  return (
    <BoMobileHeaderCtx.Provider value={{ title, setTitle }}>
      {children}
    </BoMobileHeaderCtx.Provider>
  );
}

/** Lu par `BoMobileHeader` seulement ; hors back-office, toujours `null`. */
export function useBoMobileHeaderTitleState(): string | null {
  return useContext(BoMobileHeaderCtx)?.title ?? null;
}

/**
 * À appeler depuis une page back-office pour remplacer le titre par défaut
 * de l'en-tête mobile (ex. le nom du client affiché). Sans effet hors
 * back-office (le contexte n'existe pas, l'appel ne fait rien).
 */
export function useBoMobileHeaderTitle(title: string | null) {
  const ctx = useContext(BoMobileHeaderCtx);
  useEffect(() => {
    if (!ctx) return;
    ctx.setTitle(title);
    return () => ctx.setTitle(null);
  }, [ctx, title]);
}
