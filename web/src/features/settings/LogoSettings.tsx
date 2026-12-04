import React, { useRef, useState } from 'react';
import { ImageUp, Trash2 } from 'lucide-react';
import { Alert, Button, Card, CardHeader, ConfirmDialog } from '../../components/ui';
import { useAuth } from '../../app/AuthContext';
import { apiFetch } from '../../lib/api';
import { rememberBranding, useAcademyLogo, useAcademyName } from '../../lib/branding';
import { LOGO_MAX_BYTES, PreparedLogo, prepareLogo } from '../../lib/logoPrep';
import { AcademyMark } from '../../components/BoardMark';

const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

/**
 * Settings → Academy → Logo (owner 2026-12-04: "I can set the logo from my local computer … others will see that").
 * Pick a picture on this computer, see it in place, save. Saved on the server, so every person and the sign-in page
 * show it from their next page load. Remove brings the board mark with the initials back. Both are audited.
 */
export const LogoSettings: React.FC = () => {
  const { settings, reloadSettings } = useAuth();
  const s: any = settings || {};
  const name = useAcademyName();
  const current = useAcademyLogo();
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<PreparedLogo | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setMsg(null);
    setPicked(null);
    setPreparing(true);
    try {
      setPicked(await prepareLogo(file));
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message || 'The picture could not be read.' });
    } finally {
      setPreparing(false);
      if (input.current) input.current.value = ''; // the same file can be picked again
    }
  };

  const save = async () => {
    if (!picked) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch<{ logo_version: string }>('/api/settings/logo', { method: 'PUT', body: { data: picked.dataUrl } });
      rememberBranding(s.academy_name, s.accent, r.logo_version); // shows at once, before the settings reload
      await reloadSettings();
      setPicked(null);
      setMsg({ tone: 'success', text: 'Logo saved. Everyone sees it, on the sign-in page too, from their next page load.' });
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch('/api/settings/logo', { method: 'DELETE' });
      rememberBranding(s.academy_name, s.accent, null);
      await reloadSettings();
      setConfirmRemove(false);
      setMsg({ tone: 'success', text: 'Logo removed. The board mark with the initials shows again.' });
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
      setConfirmRemove(false);
    } finally {
      setBusy(false);
    }
  };

  const shown = picked?.dataUrl ?? current;

  return (
    <Card>
      <CardHeader
        title="Logo"
        subtitle={`Choose a picture on this computer: PNG, JPEG, WebP or SVG. It is made at most 512 px and ${kb(LOGO_MAX_BYTES)}, then shown in the menu, on the sign-in page and as the browser tab icon for everyone.`}
      />

      {/* How it looks in the menu */}
      <div className="rounded-lg border border-border bg-nav p-3 max-w-md">
        <div className="text-xs text-fg-muted mb-2">{picked ? 'New logo, not saved yet' : 'In the menu now'}</div>
        <div className="flex items-center gap-3 min-w-0">
          <AcademyMark name={name} logo={shown} />
          <span className="font-semibold text-fg truncate">{name}</span>
        </div>
      </div>

      {picked && (
        <p className="mt-2 text-xs text-fg-muted tabular-nums">
          {picked.width} × {picked.height} px · {kb(picked.bytes)}
        </p>
      )}

      <input
        ref={input}
        id="logo-file"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif"
        className="sr-only"
        onChange={(e) => choose(e.target.files?.[0])}
      />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {picked ? (
          <>
            <Button variant="primary" loading={busy} onClick={save} id="logo-save">
              Save logo
            </Button>
            <Button disabled={busy} onClick={() => setPicked(null)}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button icon={<ImageUp className="w-4 h-4" />} loading={preparing} onClick={() => input.current?.click()} id="logo-choose">
              {current ? 'Change logo' : 'Choose logo'}
            </Button>
            {current && (
              <Button variant="ghost" icon={<Trash2 className="w-4 h-4" />} disabled={busy} onClick={() => setConfirmRemove(true)} id="logo-remove">
                Remove
              </Button>
            )}
          </>
        )}
      </div>

      {msg && (
        <div className="mt-3">
          <Alert tone={msg.tone}>{msg.text}</Alert>
        </div>
      )}

      <ConfirmDialog
        open={confirmRemove}
        title="Remove the logo?"
        message="Everyone sees the board mark with the academy's initials again. You can choose a logo again at any time."
        confirmLabel="Remove logo"
        busy={busy}
        onConfirm={remove}
        onClose={() => setConfirmRemove(false)}
      />
    </Card>
  );
};
