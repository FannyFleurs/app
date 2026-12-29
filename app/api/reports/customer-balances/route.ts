import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';

export const dynamic = 'force-dynamic';

/**
 * Soldes « en compte » de TOUS les clients, à l'instant présent — pas une
 * période : account_balance n'a pas de notion de « sur cette période », donc
 * contrairement aux autres rapports (ventes, dettes, règlements), celui-ci
 * ignore la date (from/to n'a pas de sens pour un solde actuel). Les clients
 * sont rattachés à l'organisation, pas à une boutique précise (account_balance
 * n'est pas scopé boutique) : pas de filtre boutique ici non plus.
 *
 * Négatif = le client doit de l'argent ; positif = crédit en sa faveur
 * (trop-perçu, avoir en compte). Un solde à 0 n'apparaît pas (rien à suivre).
 */
export async function GET() {
  const g = await requirePermission('settings.read');
  if ('response' in g) return g.response;

  const { rows } = await query<{
    id: string; customer: string | null; phone: string | null; email: string | null;
    balance: string; last_movement_at: string | null;
  }>(
    `SELECT c.id,
            COALESCE(c.company_name, NULLIF(TRIM(CONCAT(c.first_name, ' ', c.last_name)), '')) AS customer,
            c.phone, c.email,
            c.account_balance::text AS balance,
            (SELECT MAX(m.created_at)::text FROM customer_account_movements m WHERE m.customer_id = c.id) AS last_movement_at
       FROM customers c
      WHERE c.organization_id = $1
        AND COALESCE(c.account_balance, 0) <> 0
      ORDER BY ABS(c.account_balance) DESC
      LIMIT 500`,
    [g.user.organizationId],
  );

  const lines = rows.map((r) => ({
    customer_id: r.id,
    customer: r.customer,
    phone: r.phone,
    email: r.email,
    balance: Number(r.balance),
    last_movement_at: r.last_movement_at,
  }));

  return NextResponse.json({
    lines,
    totals: {
      count: lines.length,
      owed: round(lines.filter((l) => l.balance < 0).reduce((s, l) => s + l.balance, 0)),
      credit: round(lines.filter((l) => l.balance > 0).reduce((s, l) => s + l.balance, 0)),
    },
  });
}

function round(v: number) { return Number(v.toFixed(2)); }
