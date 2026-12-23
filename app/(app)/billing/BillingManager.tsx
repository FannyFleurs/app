'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import PageHeader from '@/components/PageHeader';
import SendInvoiceEmailModal from '@/components/SendInvoiceEmailModal';
import InvoiceReminderModal from '@/components/InvoiceReminderModal';
import { confirmThemed, promptThemed, alertThemed } from '@/lib/ui/dialog';

interface CustomerRow {
  id: string;
  name: string;
  account_balance: number;
  uninvoiced_count: number;
  pending_invoices: number;
  pending_ttc: number;
}
interface SaleRow {
  id: string;
  receipt_number: string | null;
  validated_at: string | null;
  total_ttc: number;
  deferred_amount: number;
}
interface InvoiceRow {
  id: string;
  number: string | null;
  issue_date: string | null;
  due_date: string | null;
  total_ttc: number;
  status: string;
  /** Date du premier envoi par email (null = jamais envoyée par email). */
  sent_at: string | null;
  last_reminder_at: string | null;
  reminder_count: number;
  /** Facture de période, ni réglée même partiellement : seul cas
   *  annulable (voir InvoiceService.cancelPeriodInvoice). */
  cancellable: boolean;
}
interface SettledInvoiceRow {
  id: string;
  number: string | null;
  issue_date: string | null;
  total_ttc: number;
  paid_at: string | null;
  payment_method: string | null;
  sent_at: string | null;
}
interface Detail {
  customer: { id: string; name: string; account_balance: number; email: string | null };
  sales: SaleRow[];
  invoices: InvoiceRow[];
  settled_invoices: SettledInvoiceRow[];
}

const eur = (n: number) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const dateFr = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('fr-FR') : '—';

const INVOICE_STATUS: Record<string, string> = {
  validated: 'Validée', sent: 'Envoyée', partially_paid: 'Part. payée', overdue: 'En retard',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Espèces', card: 'Carte bancaire', check: 'Chèque', transfer: 'Virement', other: 'Autre',
};

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Périodes rapides pour la facturation (calculées à l'affichage). */
function PERIOD_PRESETS(): { label: string; from: string; to: string }[] {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const q = Math.floor(m / 3); // trimestre courant (0..3)
  return [
    { label: "Aujourd'hui", from: iso(now), to: iso(now) },
    { label: 'Mois en cours', from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) },
    { label: 'Mois passé', from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) },
    { label: 'Trimestre en cours', from: iso(new Date(y, q * 3, 1)), to: iso(new Date(y, q * 3 + 3, 0)) },
    { label: 'Trimestre passé', from: iso(new Date(y, q * 3 - 3, 1)), to: iso(new Date(y, q * 3, 0)) },
  ];
}

