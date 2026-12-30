-- Migration 0114 : préférence personnelle de mode sombre, back-office
-- uniquement (la caisse ne l'expose jamais — voir commit #187).

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS bo_dark_mode boolean NOT NULL DEFAULT false;
