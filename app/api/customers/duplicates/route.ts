import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';

/**
 * Détection de doublon à la CRÉATION d'une fiche client : téléphone
 * identique (normalisé, comparaison stricte) OU nom complet (ou raison
 * sociale) identique ou proche (accents/casse ignorés, fautes de frappe
 * tolérées via pg_trgm) — chaque indice suffit seul, voir
 * CustomerFormModal.tsx. Lecture seule, jamais bloquante : à l'appelant de
 * proposer la fiche existante plutôt que d'empêcher la création.
 */
const NAME_SIMILARITY_THRESHOLD = 0.4;

export async function GET(req: Request) {
  const g = await requirePermission('customers.read');
  if ('response' in g) return g.response;

  const url = new URL(req.url);
  const fullName = (url.searchParams.get('name') ?? '').trim();
  const phoneDigits = (url.searchParams.get('phone') ?? '').replace(/[^0-9]/g, '');

  const params: unknown[] = [g.user.organizationId];
  const conds: string[] = [];
  // Téléphone : égalité stricte sur les chiffres (pas une sous-chaîne comme
  // la recherche générale — ici on veut « c'est le même numéro », pas « ça y
  // ressemble »). Sous 6 chiffres, trop de faux positifs (indicatifs communs).
  if (phoneDigits.length >= 6) {
    params.push(phoneDigits);
    conds.push(`regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g') = $${params.length}`);
  }
  if (fullName) {
    params.push(fullName);
    const idx = params.length;
    params.push(NAME_SIMILARITY_THRESHOLD);
    const idxThreshold = params.length;
    conds.push(`similarity(unaccent(lower(COALESCE(company_name,''))), unaccent(lower($${idx}))) > $${idxThreshold}`);
    conds.push(
      `similarity(unaccent(lower(TRIM(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')))), unaccent(lower($${idx}))) > $${idxThreshold}`,
    );
  }
  if (conds.length === 0) return NextResponse.json({ customers: [] });

  const { rows } = await query(
    `SELECT id, type, first_name, last_name, company_name, phone, email,
            COALESCE(company_name, NULLIF(TRIM(CONCAT(first_name,' ',last_name)), '')) AS display_name
       FROM customers
      WHERE organization_id = $1 AND is_anonymized = FALSE AND archived_at IS NULL
        AND (${conds.join(' OR ')})
      ORDER BY created_at DESC
      LIMIT 5`,
    params,
  );
  return NextResponse.json({ customers: rows });
}
