import { NextResponse } from 'next/server';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { jsonError } from '@/lib/validation/api';
import { renderGiftCardPdf } from '@/lib/services/gift-card-pdf';
import { loadReceiptSettings } from '@/lib/settings/receipt-server';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const g = await requirePermission('pos.use');
  if ('response' in g) return g.response;

  const { rows } = await query<{
    code: string; initial_amount: string;
    buyer_name: string | null; buyer_phone: string | null;
    buyer_email: string | null;
    issued_at: string; expires_at: string | null;
    store_id: string | null;
    store_name: string | null;
    org_name: string; org_legal: string; org_siret: string | null;
    org_address: { line1?: string; zip?: string; city?: string } | null;
    org_phone: string | null;
  }>(
    `SELECT gc.code, gc.initial_amount::text, gc.buyer_name, gc.buyer_phone,
            gc.buyer_email, gc.issued_at, gc.expires_at,
            s.store_id AS store_id, st.name AS store_name,
            o.name AS org_name, o.legal_name AS org_legal, o.siret AS org_siret,
            o.address AS org_address,
            (o.contact->>'phone') AS org_phone
       FROM gift_cards gc
       JOIN organizations o ON o.id = gc.organization_id
       LEFT JOIN sales s ON s.id = gc.sale_id
       LEFT JOIN stores st ON st.id = s.store_id
      WHERE gc.id = $1 AND gc.organization_id = $2`,
    [params.id, g.user.organizationId],
  );
  if (rows.length === 0) return jsonError('NOT_FOUND', 404);
  const r = rows[0]!;

  const nativePrint = new URL(req.url).searchParams.get('native') === '1';
  const receiptSettings = await loadReceiptSettings(g.user.organizationId, r.store_id);

  const buf = await renderGiftCardPdf(
    {
      code: r.code,
      amount: Number(r.initial_amount),
      buyer_name: r.buyer_name,
      buyer_phone: r.buyer_phone,
      buyer_email: r.buyer_email,
      issued_at: r.issued_at,
      expires_at: r.expires_at,
    },
    {
      // Boutique concernée en en-tête, pas l'entité juridique de
      // l'organisation — même règle que cloudprnt/print-gift-card.ts et
      // online-gift-card-delivery.ts. Repli sur le nom d'organisation si la
      // carte n'est rattachée à aucune vente/boutique (ex. import).
      name: r.store_name ?? r.org_name,
      legal_name: r.org_legal,
      siret: r.org_siret,
      address: r.org_address,
      phone: r.org_phone,
    },
    {
      nativePrint,
      terms: receiptSettings.gift_card_terms,
    },
  );

  return new NextResponse(buf, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="carte-cadeau-${r.code}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
