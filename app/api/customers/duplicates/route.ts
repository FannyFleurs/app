import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';

/**
 * Détection de doublon à la CRÉATION d'une fiche client : téléphone
 * identique (normalisé, comparaison stricte) OU nom identique/proche
 * (accents/casse ignorés, fautes de frappe tolérées via pg_trgm) — chaque
 * indice suffit seul, voir CustomerFormModal.tsx. Lecture seule, jamais
 * bloquante : à l'appelant de proposer la fiche existante plutôt que
 * d'empêcher la création.
 *
 * Prénom et nom sont comparés SÉPARÉMENT (chacun doit dépasser le seuil),
 * jamais en un seul bloc « prénom nom » : deux personnes qui partagent
 * juste le nom de famille (ex. « Pierre Machin » / « Paul Machin ») ne
 * doivent PAS se déclencher l'une l'autre — seule la comparaison prénom
 * contre prénom ET nom contre nom, indépendamment, écarte ce cas (leurs
 * prénoms, eux, n'ont rien de commun) sans perdre la tolérance aux fautes
 * de frappe sur chacun (« Dupont » retrouve « Dupond »).
 */
const NAME_SIMILARITY_THRESHOLD = 0.4;

export async function GET(req: Request) {
  const g = await requirePermission('customers.read');
  if ('response' in g) return g.response;

  const url = new URL(req.url);
  const firstName = (url.searchParams.get('first_name') ?? '').trim();
  const lastName = (url.searchParams.get('last_name') ?? '').trim();
  const companyName = (url.searchParams.get('company_name') ?? '').trim();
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
  if (companyName) {
    params.push(companyName);
    const idx = params.length;
    params.push(NAME_SIMILARITY_THRESHOLD);
    conds.push(`similarity(unaccent(lower(COALESCE(company_name,''))), unaccent(lower($${idx}))) > $${params.length}`);
  }
  if (firstName && lastName) {
    params.push(firstName);
    const idxFirst = params.length;
    params.push(lastName);
    const idxLast = params.length;
    params.push(NAME_SIMILARITY_THRESHOLD);
    const idxThreshold = params.length;
    conds.push(
      `(similarity(unaccent(lower(COALESCE(first_name,''))), unaccent(lower($${idxFirst}))) > $${idxThreshold}
        AND similarity(unaccent(lower(COALESCE(last_name,''))), unaccent(lower($${idxLast}))) > $${idxThreshold})`,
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
