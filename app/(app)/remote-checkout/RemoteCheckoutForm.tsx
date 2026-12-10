'use client';

import { useEffect, useState } from 'react';
import PageHeader from '@/components/PageHeader';

interface TaxRate { id: string; code: string; label: string; rate: number; is_default: boolean }
interface PayMethod { kind: string; label: string; is_active: boolean; position: number }

// `tax_rates.rate` est un NUMERIC Postgres : il revient en JSON avec ses
// décimales de stockage (ex. "10.000"), jamais la valeur « propre » qu'on
// veut afficher (10 %).
function formatRate(rate: number): string {
  return Number(rate).toString();
}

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
  // Un échec (réseau, 500 côté serveur…) laissait jusqu'ici le champ TVA
  // bloqué indéfiniment : vide (aucune option reçue) ET désactivé pour
  // toujours (le flag de chargement ne retombait jamais à false, faute de
  // try/finally). On rend l'échec visible, avec un bouton pour refaire
  // l'essai, plutôt qu'un champ muet qui ne répond plus.
  const [taxRatesError, setTaxRatesError] = useState(false);
  const [taxRatesReloadKey, setTaxRatesReloadKey] = useState(0);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ saleId: string; receiptNumber: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoadingOptions(true);
      setTaxRatesError(false);
      try {
        const r = await fetch('/api/tax-rates');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        const rows = (j.tax_rates ?? []) as TaxRate[];
        if (cancelled) return;
        setTaxRates(rows);
        setTaxRateCode((prev) => prev || rows.find((t) => t.is_default)?.code || rows[0]?.code || '');
      } catch {
        if (!cancelled) setTaxRatesError(true);
      } finally {
        if (!cancelled) setLoadingOptions(false);
      }
    })();
    return () => { cancelled = true; };
  }, [taxRatesReloadKey]);

  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch(`/api/payment-methods?store_id=${storeId}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        const list = ((j.methods ?? []) as PayMethod[])
          .filter((m) => m.is_active && ALLOWED_KINDS.has(m.kind))
          .sort((a, b) => a.position - b.position);
        if (cancelled) return;
        setMethods(list);
        setMethod((prev) => (list.some((m) => m.kind === prev) ? prev : (list.find((m) => m.kind === 'transfer')?.kind ?? list[0]?.kind ?? 'transfer')));
      } catch {
        // Repli silencieux : le bloc « Mode de règlement » affiche déjà un
        // message quand `methods` reste vide (configuration ou échec réseau).
      }
    })();
    return () => { cancelled = true; };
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

  const selectedStore = stores.find((s) => s.id === storeId) ?? null;
  const selectedMethod = methods.find((m) => m.kind === method) ?? null;
  const selectedTax = taxRates.find((t) => t.code === taxRateCode) ?? null;

  return (
    <div className="p-6 md:p-8 space-y-6">
      <PageHeader
        title="Encaissement à distance"
        subtitle="Acompte ou solde d'une prestation (ex. fleurissement mariage) réglé par virement — sans se connecter à la caisse de la boutique."
      />

      {stores.length === 0 ? (
        <p className="text-sm text-ink-soft">Aucune boutique accessible.</p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] gap-6 items-start">
          {/* Colonne principale — le formulaire */}
          <div className="card p-6 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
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
              </label>
            </div>
            <p className="-mt-3 text-xs text-ink-soft">
              Le libellé est un texte libre : ce n&apos;est pas un article du catalogue, et aucune fiche client n&apos;est créée.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <label className="block text-sm">
                <span className="text-ink-soft">Montant TTC (€)</span>
                <input
                  className="input h-11 w-full mt-1 text-right tabular-nums" inputMode="decimal"
                  placeholder="0,00" value={amount} onChange={(e) => setAmount(e.target.value)}
                />
              </label>
              <label className="block text-sm">
                <span className="text-ink-soft">Taux de TVA</span>
                {taxRatesError ? (
                  <div className="mt-1 flex items-center gap-2">
                    <p className="text-xs text-danger flex-1">Échec du chargement.</p>
                    <button
                      type="button" className="btn-soft h-9 px-3 text-xs whitespace-nowrap"
                      onClick={() => setTaxRatesReloadKey((k) => k + 1)}
                    >
                      Réessayer
                    </button>
                  </div>
                ) : (
                  <select
                    className="input h-11 w-full mt-1" value={taxRateCode}
                    onChange={(e) => setTaxRateCode(e.target.value)} disabled={loadingOptions}
                  >
                    {taxRates.map((t) => (
                      <option key={t.id} value={t.code}>{t.label} ({formatRate(t.rate)}%)</option>
                    ))}
                  </select>
                )}
              </label>
            </div>

            <div className="text-sm">
              <span className="text-ink-soft">Mode de règlement</span>
              <div className="mt-1 grid grid-cols-2 sm:grid-cols-4 gap-2">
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
                  <p className="text-xs text-ink-soft col-span-full">Aucun mode de règlement éligible configuré pour cette boutique.</p>
                )}
              </div>
            </div>

            <label className="block text-sm">
              <span className="text-ink-soft">Référence (facultatif)</span>
              <input
                className="input h-11 w-full mt-1 sm:max-w-sm" placeholder="Ex. référence du virement"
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

            <div className="flex justify-end pt-1">
              <button className="btn-primary h-11 px-5" disabled={busy || !canSubmit} onClick={() => void submit()}>
                {busy ? '…' : 'Encaisser'}
              </button>
            </div>
          </div>

          {/* Colonne latérale — récapitulatif avant validation */}
          <div className="card p-6 space-y-4 lg:sticky lg:top-6">
            <h3 className="font-semibold">Récapitulatif</h3>
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">Boutique</dt>
                <dd className="font-medium text-right truncate">{selectedStore?.name ?? '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">Libellé</dt>
                <dd className="font-medium text-right truncate">{label.trim() || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">Montant TTC</dt>
                <dd className="font-semibold text-right tabular-nums">
                  {Number.isFinite(amountNum) && amountNum > 0 ? amountNum.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }) : '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">TVA</dt>
                <dd className="font-medium text-right">{selectedTax ? `${formatRate(selectedTax.rate)}%` : '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-soft">Règlement</dt>
                <dd className="font-medium text-right">{selectedMethod?.label ?? '—'}</dd>
              </div>
              {reference.trim() && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-ink-soft">Référence</dt>
                  <dd className="font-medium text-right truncate">{reference.trim()}</dd>
                </div>
              )}
            </dl>
            <p className="pt-3 border-t border-border text-xs text-ink-soft">
              Crée une vente scellée sur la caisse « Commandes automatiques » de cette boutique, visible ensuite dans Ventes et Ma journée.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
