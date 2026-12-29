'use client';

import { useEffect, useMemo, useState } from 'react';
import { formatEUR, round2 } from '@/lib/services/money';
import PageHeader from '@/components/PageHeader';
import Badge from '@/components/Badge';
import EmptyState from '@/components/EmptyState';
import TicketPrintButton from '@/components/TicketPrintButton';
import { useRouter } from 'next/navigation';
import { promptThemed } from '@/lib/ui/dialog';

interface GiftCard {
  id: string; code: string;
  initial_amount: string; balance: string;
  status: string;
  /** 'gift_card' (carte cadeau) ou 'voucher' (bon d'achat). Défaut carte cadeau. */
  kind?: string | null;
  issued_at: string; expires_at: string | null;
  buyer_name: string | null; buyer_phone: string | null;
  buyer_email: string | null;
  beneficiary_id?: string | null;
  beneficiary_name?: string | null;
  beneficiary_phone?: string | null;
  /** 'pos' (vendue en caisse), 'online' (achetée en ligne), 'manual' (ajoutée
   *  manuellement, ex. Fidélité -> Ajouter, sans vente ni achat en ligne). */
  origin?: 'pos' | 'online' | 'manual';
}

const ORIGIN: Record<string, { label: string; tone: 'success' | 'soft' | 'warning' | 'neutral' | 'danger' }> = {
  pos: { label: 'Boutique', tone: 'neutral' },
  online: { label: 'En ligne', tone: 'soft' },
  manual: { label: 'Ajout manuel', tone: 'warning' },
};

const STATUS: Record<string, { label: string; tone: 'success' | 'soft' | 'warning' | 'neutral' | 'danger' }> = {
  active: { label: 'Active', tone: 'success' },
  partially_used: { label: 'Partiellement utilisée', tone: 'soft' },
  used: { label: 'Utilisée', tone: 'neutral' },
  expired: { label: 'Expirée', tone: 'warning' },
  cancelled: { label: 'Annulée', tone: 'danger' },
};

