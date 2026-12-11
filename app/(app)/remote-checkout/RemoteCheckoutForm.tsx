'use client';

import { useEffect, useState } from 'react';
import PageHeader from '@/components/PageHeader';

interface TaxRate { id: string; code: string; label: string; rate: number; is_default: boolean }
interface PayMethod { kind: string; label: string; is_active: boolean; position: number }
interface Category { id: string; name: string; default_tax_rate_id: string | null }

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
  const [categoryId, setCategoryId] = useState('');
  const [method, setMethod] = useState<string>('transfer');
  const [reference, setReference] = useState('');

  const [categories, setCategories] = useState<Category[]>([]);
  const [taxRates, setTaxRates] = useState<TaxRate[]>([]);
  const [methods, setMethods] = useState<PayMethod[]>([]);
  const [loadingCategories, setLoadingCategories] = useState(true);
  // Un échec (réseau, 500 côté serveur…) laissait jusqu'ici le champ TVA
  // bloqué indéfiniment : vide (aucune option reçue) ET désactivé pour
  // toujours (le flag de chargement ne retombait jamais à false, faute de
  // try/finally). Même soin ici pour la catégorie, qui a pris sa place et
  // porte le même risque : on rend l'échec visible, avec un bouton pour
  // refaire l'essai, plutôt qu'un champ muet qui ne répond plus.
  const [categoriesError, setCategoriesError] = useState(false);
  const [categoriesReloadKey, setCategoriesReloadKey] = useState(0);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ saleId: string; receiptNumber: string } | null>(null);

  // Taux applicables : chargés uniquement pour afficher le « (X %) » à côté
  // de chaque catégorie qui a son propre taux par défaut — purement indicatif,
  // la TVA réellement appliquée est toujours résolue côté serveur (catégorie
  // → à défaut taux par défaut de la boutique → à défaut de l'organisation,
  // voir lib/services/remote-checkout.ts). Un échec ici n'empêche donc pas
  // d'encaisser : on affiche juste les catégories sans ce détail.
  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch('/api/tax-rates');
        if (!r.ok) return;
        const j = await r.json();
        setTaxRates((j.tax_rates ?? []) as TaxRate[]);
      } catch { /* purement indicatif, voir commentaire ci-dessus */ }
    })();
  }, []);

  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    void (async () => {
      setLoadingCategories(true);
      setCategoriesError(false);
      try {
        const r = await fetch(`/api/categories?store_id=${storeId}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        const rows = (j.categories ?? []) as Category[];
        if (cancelled) return;
        setCategories(rows);
        setCategoryId((prev) => (rows.some((c) => c.id === prev) ? prev : (rows[0]?.id ?? '')));
      } catch {
        if (!cancelled) setCategoriesError(true);
      } finally {
        if (!cancelled) setLoadingCategories(false);
      }
    })();
    return () => { cancelled = true; };
  }, [storeId, categoriesReloadKey]);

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
  const canSubmit = !!storeId && label.trim().length > 0 && Number.isFinite(amountNum) && amountNum > 0 && !!categoryId && !!method;

  async function submit() {
    if (!canSubmit) return;
    setBusy(true); setError(null); setSuccess(null);
    const r = await fetch('/api/remote-checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        store_id: storeId, label: label.trim(), amount_ttc: amountNum,
        category_id: categoryId, method, reference: reference.trim() || undefined,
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

  // Taux affiché à côté d'une catégorie qui a le sien en propre —
  // simple reflet des taux chargés plus haut, jamais la valeur qui sera
  // réellement appliquée si la catégorie n'en a pas (résolution serveur).
  function categoryRateHint(c: Category): string | null {
    if (!c.default_tax_rate_id) return null;
    const t = taxRates.find((x) => x.id === c.default_tax_rate_id);
    return t ? `${formatRate(t.rate)}%` : null;
  }

  const selectedStore = stores.find((s) => s.id === storeId) ?? null;
  const selectedMethod = methods.find((m) => m.kind === method) ?? null;
  const selectedCategory = categories.find((c) => c.id === categoryId) ?? null;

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
                <span className="text-ink-soft">Catégorie</span>
                {categoriesError ? (
                  <div className="mt-1 flex items-center gap-2">
                    <p className="text-xs text-danger flex-1">Échec du chargement.</p>
                    <button
                      type="button" className="btn-soft h-9 px-3 text-xs whitespace-nowrap"
                      onClick={() => setCategoriesReloadKey((k) => k + 1)}
                    >
                      Réessayer
                    </button>
                  </div>
                ) : (
                  <select
                    className="input h-11 w-full mt-1" value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)} disabled={loadingCategories}
                  >
                    {categories.length === 0 && <option value="">—</option>}
                    {categories.map((c) => {
                      const hint = categoryRateHint(c);
                      return <option key={c.id} value={c.id}>{c.name}{hint ? ` (${hint})` : ''}</option>;
                    })}
                  </select>
                )}
                <span className="mt-1 block text-xs text-ink-soft">
                  Fixe la TVA appliquée : celle par défaut de la catégorie, sinon celle de la boutique.
                </span>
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
                <dt className="text-ink-soft">Catégorie</dt>
                <dd className="font-medium text-right truncate">{selectedCategory?.name ?? '—'}</dd>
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
