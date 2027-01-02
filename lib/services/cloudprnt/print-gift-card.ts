import 'server-only';
import { query } from '@/lib/db/client';
import { loadReceiptSettings } from '@/lib/settings/receipt-server';
import { resolveReceiptPrinter, resolveLabelPrinter, enqueueJob } from './queue';
import { buildGiftCardStarPrnt, STARPRNT_CONTENT_TYPE, type GiftCardReceiptData } from './receipt-star';
import { LABEL_KEY, mergeLabelDefaults } from '@/lib/settings/label';
import { buildGiftCardLabelStarPrnt, GIFT_CARD_LABEL_CONTENT_TYPE } from './gift-card-label-starprnt';

export class NoReceiptPrinterError extends Error {
  constructor() { super('NO_PRINTER'); }
}
export class GiftCardNotFoundError extends Error {
  constructor() { super('GIFT_CARD_NOT_FOUND'); }
}

/**
 * Met en file l'impression d'une carte cadeau sur l'imprimante TICKET de la
 * boutique. L'imprimante est résolue via la boutique de la vente d'origine si
 * elle existe, sinon l'imprimante par défaut de l'organisation.
 * Lève NoReceiptPrinterError si aucune imprimante ticket n'est configurée, pour
 * que l'appelant puisse basculer sur le PDF.
 */
export async function enqueueGiftCardPrint(args: {
  organizationId: string;
  userId: string;
  giftCardId: string;
  copies?: number;
}): Promise<{ printer_label: string; copies: number }> {
  const gc = await query<{
    code: string; initial_amount: string; balance: string;
    issued_at: string; expires_at: string | null; buyer_name: string | null;
    store_id: string | null; store_name: string | null; org_name: string;
  }>(
    `SELECT gc.code, gc.initial_amount::text AS initial_amount, gc.balance::text AS balance,
            gc.issued_at, gc.expires_at, gc.buyer_name,
            s.store_id AS store_id, st.name AS store_name, o.name AS org_name
       FROM gift_cards gc
       JOIN organizations o ON o.id = gc.organization_id
       LEFT JOIN sales s ON s.id = gc.sale_id
       LEFT JOIN stores st ON st.id = s.store_id
      WHERE gc.id = $1 AND gc.organization_id = $2`,
    [args.giftCardId, args.organizationId],
  );
  if (gc.rowCount === 0) throw new GiftCardNotFoundError();
  const r = gc.rows[0]!;

  const copies = Math.max(1, Math.min(5, Math.round(args.copies ?? 1)));
  const settings = await loadReceiptSettings(args.organizationId, r.store_id ?? null);
  const printer = await resolveReceiptPrinter(args.organizationId, r.store_id ?? null);
  if (!printer) throw new NoReceiptPrinterError();

  const data: GiftCardReceiptData = {
    code: r.code,
    initial_amount: Number(r.initial_amount),
    balance: Number(r.balance),
    issued_at: r.issued_at,
    expires_at: r.expires_at,
    buyer_name: r.buyer_name,
    org_name: r.org_name,
    store_name: r.store_name ?? r.org_name,
  };
  const payload = await buildGiftCardStarPrnt(data, settings, printer.paper_width, printer.print_width_dots);

  for (let i = 0; i < copies; i++) {
    await enqueueJob({
      organizationId: args.organizationId, printerId: printer.id,
      contentType: STARPRNT_CONTENT_TYPE, payload,
      title: `Carte cadeau ${r.code}${copies > 1 ? ` (${i + 1}/${copies})` : ''}`,
      userId: args.userId,
    });
  }
  return { printer_label: printer.label, copies };
}

export class NoLabelPrinterError extends Error {
  constructor() { super('NO_LABEL_PRINTER'); }
}

/**
 * Met en file l'impression d'une étiquette CARTE CADEAU (code-barres — même
 * symbologie/valeur que sur le ticket —, montant, date de validité) sur
 * l'imprimante ÉTIQUETTES de la boutique, EN PLUS du ticket. Lève
 * NoLabelPrinterError si aucune imprimante étiquette n'est configurée : à la
 * différence du ticket, il n'existe ici aucun repli (pas de PDF étiquette) —
 * l'appelant doit simplement ignorer ce cas, silencieusement.
 */
export async function enqueueGiftCardLabelPrint(args: {
  organizationId: string;
  userId: string;
  giftCardId: string;
}): Promise<{ printer_label: string }> {
  const gc = await query<{
    code: string; initial_amount: string; expires_at: string | null; store_id: string | null;
  }>(
    `SELECT gc.code, gc.initial_amount::text AS initial_amount, gc.expires_at,
            s.store_id AS store_id
       FROM gift_cards gc
       LEFT JOIN sales s ON s.id = gc.sale_id
      WHERE gc.id = $1 AND gc.organization_id = $2`,
    [args.giftCardId, args.organizationId],
  );
  if (gc.rowCount === 0) throw new GiftCardNotFoundError();
  const r = gc.rows[0]!;

  const printer = await resolveLabelPrinter(args.organizationId, r.store_id ?? null);
  if (!printer) throw new NoLabelPrinterError();

  const st = await query<{ value: unknown }>(
    `SELECT value FROM settings WHERE organization_id = $1 AND key = $2`,
    [args.organizationId, LABEL_KEY],
  );
  const settings = mergeLabelDefaults((st.rows[0]?.value as Record<string, unknown>) ?? null);

  const payload = await buildGiftCardLabelStarPrnt(
    { code: r.code, amount: Number(r.initial_amount), expires_at: r.expires_at },
    settings,
  );

  await enqueueJob({
    organizationId: args.organizationId, printerId: printer.id,
    contentType: GIFT_CARD_LABEL_CONTENT_TYPE, payload,
    title: `Étiquette carte cadeau ${r.code}`,
    userId: args.userId,
  });
  return { printer_label: printer.label };
}
