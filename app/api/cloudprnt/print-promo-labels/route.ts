import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson } from '@/lib/validation/api';
import { buildPromoLabelsStarPrnt, countPromoLabels, PROMO_STARPRNT_CONTENT_TYPE } from '@/lib/services/cloudprnt/promo-starprnt';
import { resolveLabelPrinter, enqueueJob } from '@/lib/services/cloudprnt/queue';
import type { PromoLabelSettings } from '@/lib/services/promo-label-print';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const productSchema = z.object({
  name: z.string(),
  barcode: z.string().nullable().optional(),
  sale_price_ttc: z.number(),
  discountPct: z.number(),
});

const schema = z.object({
  entries: z.array(z.object({ product: productSchema, qty: z.number().int().min(1).max(200) })).min(1),
  store_id: z.string().uuid().nullable().optional(),
  settings: z.object({
    widthMm: z.number(), heightMm: z.number(),
    opName: z.string().min(1).max(40),
    dateLabel: z.string().min(1).max(40),
    codeKind: z.enum(['qr', 'ean13']),
  }),
});

/**
 * Met en file un job d'impression d'étiquettes d'OPÉRATION COMMERCIALE pour
 * l'imprimante CloudPRNT ÉTIQUETTES de la boutique — même imprimante, même
 * file que la page Étiquettes classique (/api/cloudprnt/print-labels),
 * simplement un autre moteur de rendu (bandeau vertical, QR/EAN, prix soldé).
 */
export async function POST(req: Request) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;

  const printer = await resolveLabelPrinter(g.user.organizationId, parsed.data.store_id ?? null);
  if (!printer) return NextResponse.json({ error: 'NO_PRINTER' }, { status: 409 });

  const settings = parsed.data.settings as PromoLabelSettings;
  const entries = parsed.data.entries.map((e) => ({
    product: { ...e.product, barcode: e.product.barcode ?? null },
    qty: e.qty,
  }));
  const count = countPromoLabels(entries);

  let payload: Buffer;
  try {
    payload = await buildPromoLabelsStarPrnt(entries, settings);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[print-promo-labels] fabrication du job', err);
    return NextResponse.json(
      { error: 'BUILD_FAILED', message: (err as Error).message ?? 'Fabrication du job impossible.' },
      { status: 500 },
    );
  }

  const job = await enqueueJob({
    organizationId: g.user.organizationId,
    printerId: printer.id,
    contentType: PROMO_STARPRNT_CONTENT_TYPE,
    payload,
    title: `${settings.opName} — ${count} étiquette${count > 1 ? 's' : ''}`,
    userId: g.user.id,
  });

  return NextResponse.json({ ok: true, job_id: job.id, printer: printer.label, count });
}
