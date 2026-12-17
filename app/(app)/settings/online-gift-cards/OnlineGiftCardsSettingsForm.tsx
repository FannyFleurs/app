'use client';
import { confirmThemed } from '@/lib/ui/dialog';

import { useEffect, useState } from 'react';
import PageHeader from '@/components/PageHeader';
import { SITE_URL } from '@/lib/site/meta';

interface Data {
  enabled: boolean;
  public_key: string;
  allowed_origins: string[];
  preset_amounts: number[];
  allow_custom_amount: boolean;
  min_amount: number;
  max_amount: number;
  notification_email: string | null;
}

/** Parse un montant saisi à la française (virgule ou point décimal). */
function parseAmount(s: string): number {
  const n = Number(String(s).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

export default function OnlineGiftCardsSettingsForm(
  { canEdit, stores }: { canEdit: boolean; stores: { id: string; name: string }[] },
) {
  const [storeId, setStoreId] = useState<string>(stores[0]?.id ?? '');
  const [data, setData] = useState<Data | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [origins, setOrigins] = useState<string[]>([]);
  const [newOrigin, setNewOrigin] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Section « Montants proposés » : brouillon local, enregistré explicitement
  // (pas à chaque frappe) — les 4 champs sont interdépendants (un montant
  // doit rester entre min et max), pas question de sauvegarder une valeur
  // transitoire incohérente pendant la saisie.
  const [presetAmounts, setPresetAmounts] = useState<string[]>([]);
  const [allowCustom, setAllowCustom] = useState(true);
  const [minAmount, setMinAmount] = useState('10');
  const [maxAmount, setMaxAmount] = useState('500');
  const [commerceSaving, setCommerceSaving] = useState(false);
  const [commerceSaved, setCommerceSaved] = useState(false);
  const [commerceError, setCommerceError] = useState<string | null>(null);

  // Notification de vente : adresse avertie par email à chaque carte vendue
  // en ligne (voir lib/services/online-gift-card-delivery.ts) — brouillon
  // local, enregistré explicitement comme les montants ci-dessus.
  const [notificationEmail, setNotificationEmail] = useState('');
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationSaved, setNotificationSaved] = useState(false);
  const [notificationError, setNotificationError] = useState<string | null>(null);

  function applyCommerceFromServer(j: Data) {
    setPresetAmounts(j.preset_amounts.map(String));
    setAllowCustom(j.allow_custom_amount);
    setMinAmount(String(j.min_amount));
    setMaxAmount(String(j.max_amount));
  }

  async function load() {
    setData(null); setError(null); setSaved(false);
    const qs = storeId ? `?store_id=${encodeURIComponent(storeId)}` : '';
    const r = await fetch(`/api/settings/online-gift-cards${qs}`);
    if (r.ok) {
      const j = (await r.json()).settings as Data;
      setData(j);
      setEnabled(j.enabled);
      setOrigins(j.allowed_origins);
      applyCommerceFromServer(j);
      setNotificationEmail(j.notification_email ?? '');
    }
  }
  useEffect(() => { void load(); }, [storeId]);

  async function save(patch: Partial<{
    enabled: boolean; allowed_origins: string[];
    preset_amounts: number[]; allow_custom_amount: boolean; min_amount: number; max_amount: number;
    notification_email: string | null;
  }>) {
    setSaving(true); setError(null); setSaved(false);
    const r = await fetch('/api/settings/online-gift-cards', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, store_id: storeId || undefined }),
    });
    setSaving(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      const message = j.origin ? `Domaine invalide : « ${j.origin} »` : (j.message ?? j.error ?? 'Erreur');
      return { ok: false as const, message };
    }
    const j = (await r.json()).settings as Data;
    setData(j); setEnabled(j.enabled); setOrigins(j.allowed_origins);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
    return { ok: true as const, settings: j };
  }

  async function saveNotificationEmail() {
    setNotificationError(null);
    const trimmed = notificationEmail.trim();
    setNotificationSaving(true);
    const res = await save({ notification_email: trimmed || null });
    setNotificationSaving(false);
    if (!res.ok) { setNotificationError(res.message); return; }
    setNotificationEmail(res.settings.notification_email ?? '');
    setNotificationSaved(true);
    setTimeout(() => setNotificationSaved(false), 2500);
  }

  async function toggleEnabled(next: boolean) {
    setEnabled(next);
    const res = await save({ enabled: next });
    if (!res.ok) { setEnabled(!next); setError(res.message); }
  }

  async function addOrigin() {
    const value = newOrigin.trim();
    if (!value) return;
    const res = await save({ allowed_origins: [...origins, value] });
    if (res.ok) setNewOrigin(''); else setError(res.message);
  }

  async function removeOrigin(o: string) {
    const res = await save({ allowed_origins: origins.filter((x) => x !== o) });
    if (!res.ok) setError(res.message);
  }

  async function copyKey() {
    if (!data?.public_key) return;
    try {
      await navigator.clipboard.writeText(data.public_key);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* presse-papier indisponible */ }
  }

  function widgetSnippet(publicKey: string): string {
    return `<hellopos-gift-card data-key="${publicKey}"></hellopos-gift-card>\n`
      + `<script src="${SITE_URL}/gift-cards/widget/v1/embed.js" async></script>`;
  }

  async function copySnippet() {
    if (!data?.public_key) return;
    try {
      await navigator.clipboard.writeText(widgetSnippet(data.public_key));
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 2000);
    } catch { /* presse-papier indisponible */ }
  }

  async function regenerate() {
    if (!(await confirmThemed({
      title: 'Régénérer la clé publique ?',
      message: "L'ancienne clé cessera immédiatement de fonctionner. Toute intégration déjà en place sur votre site (une fois construite) devra être mise à jour avec la nouvelle clé.",
      confirmLabel: 'Régénérer',
      danger: true,
    }))) return;
    setRegenerating(true); setError(null);
    const qs = storeId ? `?store_id=${encodeURIComponent(storeId)}` : '';
    const r = await fetch(`/api/settings/online-gift-cards/regenerate${qs}`, { method: 'POST' });
    setRegenerating(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setError(j.message ?? j.error ?? 'Erreur');
      return;
    }
    const j = (await r.json()).settings as Data;
    setData(j);
  }

  function addPresetAmount() {
    setPresetAmounts((cur) => [...cur, '']);
  }
  function updatePresetAmount(index: number, value: string) {
    setPresetAmounts((cur) => cur.map((v, i) => (i === index ? value : v)));
  }
  function removePresetAmount(index: number) {
    setPresetAmounts((cur) => cur.filter((_, i) => i !== index));
  }

  async function saveCommerce() {
    setCommerceError(null);
    const parsedAmounts = presetAmounts.map(parseAmount);
    if (parsedAmounts.some((a) => Number.isNaN(a))) {
      setCommerceError('Un des montants proposés n\'est pas un nombre valide.');
      return;
    }
    const min = parseAmount(minAmount);
    const max = parseAmount(maxAmount);
    if (Number.isNaN(min) || Number.isNaN(max)) {
      setCommerceError('Montant minimum ou maximum invalide.');
      return;
    }
    setCommerceSaving(true);
    const res = await save({
      preset_amounts: parsedAmounts,
      allow_custom_amount: allowCustom,
      min_amount: min,
      max_amount: max,
    });
    setCommerceSaving(false);
    if (!res.ok) { setCommerceError(res.message); return; }
    applyCommerceFromServer(res.settings);
    setCommerceSaved(true);
    setTimeout(() => setCommerceSaved(false), 2500);
  }

  const currentStoreName = stores.find((s) => s.id === storeId)?.name ?? null;

  return (
    <div className="p-6 md:p-8 max-w-2xl space-y-5">
      <PageHeader
        title="Cartes cadeaux en ligne"
        subtitle="Permet de proposer l'achat de cartes cadeaux HelloPos depuis votre site internet — configuration propre à chaque boutique (clé publique, domaines, montants). Les cartes émises restent valables dans toutes les boutiques de votre organisation."
        actions={null}
      />

      {stores.length === 0 && (
        <div className="card p-4 text-sm text-ink-soft">
          Aucune boutique accessible : la configuration s’applique au niveau de l’organisation.
        </div>
      )}

      {stores.length > 0 && (
        <label className="block">
          <span className="block text-xs font-medium text-ink-soft mb-1">Boutique</span>
          <select
            className="input h-10 w-full sm:w-72"
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
          >
            {stores.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
          </select>
        </label>
      )}

      {!data ? (
        <div className="card p-8 text-sm text-ink-soft">Chargement…</div>
      ) : (
      <>
      <div className="card p-4 text-sm">
        Boutique : <strong>{currentStoreName ?? 'Organisation'}</strong>
      </div>

      <div className="card p-5 space-y-4">
        <label className="flex items-center justify-between gap-3 py-2 border-b border-border/60">
          <span>
            <span className="text-sm font-medium">Vendre mes cartes cadeaux en ligne</span>
            <span className="block text-xs text-ink-soft mt-0.5">
              Cette étape prépare l&apos;intégration (clé + domaines + montants) ; la page de
              vente et le paiement en ligne seront ajoutés dans une étape suivante.
            </span>
          </span>
          <input
            type="checkbox" className="h-5 w-5 shrink-0"
            checked={enabled} disabled={!canEdit || saving}
            onChange={(e) => void toggleEnabled(e.target.checked)}
          />
        </label>

        <div>
          <label className="text-sm font-medium text-ink-soft">Clé publique d&apos;intégration</label>
          <div className="mt-1 flex items-center gap-2">
            <code className="flex-1 rounded-xl border border-border bg-gray-50 px-3 py-2 text-sm font-mono break-all">
              {data?.public_key ?? '…'}
            </code>
            <button
              type="button" onClick={() => void copyKey()}
              className="btn-soft whitespace-nowrap shrink-0"
              disabled={!data?.public_key}
            >
              {copied ? '✓ Copié' : 'Copier'}
            </button>
          </div>
          <p className="mt-1 text-xs text-ink-soft">
            Identifiant public — il n&apos;authentifie rien, il indique seulement à quelle
            organisation une demande se rapporte. Jamais un secret.
          </p>
          {canEdit && (
            <button
              type="button" onClick={() => void regenerate()}
              disabled={regenerating}
              className="btn-soft text-danger mt-2"
            >
              {regenerating ? 'Régénération…' : 'Régénérer la clé'}
            </button>
          )}
        </div>

        <div>
          <label className="text-sm font-medium text-ink-soft">Domaines autorisés</label>
          <p className="mt-0.5 text-xs text-ink-soft">
            Les sites depuis lesquels l&apos;intégration pourra être utilisée (ex.
            https://fanny-fleurs.com).
          </p>
          {origins.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {origins.map((o) => (
                <li key={o} className="flex items-center justify-between gap-2 rounded-xl border border-border px-3 py-2 text-sm">
                  <span className="font-mono truncate">{o}</span>
                  {canEdit && (
                    <button
                      type="button" onClick={() => void removeOrigin(o)}
                      aria-label={`Retirer ${o}`}
                      className="h-8 w-8 shrink-0 grid place-items-center rounded-lg text-ink-soft hover:bg-danger/10 hover:text-danger"
                    >✕</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <div className="mt-2 flex gap-2">
              <input
                className="input flex-1 font-mono text-sm"
                value={newOrigin}
                onChange={(e) => setNewOrigin(e.target.value)}
                placeholder="https://votre-site.fr"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addOrigin(); } }}
              />
              <button type="button" onClick={() => void addOrigin()} className="btn-soft whitespace-nowrap">
                + Ajouter
              </button>
            </div>
          )}
        </div>
      </div>

      {error && <div className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</div>}
      {saved && <div className="rounded-xl bg-success/10 px-3 py-2 text-sm text-success">✓ Enregistré</div>}

      {data?.public_key && (
        <div className="card p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold">Code à intégrer sur votre site</h2>
            <p className="mt-0.5 text-xs text-ink-soft">
              Un widget prêt à l&apos;emploi (aucune installation, aucune
              dépendance) pour vendre des cartes cadeaux depuis votre site —
              propre à <strong>{currentStoreName ?? 'cette configuration'}</strong>.
            </p>
          </div>

          <ol className="space-y-2 text-sm list-decimal list-inside text-ink-soft">
            <li>
              Activez l&apos;intégration ci-dessus, et ajoutez le domaine exact
              de votre site (ex. <code className="bg-gray-100 px-1 rounded">https://www.mon-site.fr</code>)
              dans <strong>Domaines autorisés</strong> — sans cette étape, le
              widget affichera « indisponible » sur votre site.
            </li>
            <li>
              Copiez le code ci-dessous et collez-le à l&apos;endroit de votre
              page où le formulaire doit apparaître.
            </li>
            <li>
              C&apos;est tout : le widget affiche automatiquement les montants
              proposés, gère le paiement et l&apos;envoi de la carte — rien
              d&apos;autre à configurer sur votre site.
            </li>
          </ol>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-sm font-medium text-ink-soft">Code à copier-coller</span>
              <button
                type="button" onClick={() => void copySnippet()}
                className="btn-soft whitespace-nowrap shrink-0 text-xs h-7 px-2"
              >
                {copiedSnippet ? '✓ Copié' : 'Copier le code'}
              </button>
            </div>
            <pre className="rounded-xl border border-border bg-gray-50 px-3 py-2 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all">
              {widgetSnippet(data.public_key)}
            </pre>
          </div>

          <p className="text-xs text-ink-soft">
            Aucune donnée sensible dans ce code : la clé publique n&apos;authentifie
            rien, elle indique seulement quelle configuration (boutique et
            montants) le widget doit afficher. Testez d&apos;abord en local en
            ajoutant <code className="bg-gray-100 px-1 rounded">http://localhost:PORT</code> à
            vos domaines autorisés.
          </p>
        </div>
      )}

      <div className="card p-5 space-y-3">
        <div>
          <h2 className="text-base font-semibold">Notification de vente</h2>
          <p className="mt-0.5 text-xs text-ink-soft">
            Adresse email avertie à chaque carte cadeau vendue en ligne pour cette boutique. Laissez vide pour ne
            recevoir aucune notification.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="email"
            className="input h-10 flex-1"
            placeholder="boutique@exemple.fr"
            value={notificationEmail}
            disabled={!canEdit || notificationSaving}
            onChange={(e) => setNotificationEmail(e.target.value)}
          />
          {canEdit && (
            <button
              className="btn-soft text-sm h-10 px-4 whitespace-nowrap"
              disabled={notificationSaving}
              onClick={() => void saveNotificationEmail()}
            >
              {notificationSaving ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          )}
        </div>
        {notificationSaved && <p className="text-sm text-success">✓ Adresse enregistrée</p>}
        {notificationError && <p className="text-sm text-danger">{notificationError}</p>}
      </div>

      <div className="card p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold">Montants proposés</h2>
          <p className="mt-0.5 text-xs text-ink-soft">
            Les montants de carte cadeau proposés à l&apos;achat sur votre site, en euros.
          </p>
        </div>

        <div className="space-y-1.5">
          {presetAmounts.map((amount, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                type="text" inputMode="decimal"
                className="input w-32 text-sm"
                value={amount}
                disabled={!canEdit}
                onChange={(e) => updatePresetAmount(i, e.target.value.replace(/[^0-9.,]/g, ''))}
                placeholder="0,00"
              />
              <span className="text-sm text-ink-soft">€</span>
              {canEdit && (
                <button
                  type="button" onClick={() => removePresetAmount(i)}
                  aria-label="Retirer ce montant"
                  className="h-8 w-8 grid place-items-center rounded-lg text-ink-soft hover:bg-danger/10 hover:text-danger"
                >✕</button>
              )}
            </div>
          ))}
        </div>
        {canEdit && (
          <button type="button" onClick={addPresetAmount} className="btn-soft whitespace-nowrap">
            + Ajouter un montant
          </button>
        )}

        <label className="flex items-center gap-2 text-sm pt-2 border-t border-border/60">
          <input
            type="checkbox" checked={allowCustom} disabled={!canEdit}
            onChange={(e) => setAllowCustom(e.target.checked)}
          />
          Autoriser le montant libre
        </label>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-sm font-medium text-ink-soft">Montant minimum</label>
            <div className="mt-1 flex items-center gap-2">
              <input
                type="text" inputMode="decimal"
                className="input text-sm"
                value={minAmount} disabled={!canEdit}
                onChange={(e) => setMinAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
              />
              <span className="text-sm text-ink-soft">€</span>
            </div>
          </div>
          <div>
            <label className="text-sm font-medium text-ink-soft">Montant maximum</label>
            <div className="mt-1 flex items-center gap-2">
              <input
                type="text" inputMode="decimal"
                className="input text-sm"
                value={maxAmount} disabled={!canEdit}
                onChange={(e) => setMaxAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
              />
              <span className="text-sm text-ink-soft">€</span>
            </div>
          </div>
        </div>

        {commerceError && <div className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{commerceError}</div>}
        {commerceSaved && <div className="rounded-xl bg-success/10 px-3 py-2 text-sm text-success">✓ Montants enregistrés</div>}

        {canEdit && (
          <button
            type="button" onClick={() => void saveCommerce()}
            disabled={commerceSaving}
            className="btn-primary"
          >
            {commerceSaving ? 'Enregistrement…' : 'Enregistrer les montants'}
          </button>
        )}
      </div>
      </>
      )}
    </div>
  );
}
