'use client';

import { useEffect, useState } from 'react';

interface PaymentMethod {
  id: string;
  kind: string;
  label: string;
  is_active: boolean;
}

interface Settings {
  enabled: boolean;
  web_payment_method_id: string | null;
  ogf_payment_method_id: string | null;
  ogf_customer_id: string | null;
}

interface CustomerOption { id: string; display_name: string | null }

const DEFAULTS: Settings = {
  enabled: false, web_payment_method_id: null, ogf_payment_method_id: null, ogf_customer_id: null,
};

/**
 * Modes de règlement par défaut des commandes WEB/OGF reçues de l'app
 * commande (voir lib/services/order-intake.ts) : si activé, une commande de
 * cette source est encaissée automatiquement dès sa réception — même
 * boutique fermée — sur la caisse virtuelle dédiée (lib/services/
 * virtual-register.ts), avec le mode de règlement choisi ici. Sinon,
 * comportement inchangé : la commande reste "en attente", le caissier
 * l'encaisse normalement.
 */
export default function OrderAutoCheckoutSection({ canWrite, stores, methods }: {
  canWrite: boolean;
  stores: { id: string; name: string }[];
  methods: PaymentMethod[];
}) {
  const multiStore = stores.length > 1;
  const [storeId, setStoreId] = useState<string>(multiStore ? (stores[0]?.id ?? '') : '');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [ogfCustomerName, setOgfCustomerName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Recherche client (compte OGF).
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<CustomerOption[]>([]);

  // Modes utilisables sans tiroir ni client physiquement présent.
  const ALLOWED_KINDS = new Set(['card', 'check', 'transfer', 'deferred', 'other', 'payment_link']);
  const options = methods.filter((m) => m.is_active && ALLOWED_KINDS.has(m.kind));

  async function load() {
    setSettings(null); setOgfCustomerName(null); setError(null);
    const qs = storeId ? `?store_id=${encodeURIComponent(storeId)}` : '';
    const r = await fetch(`/api/settings/order-auto-checkout${qs}`);
    if (!r.ok) { setSettings(DEFAULTS); return; }
    const j = await r.json();
    setSettings(j.settings);
    setOgfCustomerName(j.ogf_customer_name ?? null);
  }
  useEffect(() => { void load(); }, [storeId]);

  useEffect(() => {
    const q = customerQuery.trim();
    if (!q) { setCustomerResults([]); return; }
    const t = setTimeout(async () => {
      const r = await fetch(`/api/customers?q=${encodeURIComponent(q)}`);
      if (r.ok) setCustomerResults((await r.json()).customers ?? []);
    }, 200);
    return () => clearTimeout(t);
  }, [customerQuery]);

  async function save(patch: Partial<Settings>) {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next); // optimiste
    setSaving(true); setError(null);
    const r = await fetch('/api/settings/order-auto-checkout', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ store_id: storeId || undefined, ...patch }),
    });
    setSaving(false);
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setError(j.message ?? j.error ?? 'Erreur');
      void load(); // ré-aligne sur l'état serveur réel
      return;
    }
    const j = await r.json();
    setSettings(j.settings);
  }

  function pickOgfCustomer(c: CustomerOption) {
    setOgfCustomerName(c.display_name ?? null);
    setCustomerQuery('');
    setCustomerResults([]);
    void save({ ogf_customer_id: c.id });
  }

  const currentStoreName = stores.find((s) => s.id === storeId)?.name ?? null;

  return (
    <div className="card p-5 space-y-4">
      <div>
        <h2 className="font-semibold">Commandes automatiques (WEB / OGF)</h2>
        <p className="mt-1 text-xs text-ink-soft">
          Une commande reçue de l&apos;app commande avec cette source est encaissée automatiquement à sa réception
          — même boutique fermée — avec le mode de règlement choisi ci-dessous, au lieu de rester « en attente ».
          Laissez un mode sur « — » pour garder le comportement actuel sur cette source (la commande reste en
          attente, le caissier l&apos;encaisse normalement).
        </p>
      </div>

      {multiStore && (
        <label className="block">
          <span className="block text-xs font-medium text-ink-soft mb-1">Boutique concernée</span>
          <select
            className="input h-10 w-full sm:w-72"
            value={storeId}
            onChange={(e) => setStoreId(e.target.value)}
          >
            {stores.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
          </select>
        </label>
      )}

      {!settings ? (
        <p className="text-sm text-ink-soft">Chargement…</p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox" checked={settings.enabled} disabled={!canWrite || saving}
              onChange={(e) => void save({ enabled: e.target.checked })}
            />
            Activer l&apos;encaissement automatique
            {multiStore && currentStoreName ? ` pour ${currentStoreName}` : ''}
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-sm">
              <span className="text-ink-soft">Mode par défaut — commandes WEB</span>
              <select
                className="input h-10 w-full mt-1"
                value={settings.web_payment_method_id ?? ''}
                disabled={!canWrite || saving}
                onChange={(e) => void save({ web_payment_method_id: e.target.value || null })}
              >
                <option value="">—</option>
                {options.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
            <label className="block text-sm">
              <span className="text-ink-soft">Mode par défaut — commandes OGF</span>
              <select
                className="input h-10 w-full mt-1"
                value={settings.ogf_payment_method_id ?? ''}
                disabled={!canWrite || saving}
                onChange={(e) => void save({ ogf_payment_method_id: e.target.value || null })}
              >
                <option value="">—</option>
                {options.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
          </div>

          {options.length === 0 && (
            <p className="text-xs text-warning">
              Aucun mode de règlement utilisable ici n&apos;est actif — activez-en un ci-dessus (carte, virement,
              différé client, lien de paiement…).
            </p>
          )}

          <div className="pt-3 border-t border-border space-y-2">
            <label className="block text-sm">
              <span className="text-ink-soft">Client « compte » rattaché aux commandes OGF</span>
              <p className="mt-0.5 text-xs text-ink-soft">
                Fiche client sur laquelle chaque commande OGF est rattachée (réglage « en compte », remise
                systématique éventuelle). Un renommage ultérieur de cette fiche ne casse plus rien — resélectionnez-la
                simplement ici si besoin.
              </p>
              {ogfCustomerName && (
                <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm">
                  <span className="flex-1 truncate font-medium">{ogfCustomerName}</span>
                  {canWrite && (
                    <button
                      type="button" className="btn-ghost text-xs text-danger" disabled={saving}
                      onClick={() => { setOgfCustomerName(null); void save({ ogf_customer_id: null }); }}
                    >
                      Retirer
                    </button>
                  )}
                </div>
              )}
              {canWrite && !ogfCustomerName && (
                <div className="relative mt-1.5">
                  <input
                    className="input h-10 w-full"
                    placeholder="Rechercher un client…"
                    value={customerQuery}
                    disabled={saving}
                    onChange={(e) => setCustomerQuery(e.target.value)}
                  />
                  {customerResults.length > 0 && (
                    <ul className="absolute z-10 mt-1 w-full max-h-56 overflow-y-auto rounded-xl border border-border bg-white shadow-lg">
                      {customerResults.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50"
                            onClick={() => pickOgfCustomer(c)}
                          >
                            {c.display_name || 'Client sans nom'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {!canWrite && !ogfCustomerName && (
                <p className="mt-1.5 text-xs text-ink-soft">Aucune fiche configurée.</p>
              )}
            </label>
          </div>
        </>
      )}

      {error && <div className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</div>}
    </div>
  );
}
