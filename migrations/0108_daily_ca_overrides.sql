-- Correction manuelle du CA réalisé d'un jour précis, sur la page Objectifs
-- de CA. Sert pour les cas d'anomalie ponctuelle (ex. une vente mal saisie
-- qui fait apparaître un CA du jour visiblement faux) : l'exploitant corrige
-- la valeur affichée sans avoir à retrouver/modifier la vente d'origine
-- (souvent déjà figée — fn_protect_validated_sale).
--
-- Priorité ABSOLUE sur le CA calculé depuis les ventes dès qu'une correction
-- existe pour ce jour (contrairement à revenue_history, qui ne sert QUE de
-- repli quand aucune vente réelle n'existe) : voir
-- lib/analytics/objectives-server.ts::loadDailyOverrides.
CREATE TABLE IF NOT EXISTS daily_ca_overrides (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  store_id         uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  day              DATE NOT NULL,
  ca_ttc           NUMERIC(12,2) NOT NULL,
  tickets          INTEGER,
  reason           TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (organization_id, store_id, day)
);

CREATE INDEX IF NOT EXISTS idx_daily_ca_overrides_org_store_day
  ON daily_ca_overrides (organization_id, store_id, day);
