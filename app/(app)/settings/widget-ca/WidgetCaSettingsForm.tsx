'use client';

import { useState } from 'react';
import PageHeader from '@/components/PageHeader';
import { confirmThemed } from '@/lib/ui/dialog';

export default function WidgetCaSettingsForm({ canWrite, initialEnabled, initialTokenHint }: {
  canWrite: boolean;
  initialEnabled: boolean;
  initialTokenHint: string | null;
}) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [tokenHint, setTokenHint] = useState(initialTokenHint);
  const [newUrl, setNewUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  function widgetUrl(token: string): string {
    return `${window.location.origin}/api/widget/ca-summary?token=${token}`;
  }

  async function regenerate() {
    if (tokenHint) {
      const ok = await confirmThemed({
        message: 'Générer un nouveau lien ? L\'ancien cessera de fonctionner immédiatement — un widget déjà installé avec l\'ancien lien devra être recréé.',
      });
      if (!ok) return;
    }
    setSaving(true); setError(null); setNewUrl(null);
    const r = await fetch('/api/settings/widget-token', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate: true }),
    });
    setSaving(false);
    if (!r.ok) { setError('Échec de la génération.'); return; }
    const j = await r.json();
    setEnabled(j.settings.enabled);
    setTokenHint(j.settings.token_hint);
    setNewUrl(widgetUrl(j.token));
  }

  async function toggleEnabled(next: boolean) {
    setSaving(true); setError(null);
    const r = await fetch('/api/settings/widget-token', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: next }),
    });
    setSaving(false);
    if (!r.ok) { setError('Échec de l\'enregistrement.'); return; }
    const j = await r.json();
    setEnabled(j.settings.enabled);
  }

  async function copy() {
    if (!newUrl) return;
    await navigator.clipboard.writeText(newUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="p-6 md:p-8 space-y-6 max-w-2xl">
      <PageHeader
        title="Widget CA mobile"
        subtitle="Un lien à fournir à un widget d'écran d'accueil (ex. créé via l'app Claude) pour afficher le CA du jour de vos boutiques, sans vous connecter — lecture seule, limité au jour même."
      />

      <div className="card p-5 space-y-4">
        {tokenHint ? (
          <div className="flex items-center gap-3 text-sm">
            <span className="text-ink-soft">Lien actuel :</span>
            <span className="font-mono">…{tokenHint}</span>
            <label className="ml-auto flex items-center gap-2">
              <input
                type="checkbox" checked={enabled} disabled={!canWrite || saving}
                onChange={(e) => void toggleEnabled(e.target.checked)}
              />
              Actif
            </label>
          </div>
        ) : (
          <p className="text-sm text-ink-soft">Aucun lien généré pour l&apos;instant.</p>
        )}

        {canWrite && (
          <button className="btn-soft text-sm h-10 px-4" disabled={saving} onClick={() => void regenerate()}>
            {tokenHint ? 'Générer un nouveau lien' : 'Générer un lien'}
          </button>
        )}

        {newUrl && (
          <div className="rounded-xl border border-border p-4 space-y-2">
            <p className="text-sm font-medium">Lien à coller dans le prompt du widget</p>
            <p className="text-xs text-ink-soft">
              Affiché une seule fois — copiez-le maintenant. Vous pourrez toujours en régénérer un autre plus tard si besoin.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-lg bg-gray-50 px-3 py-2 text-xs">{newUrl}</code>
              <button className="btn-soft text-xs h-9 px-3 whitespace-nowrap" onClick={() => void copy()}>
                {copied ? 'Copié !' : 'Copier'}
              </button>
            </div>
          </div>
        )}

        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </div>
  );
}
