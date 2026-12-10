'use client';

import { useEffect, useState } from 'react';
import PageHeader from '@/components/PageHeader';

interface TaxRate { id: string; code: string; label: string; rate: number; is_default: boolean }
interface PayMethod { kind: string; label: string; is_active: boolean; position: number }

// Modes pertinents pour un encaissement SANS caisse ouverte : les espèces
// supposent un tiroir physique, qui n'existe pas ici ; carte cadeau/avoir et
// « en compte » supposent une fiche client, qu'on exclut délibérément (les
// mariages restent anonymes — voir lib/services/remote-checkout.ts).
const ALLOWED_KINDS = new Set(['card', 'check', 'transfer', 'other']);

export default function RemoteCheckoutForm({ stores }: { stores: { id: string; name: string }[] }) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [taxRateCode, setTaxRateCode] = useState('');
  const [method, setMethod] = useState<string>('transfer');
  const [reference, setReference] = useState('');

  const [taxRates, setTaxRates] = useState<TaxRate[]>([]);
  const [methods, setMethods] = useState<PayMethod[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(true);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ saleId: string; receiptNumber: string } | null>(null);

  useEffect(() => {
    void (async () => {
      setLoadingOptions(true);
      const r = await fetch('/api/tax-rates');
      if (r.ok) {
        const j = await r.json();
        const rows = (j.tax_rates ?? []) as TaxRate[];
        setTaxRates(rows);
        setTaxRateCode((prev) => prev || rows.find((t) => t.is_default)?.code || rows[0]?.code || '');
      }
      setLoadingOptions(false);
    })();
  }, []);

  useEffect(() => {
    if (!storeId) return;
    void (async () => {
      const r = await fetch(`/api/payment-methods?store_id=${storeId}`);
      if (r.ok) {
        const j = await r.json();
        const list = ((j.methods ?? []) as PayMethod[])
          .filter((m) => m.is_active && ALLOWED_KINDS.has(m.kind))
          .sort((a, b) => a.position - b.position);
        setMethods(list);
        setMethod((prev) => (list.some((m) => m.kind === prev) ? prev : (list.find((m) => m.kind === 'transfer')?.kind ?? list[0]?.kind ?? 'transfer')));
      }
    })();
  }, [storeId]);

  const amountNum = Number(amount.replace(',', '.'));
  const canSubmit = !!storeId && label.trim().length > 0 && Number.isFinite(amountNum) && amountNum > 0 && !!taxRateCode && !!method;

  async function submit() {
    if (!canSubmit) return;
    setBusy(true); setError(null); setSuccess(null);
    const r = await fetch('/api/remote-checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        store_id: storeId, label: label.trim(), amount_ttc: amountNum,
        tax_rate_code: taxRateCode, method, reference: reference.trim() || undefined,
      }),
    });
    setBusy(false);
    if (r.ok) {
      const j = await r.json();
      setSuccess({ saleId: j.sale_id, receiptNumber: j.receipt_number });
      setLabel(''); setAmount(''); setReference('');
    } else {
      const j = await r.json().catch(() => ({}));
      setError(j.message ?? 'Échec de l’encaissement.');
    }
  }

  return (
    <div className="p-6 md:p-8 space-y-5 max-w-2xl">
      <PageHeader
        title="Encaissement à distance"
        subtitle="Acompte ou solde d'une prestation (ex. fleurissement mariage) réglé par virement — sans se connecter à la caisse de la boutique."
      />

      {stores.length === 0 ? (
        <p className="text-sm text-ink-soft">Aucune boutique accessible.</p>
      ) : (
        <div className="card p-5 space-y-4">
          <label className="block text-sm">
            <span className="text-ink-soft">Boutique</span>
            <select className="input h-11 w-full mt-1" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>

          <label className="block text-sm">
            <span className="text-ink-soft">Libellé</span>
            <input
              className="input h-11 w-full mt-1" placeholder="Ex. Acompte mariage, Solde…"
              value={label} onChange={(e) => setLabel(e.target.value)}
            />
            <span className="mt-1 block text-xs text-ink-soft">
              Texte libre : ce n&apos;est pas un article du catalogue, et aucune fiche client n&apos;est créée.
            </span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm">
              <span className="text-ink-soft">Montant TTC (€)</span>
              <input
                className="input h-11 w-full mt-1 text-right tabular-nums" inputMode="decimal"
                placeholder="0,00" value={amount} onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              <span className="text-ink-soft">Taux de TVA</span>
              <select
                className="input h-11 w-full mt-1" value={taxRateCode}
                onChange={(e) => setTaxRateCode(e.target.value)} disabled={loadingOptions}
              >
                {taxRates.map((t) => (
                  <option key={t.id} value={t.code}>{t.label} ({t.rate}%)</option>
                ))}
              </select>
            </label>
          </div>

          <div className="text-sm">
            <span className="text-ink-soft">Mode de règlement</span>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {methods.map((m) => (
                <button
                  key={m.kind}
                  type="button"
                  aria-pressed={method === m.kind}
                  onClick={() => setMethod(m.kind)}
                  className={`h-11 rounded-xl border px-3 text-sm font-medium transition-colors ${
                    method === m.kind
                      ? 'border-transparent text-white shadow-sm'
                      : 'border-border hover:bg-gray-50 text-ink'
                  }`}
                  style={method === m.kind ? { backgroundColor: 'var(--primary)' } : undefined}
                >
                  {m.label}
                </button>
              ))}
              {methods.length === 0 && storeId && (
                <p className="text-xs text-ink-soft col-span-2">Aucun mode de règlement éligible configuré pour cette boutique.</p>
              )}
            </div>
          </div>

          <label className="block text-sm">
            <span className="text-ink-soft">Référence (facultatif)</span>
            <input
              className="input h-11 w-full mt-1" placeholder="Ex. référence du virement"
              value={reference} onChange={(e) => setReference(e.target.value)}
            />
          </label>

          {error && <p className="text-sm text-danger">{error}</p>}
          {success && (
            <div className="rounded-xl bg-success/10 px-3 py-2 text-sm text-success flex items-center justify-between gap-3">
              <span>Encaissé — ticket {success.receiptNumber}.</span>
              <a
                href={`/api/receipts/by-sale/${success.saleId}/pdf`} target="_blank" rel="noreferrer"
                className="font-medium underline whitespace-nowrap"
              >
                Voir le ticket
              </a>
            </div>
          )}

          <div className="flex justify-end">
            <button className="btn-primary h-11 px-5" disabled={busy || !canSubmit} onClick={() => void submit()}>
              {busy ? '…' : 'Encaisser'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
