import { NextResponse } from 'next/server';
import { z } from 'zod';
import { query } from '@/lib/db/client';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson } from '@/lib/validation/api';
import { mergeLabelDefaults, LABEL_KEY } from '@/lib/settings/label';
import { PRINTABLE_HEIGHT_MM } from '@/lib/services/cloudprnt/starprnt';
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

  // Dimensions du rouleau réellement en service (Réglages → Étiquettes),
  // JAMAIS celles envoyées par le client : la largeur vient du réglage de
  // l'organisation, la hauteur est TOUJOURS la hauteur réellement imprimable
  // du format à marque noire (migration starprnt.ts), pas la hauteur
  // "logique" du gabarit — un format plus haut (30 mm) sur un rouleau au pas
  // de 25 mm déborde sur l'étiquette suivante, ce qui s'est produit en vrai.
  const st = await query<{ value: unknown }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [g.user.organizationId, LABEL_KEY],
  );
  const shopSettings = mergeLabelDefaults((st.rows[0]?.value as Record<string, unknown>) ?? null);
  const settings: PromoLabelSettings = {
    ...parsed.data.settings,
    widthMm: shopSettings.width_mm,
    heightMm: PRINTABLE_HEIGHT_MM,
  };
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
