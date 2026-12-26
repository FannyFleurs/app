import 'server-only';
import { query } from '@/lib/db/client';
import { normalizeWeights, DEFAULT_WEIGHTS, type WeekWeights } from './objectives';

// Semaine-type par boutique (poids par jour, 0 = fermé) rangée dans `settings`,
// clé `revenue_objectives`, valeur { schedule: { [storeId]: number[7] } }.
const KEY = 'revenue_objectives';

export async function loadSchedules(organizationId: string): Promise<Record<string, WeekWeights>> {
  const { rows } = await query<{ value: { schedule?: Record<string, unknown> } }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [organizationId, KEY],
  );
  const raw = rows[0]?.value?.schedule ?? {};
  const out: Record<string, WeekWeights> = {};
  for (const [sid, w] of Object.entries(raw)) out[sid] = normalizeWeights(w);
  return out;
}

export function scheduleFor(schedules: Record<string, WeekWeights>, storeId: string): WeekWeights {
  return schedules[storeId] ?? (DEFAULT_WEIGHTS.slice() as WeekWeights);
}

export async function saveSchedule(
  organizationId: string, storeId: string, weights: WeekWeights, updatedBy: string | null,
): Promise<void> {
  const schedules = await loadSchedules(organizationId);
  schedules[storeId] = normalizeWeights(weights);
  await query(
    `INSERT INTO settings (organization_id, key, value, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [organizationId, KEY, JSON.stringify({ schedule: schedules }), updatedBy],
  );
}

export interface DailyCaOverride { day: string; ca_ttc: number; tickets: number | null; reason: string }

/**
 * Corrections manuelles du CA réalisé (migration 0108) sur une période —
 * PRIORITÉ ABSOLUE sur le CA calculé depuis les ventes dès qu'une correction
 * existe pour ce jour, contrairement à revenue_history (simple repli quand
 * aucune vente réelle n'existe). Sert un cas ponctuel (vente mal saisie qui
 * fait apparaître un CA du jour visiblement faux), pas un import massif.
 */
export async function loadDailyOverrides(
  organizationId: string, storeId: string, from: string, to: string,
): Promise<Record<string, DailyCaOverride>> {
  const { rows } = await query<{ day: string; ca_ttc: string; tickets: number | null; reason: string }>(
    `SELECT day::text AS day, ca_ttc::text AS ca_ttc, tickets, reason
       FROM daily_ca_overrides
      WHERE organization_id = $1 AND store_id = $2 AND day BETWEEN $3::date AND $4::date`,
    [organizationId, storeId, from, to],
  );
  const out: Record<string, DailyCaOverride> = {};
  for (const r of rows) out[r.day] = { day: r.day, ca_ttc: Number(r.ca_ttc), tickets: r.tickets, reason: r.reason };
  return out;
}

export async function upsertDailyOverride(args: {
  organizationId: string; storeId: string; day: string;
  caTtc: number; tickets: number | null; reason: string; updatedBy: string | null;
}): Promise<void> {
  await query(
    `INSERT INTO daily_ca_overrides (organization_id, store_id, day, ca_ttc, tickets, reason, updated_by)
     VALUES ($1,$2,$3::date,$4,$5,$6,$7)
     ON CONFLICT (organization_id, store_id, day) DO UPDATE
       SET ca_ttc = EXCLUDED.ca_ttc, tickets = EXCLUDED.tickets, reason = EXCLUDED.reason,
           updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [args.organizationId, args.storeId, args.day, args.caTtc, args.tickets, args.reason, args.updatedBy],
  );
}

export async function deleteDailyOverride(
  organizationId: string, storeId: string, day: string,
): Promise<void> {
  await query(
    `DELETE FROM daily_ca_overrides WHERE organization_id = $1 AND store_id = $2 AND day = $3::date`,
    [organizationId, storeId, day],
  );
}