export default function BillingManager({ canInvoice }: { canInvoice: boolean }) {
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sélection des tickets pour la facture de période.
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  // Modale de règlement de facture.
  const [settling, setSettling] = useState<InvoiceRow | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleMethod, setSettleMethod] = useState('');

  // Génération manuelle des factures mensuelles.
  const [monthlyBusy, setMonthlyBusy] = useState(false);
  const [monthlyInfo, setMonthlyInfo] = useState<string | null>(null);

  // Envoi d'une facture par email depuis la ligne.
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [emailModalFor, setEmailModalFor] = useState<InvoiceRow | null>(null);

  // Relance d'une facture impayée.
  const [reminderFor, setReminderFor] = useState<InvoiceRow | null>(null);
  const [reminding, setReminding] = useState(false);
  const [reminderError, setReminderError] = useState<string | null>(null);
  const [remindedId, setRemindedId] = useState<string | null>(null);

  // Annulation d'une facture de période (ex. générée par erreur).
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  // Tous les clients de cette liste ont un solde négatif (filtre serveur) —
  // leur somme (inversée) est donc le total réellement dû, toutes boutiques
  // et tous clients « en compte » confondus.
  const totalDue = useMemo(
    () => customers.reduce((sum, c) => sum + (c.account_balance < 0 ? -c.account_balance : 0), 0),
    [customers],
  );

  const loadCustomers = useCallback(async () => {
    const r = await fetch('/api/billing/customers');
    if (r.ok) setCustomers((await r.json()).customers as CustomerRow[]);
    setLoading(false);
  }, []);

  useEffect(() => { void loadCustomers(); }, [loadCustomers]);

  async function runMonthly() {
    setMonthlyBusy(true); setMonthlyInfo(null); setError(null);
    const r = await fetch('/api/billing/monthly-run', { method: 'POST' });
    setMonthlyBusy(false);
    if (!r.ok) { setError('Échec de la génération mensuelle.'); return; }
    const j = await r.json() as { generated: unknown[]; skipped: unknown[] };
    const n = j.generated.length;
    setMonthlyInfo(
      n === 0
        ? 'Aucune facture à générer (rien à facturer pour les clients mensuels).'
        : `${n} facture${n > 1 ? 's' : ''} mensuelle${n > 1 ? 's' : ''} générée${n > 1 ? 's' : ''}.`,
    );
    await loadCustomers();
    if (selectedId) await loadDetail(selectedId);
    setTimeout(() => setMonthlyInfo(null), 6000);
  }

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setError(null);
    const r = await fetch(`/api/billing/customers/${id}`);
    if (r.ok) {
      const d = (await r.json()) as Detail;
      setDetail(d);
      // Coche tous les tickets par défaut.
      setChecked(Object.fromEntries(d.sales.map((s) => [s.id, true])));
    } else {
      setDetail(null);
    }
    setDetailLoading(false);
  }, []);

  function select(id: string) {
    setSelectedId(id);
    setFrom(''); setTo('');
    void loadDetail(id);
  }

  // Tickets visibles selon le filtre de période.
  const visibleSales = useMemo(() => {
    if (!detail) return [];
    return detail.sales.filter((s) => {
      if (!s.validated_at) return !from && !to;
      const d = s.validated_at.slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
  }, [detail, from, to]);

  const selectedSales = visibleSales.filter((s) => checked[s.id]);
  const selectedTotal = selectedSales.reduce((a, s) => a + s.total_ttc, 0);

  function toggle(id: string) {
    setChecked((c) => ({ ...c, [id]: !c[id] }));
  }
  function setAllVisible(v: boolean) {
    setChecked((c) => {
      const next = { ...c };
      for (const s of visibleSales) next[s.id] = v;
      return next;
    });
  }

  async function invoicePeriod() {
    if (!detail || selectedSales.length === 0) return;
    setBusy(true); setError(null);
    const r = await fetch('/api/billing/invoice', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customer_id: detail.customer.id, sale_ids: selectedSales.map((s) => s.id) }),
    });
    setBusy(false);
    if (r.ok) {
      await Promise.all([loadDetail(detail.customer.id), loadCustomers()]);
    } else {
      const j = await r.json().catch(() => null);
      setError(j?.message ?? 'Échec de la facturation.');
    }
  }

  async function sendInvoice(invoiceId: string, email?: string) {
    setSendingId(invoiceId); setSendError(null);
    const r = await fetch(`/api/invoices/${invoiceId}/email`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(email ? { email } : {}),
    });
    setSendingId(null);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setSendError(j.message ?? j.error ?? 'Échec de l\'envoi.');
      return;
    }
    setEmailModalFor(null);
    setSentId(invoiceId);
    setTimeout(() => setSentId(null), 4000);
  }

  function onSendClick(inv: InvoiceRow) {
    if (detail?.customer.email) {
      void sendInvoice(inv.id);
    } else {
      setSendError(null);
      setEmailModalFor(inv);
    }
  }

  async function sendReminder(email?: string) {
    if (!reminderFor || !detail) return;
    setReminding(true); setReminderError(null);
    const r = await fetch(`/api/invoices/${reminderFor.id}/reminder`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(email ? { email } : {}),
    });
    setReminding(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setReminderError(j.message ?? 'Échec de l\'envoi de la relance.');
      return;
    }
    const id = reminderFor.id;
    setReminderFor(null);
    setRemindedId(id);
    setTimeout(() => setRemindedId(null), 4000);
    await loadDetail(detail.customer.id);
  }

  function openReminder(inv: InvoiceRow) {
    setReminderError(null);
    setReminderFor(inv);
  }

  // Annule une facture de période (ex. générée par erreur) : motif requis,
  // puis confirmation explicite (irréversible). Les tickets qu'elle
  // regroupait redeviennent facturables — voir InvoiceService.cancelPeriodInvoice.
  async function cancelInvoice(inv: InvoiceRow) {
    if (!detail) return;
    const reason = await promptThemed({
      title: 'Annuler la facture',
      message: 'Motif de l\'annulation (obligatoire, conservé dans l\'historique) :',
      placeholder: 'ex. Générée par erreur',
    });
    if (!reason || !reason.trim()) return;
    if (!(await confirmThemed({
      title: 'Confirmer l\'annulation',
      message: `Annuler la facture ${inv.number ?? ''} (${eur(inv.total_ttc)}) ? Les tickets qu'elle regroupait redeviendront facturables normalement. Cette action est définitive.`,
      confirmLabel: 'Annuler la facture',
      danger: true,
    }))) return;

    setCancellingId(inv.id); setError(null);
    const r = await fetch(`/api/invoices/${inv.id}/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    setCancellingId(null);
    if (r.ok) {
      await Promise.all([loadDetail(detail.customer.id), loadCustomers()]);
    } else {
      const j = await r.json().catch(() => ({}));
      await alertThemed({ message: j.message ?? j.error ?? 'Échec de l\'annulation.' });
    }
  }

  function openSettle(inv: InvoiceRow) {
    setSettling(inv);
    setSettleAmount(inv.total_ttc.toFixed(2));
    setSettleMethod('');
    setError(null);
  }

  async function confirmSettle() {
    if (!settling || !detail) return;
    const amount = Number(settleAmount.replace(',', '.'));
    if (!(amount > 0)) { setError('Montant invalide.'); return; }
    if (!settleMethod) { setError('Choisissez le mode de règlement.'); return; }
    setBusy(true); setError(null);
    const r = await fetch(`/api/invoices/${settling.id}/settle`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, method: settleMethod }),
    });
    setBusy(false);
    if (r.ok) {
      setSettling(null);
      await Promise.all([loadDetail(detail.customer.id), loadCustomers()]);
    } else {
      const j = await r.json().catch(() => null);
      setError(j?.message ?? 'Échec du règlement.');
    }
  }

  return (
    <div className="flex flex-col md:h-full md:overflow-hidden">
      <div className="px-6 md:px-8 pt-6 md:pt-8 pb-4 shrink-0 border-b border-border">
        <PageHeader
          title="Facturation"
          subtitle="Clients « en compte » : facturez les tickets par période et soldez les règlements."
          actions={
            <div className="flex items-center gap-3 flex-wrap">
              {!loading && (
                <div className="text-sm whitespace-nowrap">
                  <span className="text-ink-soft">Total en compte : </span>
                  <span className="font-semibold text-danger">{eur(totalDue)}</span>
                </div>
              )}
              {canInvoice && (
                <button
                  onClick={() => void runMonthly()}
                  disabled={monthlyBusy}
                  // Masqué sur mobile (retour utilisateur : trop présent à côté
                  // du titre, cliqué par erreur, ce qui a généré des factures à
                  // tort). Reste disponible sur desktop, où il ne se trouve pas
                  // sur un chemin de lecture/défilement aussi exposé.
                  className="hidden md:inline-flex btn-soft text-sm whitespace-nowrap"
                  title="Génère les factures de tous les clients en « facturation mensuelle » (regroupe leurs tickets « en compte » non facturés)."
                >
                  {monthlyBusy ? 'Génération…' : 'Générer les factures mensuelles'}
                </button>
              )}
            </div>
          }
        />
        {monthlyInfo && (
          <div className="mt-3 rounded-xl bg-success/10 px-3 py-2 text-sm text-success">{monthlyInfo}</div>
        )}
      </div>

      <div className="flex-1 md:overflow-hidden grid md:grid-cols-[22rem_1fr]">
        {/* Colonne clients — basculée en « liste ↔ détail » sur mobile
            (comme CustomersList.tsx) : les deux colonnes ne peuvent pas
            tenir empilées sur un seul écran, sélectionner un client obligeait
            sinon à dérouler toute la liste pour atteindre sa facturation. */}
        <aside className={`border-b md:border-b-0 md:border-r border-border md:overflow-y-auto ${
          selectedId ? 'hidden md:block' : 'block'
        }`}>
          {loading ? (
            <p className="p-4 text-sm text-ink-soft">Chargement…</p>
          ) : customers.length === 0 ? (
            <p className="p-4 text-sm text-ink-soft">Aucun client avec un solde en compte à régler.</p>
          ) : (
            <ul className="divide-y divide-border">
              {customers.map((c) => (
                <li key={c.id}>
                  <button
                    onClick={() => select(c.id)}
                    // Ligne du client actuellement affiché : surlignée dans les
                    // tons de la marque (--brand-primary-soft, jamais neutralisé
                    // par le BO) — bg-accent-soft seul y était trop pâle pour
                    // vraiment se voir (palette neutre charcoal du BO).
                    className="w-full text-left px-4 py-3 hover:bg-gray-50"
                    style={selectedId === c.id ? { backgroundColor: 'var(--brand-primary-soft)' } : undefined}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{c.name}</span>
                      <span className="text-danger font-semibold tabular-nums shrink-0">{eur(c.account_balance)}</span>
                    </div>
                    <div className="mt-1 flex gap-2 text-xs text-ink-soft">
                      {c.uninvoiced_count > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                          {c.uninvoiced_count} ticket{c.uninvoiced_count > 1 ? 's' : ''} à facturer
                        </span>
                      )}
                      {c.pending_invoices > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800">
                          {c.pending_invoices} facture{c.pending_invoices > 1 ? 's' : ''} · {eur(c.pending_ttc)}
                        </span>
                      )}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {/* Détail client — visible en plein écran sur mobile dès qu'un
            client est sélectionné (la liste repasse derrière, cf. aside). */}
        <section className={`md:overflow-y-auto p-4 md:p-6 space-y-6 ${selectedId ? 'block' : 'hidden md:block'}`}>
          {!selectedId ? (
            <p className="text-sm text-ink-soft">Sélectionnez un client pour gérer sa facturation.</p>
          ) : detailLoading || !detail ? (
            <>
              <button
                onClick={() => { setSelectedId(null); setDetail(null); }}
                className="md:hidden mb-1 inline-flex items-center gap-1.5 text-sm font-medium text-ink-soft hover:text-ink"
              >
                ← Retour à la liste
              </button>
              <p className="text-sm text-ink-soft">Chargement…</p>
            </>
          ) : (
            <>
              <button
                onClick={() => { setSelectedId(null); setDetail(null); }}
                className="md:hidden inline-flex items-center gap-1.5 text-sm font-medium text-ink-soft hover:text-ink"
              >
                ← Retour à la liste
              </button>
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h2 className="text-lg font-semibold">{detail.customer.name}</h2>
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="text-sm">
                    Solde en compte :{' '}
                    <span className={detail.customer.account_balance < 0 ? 'text-danger font-semibold' : 'text-success font-semibold'}>
                      {eur(detail.customer.account_balance)}
                    </span>
                  </div>
                  <Link href={`/customers?id=${detail.customer.id}`} className="btn-soft text-sm whitespace-nowrap">
                    Voir fiche client
                  </Link>
                </div>
              </div>

              {error && <p className="text-sm text-danger">{error}</p>}

              {/* Tickets en compte non facturés */}
              <div className="card p-4 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h3 className="font-semibold">Tickets en compte à facturer</h3>
                  <div className="flex items-center gap-2 text-sm flex-wrap">
                    <label className="flex items-center gap-1">
                      <span className="text-ink-soft">Du</span>
                      <input type="date" className="input h-9" value={from} onChange={(e) => setFrom(e.target.value)} />
                    </label>
                    <label className="flex items-center gap-1">
                      <span className="text-ink-soft">Au</span>
                      <input type="date" className="input h-9" value={to} onChange={(e) => setTo(e.target.value)} />
                    </label>
                  </div>
                </div>
                {/* Périodes rapides */}
                <div className="flex flex-wrap gap-1.5">
                  {PERIOD_PRESETS().map((p) => {
                    const active = from === p.from && to === p.to;
                    return (
                      <button
                        key={p.label}
                        onClick={() => { setFrom(p.from); setTo(p.to); }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                          active ? 'border-accent-deep bg-accent-soft/40 text-accent-deep' : 'border-border text-ink-soft hover:bg-gray-50'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                  {(from || to) && (
                    <button onClick={() => { setFrom(''); setTo(''); }}
                            className="px-2.5 py-1 rounded-lg text-xs font-medium border border-border text-ink-soft hover:bg-gray-50">
                      Tout
                    </button>
                  )}
                </div>

                {detail.sales.length === 0 ? (
                  <p className="text-sm text-ink-soft">Aucun ticket en compte à facturer.</p>
                ) : visibleSales.length === 0 ? (
                  <p className="text-sm text-ink-soft">Aucun ticket sur cette période.</p>
                ) : (
                  <>
                    <div className="flex gap-3 text-xs">
                      <button className="text-accent-deep hover:underline" onClick={() => setAllVisible(true)}>Tout cocher</button>
                      <button className="text-accent-deep hover:underline" onClick={() => setAllVisible(false)}>Tout décocher</button>
                    </div>

                    {/* Mobile : cases à cocher, pas de tableau à faire défiler
                        horizontalement pour les atteindre. */}
                    <div className="md:hidden space-y-2">
                      {visibleSales.map((s) => (
                        <label key={s.id} className="flex items-center gap-3 rounded-xl border border-border p-3">
                          <input type="checkbox" className="h-5 w-5 shrink-0" checked={!!checked[s.id]} onChange={() => toggle(s.id)} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-xs text-ink-soft truncate">{s.receipt_number ?? '—'}</span>
                              <span className="font-medium tabular-nums shrink-0">{eur(s.total_ttc)}</span>
                            </div>
                            <div className="text-xs text-ink-soft mt-0.5">{dateFr(s.validated_at)}</div>
                          </div>
                        </label>
                      ))}
                    </div>

                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs uppercase tracking-wider text-ink-soft border-b border-border">
                            <th className="py-2 pr-2 w-8"></th>
                            <th className="py-2 pr-2">Ticket</th>
                            <th className="py-2 pr-2">Date</th>
                            <th className="py-2 pr-2 text-right">Montant TTC</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleSales.map((s) => (
                            <tr key={s.id} className="border-b border-border/60">
                              <td className="py-2 pr-2">
                                <input type="checkbox" className="h-4 w-4" checked={!!checked[s.id]} onChange={() => toggle(s.id)} />
                              </td>
                              <td className="py-2 pr-2 font-mono text-xs">{s.receipt_number ?? '—'}</td>
                              <td className="py-2 pr-2 text-ink-soft">{dateFr(s.validated_at)}</td>
                              <td className="py-2 pr-2 text-right tabular-nums">{eur(s.total_ttc)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="flex items-center justify-between pt-2">
                      <span className="text-sm text-ink-soft">
                        {selectedSales.length} ticket{selectedSales.length > 1 ? 's' : ''} · {eur(selectedTotal)}
                      </span>
                      {canInvoice && (
                        <button
                          className="btn-primary h-10 px-4"
                          disabled={busy || selectedSales.length === 0}
                          onClick={() => void invoicePeriod()}
                        >
                          {busy ? '…' : 'Facturer la période'}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Factures en attente */}
              <div className="card p-4 space-y-3">
                <h3 className="font-semibold">Factures en attente de règlement</h3>
                {sendError && <p className="text-sm text-danger">{sendError}</p>}
                {detail.invoices.length === 0 ? (
                  <p className="text-sm text-ink-soft">Aucune facture en attente.</p>
                ) : (
                  <>
                    {/* Mobile : chaque facture en carte, le bouton Solder
                        directement accessible (pas noyé en bout de tableau
                        à faire défiler horizontalement). */}
                    <div className="md:hidden space-y-3">
                      {detail.invoices.map((i) => (
                        <div key={i.id} className="rounded-xl border border-border p-3 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs text-ink-soft">{i.number ?? '—'}</span>
                            <span className="font-semibold tabular-nums">{eur(i.total_ttc)}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs text-ink-soft">
                            <span>Émise {dateFr(i.issue_date)} · Échéance {dateFr(i.due_date)}</span>
                            <span className="shrink-0 font-medium text-ink">{INVOICE_STATUS[i.status] ?? i.status}</span>
                          </div>
                          <SentInfo inv={i} />
                          <div className="flex items-center gap-2 pt-1">
                            <a href={`/api/invoices/${i.id}/pdf`} target="_blank" rel="noreferrer"
                               className="btn-soft h-10 px-3 text-sm flex-1 justify-center">
                              PDF
                            </a>
                            {sentId === i.id ? (
                              <span className="flex-1 text-center text-sm text-success">✓ Envoyée</span>
                            ) : (
                              <button
                                className="btn-soft h-10 px-3 text-sm flex-1 disabled:opacity-50"
                                disabled={sendingId === i.id}
                                onClick={() => onSendClick(i)}
                              >
                                {sendingId === i.id ? 'Envoi…' : 'Envoyer'}
                              </button>
                            )}
                            {remindedId === i.id ? (
                              <span className="flex-1 text-center text-sm text-success">✓ Relancée</span>
                            ) : (
                              <button className="btn-soft h-10 px-3 text-sm flex-1" onClick={() => openReminder(i)}>
                                Relancer
                              </button>
                            )}
                            {canInvoice && (
                              <button className="btn-primary h-10 px-3 text-sm flex-1" onClick={() => openSettle(i)}>
                                Solder
                              </button>
                            )}
                          </div>
                          {i.cancellable && (
                            <button
                              className="w-full text-center text-xs text-danger disabled:opacity-50"
                              disabled={cancellingId === i.id}
                              onClick={() => void cancelInvoice(i)}
                            >
                              {cancellingId === i.id ? 'Annulation…' : '✕ Annuler cette facture'}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs uppercase tracking-wider text-ink-soft border-b border-border">
                            <th className="py-2 pr-2">N°</th>
                            <th className="py-2 pr-2">Émise</th>
                            <th className="py-2 pr-2">Envoyée</th>
                            <th className="py-2 pr-2">Échéance</th>
                            <th className="py-2 pr-2">Statut</th>
                            <th className="py-2 pr-2 text-right">TTC</th>
                            <th className="py-2 pl-2"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.invoices.map((i) => (
                            <tr key={i.id} className="border-b border-border/60">
                              <td className="py-2 pr-2 font-mono text-xs">{i.number ?? '—'}</td>
                              <td className="py-2 pr-2 text-ink-soft">{dateFr(i.issue_date)}</td>
                              <td className="py-2 pr-2">
                                {i.sent_at
                                  ? <span className="text-ink-soft">{dateFr(i.sent_at)}</span>
                                  : <span className="text-warning text-xs">Non envoyée</span>}
                                {i.reminder_count > 0 && i.last_reminder_at && (
                                  <span className="block text-xs text-ink-soft">
                                    Relancée le {dateFr(i.last_reminder_at)}
                                    {i.reminder_count > 1 ? ` (${i.reminder_count} fois)` : ''}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 pr-2 text-ink-soft">{dateFr(i.due_date)}</td>
                              <td className="py-2 pr-2">{INVOICE_STATUS[i.status] ?? i.status}</td>
                              <td className="py-2 pr-2 text-right tabular-nums font-medium">{eur(i.total_ttc)}</td>
                              <td className="py-2 pl-2 text-right whitespace-nowrap">
                                <a href={`/api/invoices/${i.id}/pdf`} target="_blank" rel="noreferrer"
                                   className="text-accent-deep text-xs hover:underline mr-3">PDF</a>
                                {sentId === i.id ? (
                                  <span className="text-xs text-success mr-3">✓ Envoyée</span>
                                ) : (
                                  <button
                                    className="text-accent-deep text-xs hover:underline mr-3 disabled:opacity-50"
                                    disabled={sendingId === i.id}
                                    onClick={() => onSendClick(i)}
                                  >
                                    {sendingId === i.id ? 'Envoi…' : 'Envoyer'}
                                  </button>
                                )}
                                {remindedId === i.id ? (
                                  <span className="text-xs text-success mr-3">✓ Relancée</span>
                                ) : (
                                  <button
                                    className="text-accent-deep text-xs hover:underline mr-3"
                                    onClick={() => openReminder(i)}
                                  >
                                    Relancer
                                  </button>
                                )}
                                {canInvoice && (
                                  <button className="btn-secondary h-8 px-3 text-sm" onClick={() => openSettle(i)}>
                                    Solder
                                  </button>
                                )}
                                {i.cancellable && (
                                  <button
                                    className="text-danger text-xs hover:underline ml-3 disabled:opacity-50"
                                    disabled={cancellingId === i.id}
                                    onClick={() => void cancelInvoice(i)}
                                  >
                                    {cancellingId === i.id ? 'Annulation…' : 'Annuler'}
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>

              {/* Factures soldées : disparaissaient entièrement de la page une
                  fois payées, sans moyen de les retrouver pour les réimprimer
                  ou contrôler un règlement. */}
              <div className="card p-4 space-y-3">
                <h3 className="font-semibold">Factures soldées</h3>
                {detail.settled_invoices.length === 0 ? (
                  <p className="text-sm text-ink-soft">Aucune facture soldée.</p>
                ) : (
                  <>
                    <div className="md:hidden space-y-2">
                      {detail.settled_invoices.map((i) => (
                        <div key={i.id} className="rounded-xl border border-border p-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs text-ink-soft">{i.number ?? '—'}</span>
                            <span className="font-semibold tabular-nums">{eur(i.total_ttc)}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-xs text-ink-soft">
                            <span>
                              Émise {dateFr(i.issue_date)}{i.sent_at ? ` · Envoyée ${dateFr(i.sent_at)}` : ''} · Réglée {dateFr(i.paid_at)}
                              {i.payment_method ? ` · ${PAYMENT_METHOD_LABELS[i.payment_method] ?? i.payment_method}` : ''}
                            </span>
                            <a href={`/api/invoices/${i.id}/pdf`} target="_blank" rel="noreferrer"
                               className="shrink-0 text-accent-deep font-medium hover:underline">PDF</a>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-xs uppercase tracking-wider text-ink-soft border-b border-border">
                            <th className="py-2 pr-2">N°</th>
                            <th className="py-2 pr-2">Émise</th>
                            <th className="py-2 pr-2">Envoyée</th>
                            <th className="py-2 pr-2">Réglée le</th>
                            <th className="py-2 pr-2">Moyen</th>
                            <th className="py-2 pr-2 text-right">TTC</th>
                            <th className="py-2 pl-2"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.settled_invoices.map((i) => (
                            <tr key={i.id} className="border-b border-border/60">
                              <td className="py-2 pr-2 font-mono text-xs">{i.number ?? '—'}</td>
                              <td className="py-2 pr-2 text-ink-soft">{dateFr(i.issue_date)}</td>
                              <td className="py-2 pr-2 text-ink-soft">{dateFr(i.sent_at)}</td>
                              <td className="py-2 pr-2 text-ink-soft">{dateFr(i.paid_at)}</td>
                              <td className="py-2 pr-2 text-ink-soft">
                                {i.payment_method ? (PAYMENT_METHOD_LABELS[i.payment_method] ?? i.payment_method) : '—'}
                              </td>
                              <td className="py-2 pr-2 text-right tabular-nums font-medium">{eur(i.total_ttc)}</td>
                              <td className="py-2 pl-2 text-right whitespace-nowrap">
                                <a href={`/api/invoices/${i.id}/pdf`} target="_blank" rel="noreferrer"
                                   className="text-accent-deep text-xs hover:underline">PDF</a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Modale de règlement */}
      {settling && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !busy && setSettling(null)}>
          <div className="card w-full max-w-md p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-semibold">Solder la facture {settling.number ?? ''}</h3>
            <p className="text-sm text-ink-soft">
              Montant total : <strong>{eur(settling.total_ttc)}</strong>. Ajustez si le règlement diffère.
            </p>
            <label className="block text-sm">
              <span className="text-ink-soft">Montant réglé (€)</span>
              <input
                autoFocus
                className="input h-11 w-full mt-1 text-right tabular-nums"
                inputMode="decimal"
                value={settleAmount}
                onChange={(e) => setSettleAmount(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              <span className="text-ink-soft">Mode de règlement</span>
              <select
                className="input h-11 w-full mt-1"
                value={settleMethod}
                onChange={(e) => setSettleMethod(e.target.value)}
              >
                <option value="">— Choisir —</option>
                <option value="cash">Espèces</option>
                <option value="card">Carte bancaire</option>
                <option value="check">Chèque</option>
                <option value="transfer">Virement</option>
                <option value="other">Autre</option>
              </select>
              <p className="mt-1 text-xs text-ink-soft">
                Nécessaire pour que ce règlement soit bien compté à la clôture de caisse du jour.
              </p>
            </label>
            {error && <p className="text-sm text-danger">{error}</p>}
            <div className="flex justify-end gap-2">
              <button className="btn-secondary h-10 px-4" disabled={busy} onClick={() => setSettling(null)}>Annuler</button>
              <button className="btn-primary h-10 px-4" disabled={busy || !settleMethod} onClick={() => void confirmSettle()}>
                {busy ? '…' : 'Marquer comme payé'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modale de relance d'une facture impayée */}
      {reminderFor && (
        <InvoiceReminderModal
          invoiceNumber={reminderFor.number}
          sentAt={reminderFor.sent_at}
          issueDate={reminderFor.issue_date}
          customerName={detail?.customer.name ?? null}
          customerEmail={detail?.customer.email ?? null}
          reminderCount={reminderFor.reminder_count}
          lastReminderAt={reminderFor.last_reminder_at}
          busy={reminding}
          error={reminderError}
          onClose={() => setReminderFor(null)}
          onSend={sendReminder}
        />
      )}

      {/* Modale de saisie d'email avant envoi */}
      {emailModalFor && (
        <SendInvoiceEmailModal
          invoiceNumber={emailModalFor.number}
          customerName={detail?.customer.name ?? null}
          onClose={() => setEmailModalFor(null)}
          onSend={(email) => sendInvoice(emailModalFor.id, email)}
          busy={sendingId === emailModalFor.id}
        />
      )}
    </div>
  );
}

/** Date d'envoi et relances d'une facture en attente (vue mobile). */
function SentInfo({ inv }: { inv: InvoiceRow }) {
  return (
    <div className="text-xs">
      {inv.sent_at
        ? <span className="text-ink-soft">Envoyée le {dateFr(inv.sent_at)}</span>
        : <span className="text-warning">Non envoyée par email</span>}
      {inv.reminder_count > 0 && inv.last_reminder_at && (
        <span className="text-ink-soft">
          {' '}· Relancée le {dateFr(inv.last_reminder_at)}
          {inv.reminder_count > 1 ? ` (${inv.reminder_count} fois)` : ''}
        </span>
      )}
    </div>
  );
}