export default function GiftCardsAdmin({ canCorrect = false }: { canCorrect?: boolean }) {
  const [items, setItems] = useState<GiftCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [correcting, setCorrecting] = useState<GiftCard | null>(null);
  const router = useRouter();

  // Vendre une carte cadeau / un bon d'achat : on prépare l'article puis on
  // ouvre la caisse avec dans le panier (encaissement classique). L'article en
  // attente est transmis via localStorage et consommé au montage de la caisse.
  async function sellGiftCard() {
    const raw = await promptThemed({
      title: 'Nouvelle carte cadeau', message: 'Montant de la carte cadeau (€)',
      placeholder: 'ex : 50', confirmLabel: 'Envoyer au panier',
    });
    if (raw == null) return;
    const amount = round2(Number(raw.replace(',', '.').trim()));
    if (!Number.isFinite(amount) || amount <= 0) return;
    try { localStorage.setItem('webpos_pending_cart_item', JSON.stringify({ kind: 'gift_card', amount })); } catch { /* quota */ }
    router.push('/caisse');
  }
  async function sellVoucher() {
    const rawFace = await promptThemed({
      title: 'Nouveau bon d’achat', message: 'Valeur du bon d’achat (€)',
      placeholder: 'ex : 20', confirmLabel: 'Continuer',
    });
    if (rawFace == null) return;
    const face = round2(Number(rawFace.replace(',', '.').trim()));
    if (!Number.isFinite(face) || face <= 0) return;
    const rawPaid = await promptThemed({
      title: 'Bon d’achat — montant payé',
      message: 'Montant payé par le client (€) — 0 = offert, laisser vide = plein tarif',
      defaultValue: String(face), confirmLabel: 'Envoyer au panier',
    });
    if (rawPaid == null) return;
    const paidParsed = rawPaid.trim() === '' ? face : round2(Number(rawPaid.replace(',', '.').trim()));
    const paid = Number.isFinite(paidParsed) ? Math.max(0, Math.min(face, paidParsed)) : face;
    try { localStorage.setItem('webpos_pending_cart_item', JSON.stringify({ kind: 'voucher', amount: face, paid })); } catch { /* quota */ }
    router.push('/caisse');
  }

  async function reload() {
    setLoading(true);
    const r = await fetch('/api/gift-cards');
    if (r.ok) setItems((await r.json()).gift_cards);
    setLoading(false);
  }
  useEffect(() => { void reload(); }, []);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((c) =>
      c.code.includes(needle) ||
      c.buyer_name?.toLowerCase().includes(needle) ||
      c.buyer_phone?.includes(needle) ||
      c.buyer_email?.toLowerCase().includes(needle) ||
      c.beneficiary_name?.toLowerCase().includes(needle) ||
      c.beneficiary_phone?.includes(needle),
    );
  }, [items, q]);

  const totals = useMemo(() => ({
    count: items.length,
    active: items.filter((c) => c.status === 'active' || c.status === 'partially_used').length,
    outstanding: items
      .filter((c) => c.status === 'active' || c.status === 'partially_used')
      .reduce((s, c) => s + Number(c.balance), 0),
    issued: items.reduce((s, c) => s + Number(c.initial_amount), 0),
  }), [items]);

  return (
    <div className="p-6 md:p-8 space-y-5">
      <PageHeader
        title="Cartes cadeaux"
        subtitle="Émettez et suivez vos cartes cadeaux. Chaque carte porte un code-barre EAN-13 scannable en caisse."
        actions={(
          <div className="flex items-center gap-2">
            <button className="btn-soft" onClick={() => void sellVoucher()}>
              + Nouveau bon d’achat
            </button>
            <button className="btn-primary" onClick={() => void sellGiftCard()}>
              + Nouvelle carte cadeau
            </button>
          </div>
        )}
      />

      <section className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Kpi label="Total émis" value={String(totals.count)} />
        <Kpi label="Actives" value={String(totals.active)} />
        <Kpi label="Solde en circulation" value={formatEUR(totals.outstanding)} />
        <Kpi label="Montant total émis" value={formatEUR(totals.issued)} />
      </section>

      <div className="card p-3">
        <input
          className="input max-w-md"
          placeholder="Rechercher par code, nom, téléphone, email…"
          value={q} onChange={(e) => setQ(e.target.value)}
        />
      </div>

      {loading ? (
        <div className="text-sm text-ink-soft">Chargement…</div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="✦"
          title="Aucune carte cadeau"
          description="Créez votre première carte cadeau avec le bouton en haut à droite."
        />
      ) : (
        <>
          {/* Mobile/tablette (< md) : une carte par ligne, toutes les infos
              visibles directement — jamais besoin de défiler horizontalement
              ni de chercher le solde/statut/impression d'une carte ailleurs
              dans la liste. */}
          <div className="md:hidden space-y-2">
            {filtered.map((c) => {
              const s = STATUS[c.status] ?? { label: c.status, tone: 'neutral' as const };
              const benefName = c.beneficiary_name ?? c.buyer_name ?? null;
              const benefPhone = c.beneficiary_phone ?? c.buyer_phone ?? null;
              return (
                <div key={c.id} className="card p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-ink-soft truncate">{c.code}</div>
                      <div className="text-sm font-medium truncate">{benefName ?? '—'}</div>
                      {benefPhone && <div className="text-xs text-ink-soft">{benefPhone}</div>}
                    </div>
                    {c.kind === 'voucher'
                      ? <Badge tone="warning">Bon d&apos;achat</Badge>
                      : <Badge tone="soft">Carte cadeau</Badge>}
                  </div>

                  <div className="flex items-center justify-between text-sm">
                    <span className="text-ink-soft">Solde</span>
                    <span>
                      <span className="font-semibold">{formatEUR(Number(c.balance))}</span>
                      <span className="text-xs text-ink-soft"> / {formatEUR(Number(c.initial_amount))}</span>
                    </span>
                  </div>

                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <Badge tone={s.tone}>{s.label}</Badge>
                      {c.origin && <Badge tone={ORIGIN[c.origin]!.tone}>{ORIGIN[c.origin]!.label}</Badge>}
                    </div>
                    <span className="text-xs text-ink-soft">
                      Émise le {new Date(c.issued_at).toLocaleDateString('fr-FR')}
                    </span>
                  </div>

                  <div className="pt-1 border-t border-border flex justify-end gap-2">
                    {canCorrect && (
                      <button className="btn-soft text-xs" onClick={() => setCorrecting(c)}>
                        Corriger le solde
                      </button>
                    )}
                    <TicketPrintButton
                      url={`/api/gift-cards/${c.id}/print`}
                      pdfUrl={`/api/gift-cards/${c.id}/pdf`}
                      size="sm"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop/tablette large (>= md) : tableau complet. */}
          <div className="hidden md:block card overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-white text-ink-soft text-xs uppercase border-b border-border">
                <tr>
                  <th className="text-left px-4 py-3">Code</th>
                  <th className="text-left px-4 py-3">Type</th>
                  <th className="text-left px-4 py-3">Bénéficiaire</th>
                  <th className="text-right px-4 py-3">Initial</th>
                  <th className="text-right px-4 py-3">Solde</th>
                  <th className="text-center px-4 py-3">Statut</th>
                  <th className="text-center px-4 py-3">Origine</th>
                  <th className="text-left px-4 py-3">Émise le</th>
                  <th className="text-right px-4 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const s = STATUS[c.status] ?? { label: c.status, tone: 'neutral' as const };
                  const benefName = c.beneficiary_name ?? c.buyer_name ?? null;
                  const benefPhone = c.beneficiary_phone ?? c.buyer_phone ?? null;
                  return (
                    <tr key={c.id} className="border-t border-border">
                      <td className="px-4 py-3 font-mono text-xs">{c.code}</td>
                      <td className="px-4 py-3">
                        {c.kind === 'voucher'
                          ? <Badge tone="warning">Bon d&apos;achat</Badge>
                          : <Badge tone="soft">Carte cadeau</Badge>}
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-sm">{benefName ?? '—'}</div>
                        {benefPhone && (
                          <div className="text-xs text-ink-soft">{benefPhone}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">{formatEUR(Number(c.initial_amount))}</td>
                      <td className="px-4 py-3 text-right font-medium">{formatEUR(Number(c.balance))}</td>
                      <td className="px-4 py-3 text-center"><Badge tone={s.tone}>{s.label}</Badge></td>
                      <td className="px-4 py-3 text-center">
                        {c.origin && <Badge tone={ORIGIN[c.origin]!.tone}>{ORIGIN[c.origin]!.label}</Badge>}
                      </td>
                      <td className="px-4 py-3 text-ink-soft text-xs">
                        {new Date(c.issued_at).toLocaleDateString('fr-FR')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {canCorrect && (
                            <button className="btn-soft text-xs" onClick={() => setCorrecting(c)}>
                              Corriger le solde
                            </button>
                          )}
                          <TicketPrintButton
                            url={`/api/gift-cards/${c.id}/print`}
                            pdfUrl={`/api/gift-cards/${c.id}/pdf`}
                            size="xs"
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {correcting && (
        <CorrectBalanceModal
          giftCard={correcting}
          onClose={() => setCorrecting(null)}
          onSaved={() => { setCorrecting(null); void reload(); }}
        />
      )}
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="card p-4">
      <div className="text-xs uppercase tracking-wider text-ink-soft">{label}</div>
      <div className="mt-1 text-xl font-semibold tracking-tight">{value}</div>
    </div>
  );
}

/** Correction manuelle du solde d'une carte cadeau (motif obligatoire). */
function CorrectBalanceModal({ giftCard, onClose, onSaved }: {
  giftCard: GiftCard; onClose: () => void; onSaved: () => void;
}) {
  const [balance, setBalance] = useState(giftCard.balance);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    const newBalance = Number(String(balance).replace(',', '.'));
    if (!Number.isFinite(newBalance) || newBalance < 0) { setErr('Montant invalide.'); return; }
    if (!reason.trim()) { setErr('Le motif est obligatoire.'); return; }
    setSaving(true);
    try {
      const r = await fetch(`/api/gift-cards/${giftCard.id}/correct-balance`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ new_balance: newBalance, reason: reason.trim() }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        setErr(j.message ?? 'Échec de la correction.');
        return;
      }
      onSaved();
    } finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/30 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold mb-1">Corriger le solde</h2>
        <p className="text-sm text-ink-soft mb-4 font-mono">{giftCard.code}</p>

        {err && <div className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger mb-3">{err}</div>}

        <label className="block text-sm mb-3">
          <span className="text-ink-soft">Nouveau solde (€)</span>
          <input className="input h-10 w-full mt-1" type="text" inputMode="decimal"
                 value={balance} onChange={(e) => setBalance(e.target.value)} disabled={saving} />
          <span className="block mt-1 text-xs text-ink-soft">
            Solde actuel : {formatEUR(Number(giftCard.balance))} · initial : {formatEUR(Number(giftCard.initial_amount))}.
          </span>
        </label>

        <label className="block text-sm mb-4">
          <span className="text-ink-soft">Motif (obligatoire, conservé dans l’historique)</span>
          <input className="input h-10 w-full mt-1" placeholder="ex. réglage non débité lors d'un solde de compte"
                 value={reason} onChange={(e) => setReason(e.target.value)} disabled={saving} />
        </label>

        <div className="flex justify-end gap-2">
          <button className="btn-secondary h-10 px-4" disabled={saving} onClick={onClose}>Annuler</button>
          <button className="btn-primary h-10 px-4" disabled={saving} onClick={() => void save()}>
            {saving ? '…' : 'Enregistrer'}
          </button>
        </div>
      </div>
    </div>
  );
}
