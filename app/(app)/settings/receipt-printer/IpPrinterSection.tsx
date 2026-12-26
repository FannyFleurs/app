'use client';

import { useCallback, useEffect, useState } from 'react';
import { WIDTH_DOTS_MIN, WIDTH_DOTS_MAX } from '@/lib/settings/ip-printer';

interface PrinterPlugin {
  testConnection(o: { host: string; port: number }): Promise<{ connected?: boolean; error?: string }>;
  printTest(o: { host: string; port: number }): Promise<unknown>;
}

/** IPv4 stricte (octets 0-255) ou nom d'hôte (ex : imprimante.local). */
function isValidHost(h: string): boolean {
  if (!h) return false;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) return m.slice(1).every((o) => Number(o) >= 0 && Number(o) <= 255);
  return /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/.test(h);
}

/**
 * Réglage de l'imprimante ticket réseau (IP). La saisie se fait ici, mais
 * l'impression n'est possible que depuis l'application native iOS/Android :
 * un navigateur web ne peut pas ouvrir de socket TCP vers l'imprimante.
 */
export default function IpPrinterSection({ stores, canWrite, lockStoreId = null }: {
  stores: { id: string; name: string }[]; canWrite: boolean;
  /** Poste de caisse : la config est verrouillée sur SA boutique (celle que
   *  l'impression résout aussi), pour éviter de saisir l'IP sur la mauvaise. */
  lockStoreId?: string | null;
}) {
  // Sur un poste de caisse, on force la boutique du poste ; sinon on cible la
  // première (chaque boutique a sa propre imprimante avec une IP différente).
  const [storeId, setStoreId] = useState(lockStoreId ?? stores[0]?.id ?? '');
  const lockedStoreName = lockStoreId ? stores.find((s) => s.id === lockStoreId)?.name ?? null : null;
  const [enabled, setEnabled] = useState(false);
  const [host, setHost] = useState('');
  const [port, setPort] = useState(9100);
  const [width, setWidth] = useState(576);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [isNative, setIsNative] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [diag, setDiag] = useState<string | null>(null);

  // Diagnostic : ce que l'app RÉSOUT réellement au moment d'imprimer
  // (/api/pos/ip-printer). Révèle si on pointe sur la bonne boutique / la bonne
  // imprimante, ou si l'impression IP est considérée comme inactive.
  async function runDiag() {
    setDiag('Vérification…');
    try {
      const r = await fetch('/api/pos/ip-printer');
      if (!r.ok) { setDiag('Échec de la vérification.'); return; }
      const j = await r.json();
      setDiag(
        `Boutique résolue : ${j.store_name ?? '—'} · `
        + `Impression IP : ${j.configured ? 'ACTIVE' : 'INACTIVE'} · `
        + `Imprimante : ${j.host || '—'}:${j.port}`,
      );
    } catch { setDiag('Vérification impossible (réseau).'); }
  }

  useEffect(() => {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    setIsNative(!!cap?.isNativePlatform?.());
  }, []);

  function printerPlugin(): PrinterPlugin | null {
    const cap = (window as unknown as { Capacitor?: { Plugins?: Record<string, PrinterPlugin> } }).Capacitor;
    return cap?.Plugins?.HelloPosPrinter ?? null;
  }

  // Message explicite quand le plugin natif est introuvable : sans lui, on ne
  // distinguait pas « plugin non chargé » de « imprimante injoignable ». Un
  // plugin absent alors que l'app est native = plugin non ré-enregistré (ex.
  // après une migration Capacitor) : la coque iOS/Android doit être reconstruite.
  const PLUGIN_MISSING = 'Plugin d’impression natif introuvable dans cette version de l’app. '
    + 'La coque iOS/Android doit être reconstruite (plugin HelloPosPrinter à ré-enregistrer).';

  async function testConnection() {
    const p = printerPlugin();
    if (!p) { setTestMsg(PLUGIN_MISSING); return; }
    if (!isValidHost(host.trim())) { setTestMsg('Adresse IP invalide (ex : 192.168.1.50).'); return; }
    setTestMsg('Test en cours…');
    try {
      const r = await p.testConnection({ host: host.trim(), port });
      setTestMsg(r?.connected
        ? `Connexion OK (${host.trim()}:${port}).`
        : `Injoignable : ${r?.error ?? 'aucune réponse'}.`);
    } catch (e) { setTestMsg('Échec : ' + String(e)); }
  }

  async function testPrint() {
    const p = printerPlugin();
    if (!p) { setTestMsg(PLUGIN_MISSING); return; }
    if (!isValidHost(host.trim())) { setTestMsg('Adresse IP invalide (ex : 192.168.1.50).'); return; }
    setTestMsg('Impression du ticket test…');
    try {
      await p.printTest({ host: host.trim(), port });
      setTestMsg('Ticket test envoyé.');
    } catch (e) { setTestMsg('Échec : ' + String(e)); }
  }

  const load = useCallback(async () => {
    setLoading(true); setMsg(null); setErr(null);
    const r = await fetch(`/api/settings/ip-printer${storeId ? `?store_id=${storeId}` : ''}`);
    if (r.ok) {
      const s = (await r.json()).settings;
      setEnabled(!!s.enabled);
      setHost(s.host ?? '');
      setPort(s.port ?? 9100);
      setWidth(
        Number.isInteger(s.width_dots) && s.width_dots >= WIDTH_DOTS_MIN && s.width_dots <= WIDTH_DOTS_MAX
          ? s.width_dots
          : 576,
      );
    }
    setLoading(false);
  }, [storeId]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    setErr(null); setMsg(null);
    if (enabled && !isValidHost(host.trim())) {
      setErr('Adresse IP invalide (ex : 192.168.1.50).');
      return;
    }
    setSaving(true);
    const r = await fetch('/api/settings/ip-printer', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        store_id: storeId || undefined,
        enabled, host: host.trim(), port, width_dots: width,
      }),
    });
    setSaving(false);
    if (r.ok) setMsg('Réglages imprimante IP enregistrés.');
    else setErr('Échec de l’enregistrement.');
  }

  return (
    <div className="card p-5 space-y-4">
      <div>
        <h3 className="font-semibold">Imprimante ticket réseau (IP)</h3>
        <p className="text-sm text-ink-soft mt-1">
          Alternative aux imprimantes Star : une imprimante ESC/POS en réseau
          (port RAW 9100), pilotée directement par l’adresse IP.
        </p>
      </div>

      <div className="rounded-xl bg-warning/10 px-4 py-3 text-sm text-warning">
        <strong>Fonctionne uniquement dans l’application HelloPos iOS / Android.</strong>{' '}
        Sur navigateur web, la caisse ne peut pas piloter d’imprimante IP : le
        réglage se saisit ici mais l’impression a lieu depuis l’app installée.
      </div>

      {lockedStoreName ? (
        <p className="text-sm text-ink-soft">
          Poste de caisse : configuration de l&apos;imprimante de la boutique
          <strong> {lockedStoreName}</strong>. C&apos;est cette adresse que la caisse
          utilisera pour imprimer les tickets de cette boutique.
        </p>
      ) : stores.length > 1 && (
        <p className="text-sm text-ink-soft">
          Configuration <strong>par boutique</strong> : chaque boutique a sa propre
          imprimante avec une IP différente. Sélectionne la boutique puis saisis
          son adresse. « Toutes les boutiques » ne sert que de valeur par défaut
          partagée, pour les boutiques sans réglage propre.
        </p>
      )}

      {msg && <div className="rounded-xl bg-success/10 px-4 py-3 text-sm text-success">{msg}</div>}
      {err && <div className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">{err}</div>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block text-sm">
          <span className="text-ink-soft">Boutique</span>
          {lockStoreId ? (
            <input className="input h-10 w-full mt-1" value={lockedStoreName ?? 'Cette boutique'} readOnly disabled />
          ) : (
            <select className="input h-10 w-full mt-1" value={storeId}
                    onChange={(e) => setStoreId(e.target.value)} disabled={!canWrite}>
              <option value="">Toutes les boutiques</option>
              {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
        </label>
        <label className="block text-sm">
          <span className="text-ink-soft">Adresse IP de l’imprimante</span>
          <input className="input h-10 w-full mt-1" placeholder="ex : 192.168.1.50"
                 value={host} onChange={(e) => setHost(e.target.value)}
                 disabled={!canWrite || loading}
                 autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </label>
        <label className="block text-sm">
          <span className="text-ink-soft">Port</span>
          <input className="input h-10 w-full mt-1" type="number" value={port}
                 onChange={(e) => setPort(Number(e.target.value) || 9100)}
                 disabled={!canWrite || loading} />
        </label>
        <label className="block text-sm sm:col-span-2">
          <span className="text-ink-soft">
            Largeur papier — {width} points (≈ {Math.round(width / 8)} mm)
          </span>
          <input
            type="range"
            className="w-full mt-2"
            min={WIDTH_DOTS_MIN}
            max={WIDTH_DOTS_MAX}
            step={1}
            value={width}
            onChange={(e) => setWidth(Number(e.target.value))}
            disabled={!canWrite || loading}
          />
          <div className="mt-1 flex justify-between text-xs text-ink-soft">
            <span>{WIDTH_DOTS_MIN} ({Math.round(WIDTH_DOTS_MIN / 8)} mm)</span>
            <span>58 mm (384) · 80 mm réduit (512) · 80 mm standard (576)</span>
            <span>{WIDTH_DOTS_MAX} ({Math.round(WIDTH_DOTS_MAX / 8)} mm)</span>
          </div>
          <p className="mt-1 text-xs text-ink-soft">
            Ajuste finement à la largeur réelle de ton imprimante — approximation
            (≈ 8 points/mm), vérifie avec « Imprimer un ticket test ».
          </p>
        </label>
      </div>

      <label className="inline-flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled}
               onChange={(e) => setEnabled(e.target.checked)}
               disabled={!canWrite || loading} />
        Activer l’impression IP pour cette boutique
      </label>

      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-primary h-10 px-4" disabled={saving || loading} onClick={() => void save()}>
            {saving ? '…' : 'Enregistrer'}
          </button>
          {isNative && (
            <>
              <button className="btn-soft h-10 px-4" disabled={loading} onClick={() => void testConnection()}>
                Tester la connexion
              </button>
              <button className="btn-soft h-10 px-4" disabled={loading} onClick={() => void testPrint()}>
                Imprimer un ticket test
              </button>
            </>
          )}
          <button className="btn-soft h-10 px-4" onClick={() => void runDiag()}>
            Diagnostic impression
          </button>
        </div>
      )}

      {diag && (
        <div className="rounded-xl border border-border bg-gray-50 px-3 py-2 text-xs text-ink-soft">
          {diag}
        </div>
      )}

      {isNative
        ? (testMsg && <p className="text-sm text-ink-soft">{testMsg}</p>)
        : (
          <p className="text-xs text-ink-soft">
            Le test de l’imprimante (connexion, ticket) se fait depuis
            l’application HelloPos iOS/Android, seule capable de contacter
            l’imprimante réseau.
          </p>
        )}
    </div>
  );
}
