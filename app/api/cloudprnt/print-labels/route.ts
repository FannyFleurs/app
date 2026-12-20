import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/auth/guards';
import { parseJson } from '@/lib/validation/api';
import { query } from '@/lib/db/client';
import { mergeLabelDefaults, LABEL_KEY } from '@/lib/settings/label';
import { buildLabelsStarPrnt, countLabels, dernierMoteurJob, STARPRNT_CONTENT_TYPE } from '@/lib/services/cloudprnt/starprnt';
import { resolveLabelPrinter, enqueueJob } from '@/lib/services/cloudprnt/queue';
import type { LabelProduct } from '@/lib/services/label-print';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const productSchema = z.object({
  name: z.string(),
  sku: z.string().nullable().optional(),
  barcode: z.string().nullable().optional(),
  sale_price_ttc: z.number(),
  discount_type: z.enum(['percent', 'amount']).nullable().optional(),
  discount_value: z.number().nullable().optional(),
});

const schema = z.object({
  entries: z.array(z.object({ product: productSchema, qty: z.number().int().min(1).max(200) })).min(1),
  store_id: z.string().uuid().nullable().optional(),
  // Force l'absence de code-barres pour CET envoi uniquement, sans toucher
  // au réglage enregistré (bouton dédié « Imprimer sans code-barres »).
  no_barcode: z.boolean().optional(),
});

/**
 * Met en file un job d'impression d'étiquettes pour l'imprimante CloudPRNT
 * (mC-Label3). L'imprimante récupérera le job à son prochain sondage.
 */
export async function POST(req: Request) {
  const g = await requirePermission('products.read');
  if ('response' in g) return g.response;
  const parsed = await parseJson(req, schema);
  if ('response' in parsed) return parsed.response;

  const printer = await resolveLabelPrinter(g.user.organizationId, parsed.data.store_id ?? null);
  if (!printer) return NextResponse.json({ error: 'NO_PRINTER' }, { status: 409 });

  const st = await query<{ value: unknown }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [g.user.organizationId, LABEL_KEY],
  );
  let settings = mergeLabelDefaults((st.rows[0]?.value as Record<string, unknown>) ?? null);
  if (parsed.data.no_barcode) settings = { ...settings, show_barcode: false };

  const entries = parsed.data.entries.map((e) => ({ product: e.product as LabelProduct, qty: e.qty }));
  const count = countLabels(entries);

  // Le motif d'un échec doit remonter à l'écran : « Échec de l'envoi » sans
  // raison a coûté plusieurs allers-retours au comptoir.
  let payload: Buffer;
  try {
    payload = await buildLabelsStarPrnt(entries, settings);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[print-labels] fabrication du job', err);
    return NextResponse.json(
      { error: 'BUILD_FAILED', message: (err as Error).message ?? 'Fabrication du job impossible.' },
      { status: 500 },
    );
  }

  const job = await enqueueJob({
    organizationId: g.user.organizationId,
    printerId: printer.id,
    contentType: STARPRNT_CONTENT_TYPE,
    payload,
    title: `${count} étiquette${count > 1 ? 's' : ''}`,
    userId: g.user.id,
  });

  return NextResponse.json({
    ok: true, job_id: job.id, printer: printer.label, count, ...dernierMoteurJob(),
  });
}
