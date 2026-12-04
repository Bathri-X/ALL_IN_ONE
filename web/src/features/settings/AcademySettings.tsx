import React, { useEffect, useState } from 'react';
import { Check, Save } from 'lucide-react';
import { Alert, Button, Card, CardHeader, Field, Input, Toggle, cx } from '../../components/ui';
import { useAuth } from '../../app/AuthContext';
import { apiFetch } from '../../lib/api';
import { ACCENTS, AccentId, isAccent, rememberBranding, useAcademyLogo } from '../../lib/branding';
import { AcademyMark } from '../../components/BoardMark';
import { LogoSettings } from './LogoSettings';

/** Settings → Academy: name, logo and colour (shown everywhere: menu, sign-in page, page titles, e-mails) and the Fees module. */
export const AcademySettings: React.FC = () => {
  const { settings, reloadSettings, isSuperAdmin } = useAuth();
  const logo = useAcademyLogo();
  const s: any = settings || {};
  const [name, setName] = useState(s.academy_name || '');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  useEffect(() => setName(s.academy_name || ''), [s.academy_name]);
  const accent: AccentId = isAccent(s.accent) ? s.accent : 'ink';
  const [savingAccent, setSavingAccent] = useState<AccentId | null>(null);

  const pickAccent = async (id: AccentId) => {
    if (id === accent || savingAccent) return;
    setSavingAccent(id);
    setMsg(null);
    try {
      await apiFetch('/api/settings/accent', { method: 'PUT', body: { accent: id } });
      rememberBranding(s.academy_name, id); // shows at once, before the settings reload
      await reloadSettings();
      setMsg({ tone: 'success', text: 'Colour saved. Everyone sees it the next time a page loads.' });
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setSavingAccent(null);
    }
  };

  // Group G: through the server, behind the Settings PIN when that lock is ON
  const run = async (path: string, body: Record<string, unknown>, ok: string) => {
    setMsg(null);
    try {
      await apiFetch(path, { method: 'PUT', body });
      await reloadSettings();
      setMsg({ tone: 'success', text: ok });
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Academy" subtitle="The name shows in the menu, on the sign-in page, in page titles, e-mails, messages and exports." />
        <form
          className="flex flex-wrap gap-2 items-end"
          onSubmit={(e) => {
            e.preventDefault();
            run('/api/settings/academy', { academy_name: name }, 'Academy name saved.');
          }}
        >
          <Field label="Academy name" htmlFor="ac-name" className="flex-1 min-w-64">
            <Input id="ac-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter academy name" maxLength={120} />
          </Field>
          <Button type="submit" icon={<Save className="w-4 h-4" />}>
            Save
          </Button>
        </form>
        <div className="mt-4 flex items-center gap-3 text-sm text-fg-muted">
          <AcademyMark name={name.trim() || 'Clevermate'} logo={logo} size="lg" />
          <span>{logo ? 'Your logo shows next to the name' : 'Without a logo, the mark uses the first letters of the name and the academy colour'}</span>
        </div>
      </Card>
      <LogoSettings />
      <Card>
        <CardHeader title="Colour" subtitle="One colour for buttons, links and the selected menu item. Every choice is checked for readable contrast in light and dark." />
        <div role="radiogroup" aria-label="Academy colour" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {ACCENTS.map((a) => {
            const on = accent === a.id;
            return (
              <button
                key={a.id}
                id={`accent-${a.id}`}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={Boolean(savingAccent)}
                onClick={() => pickAccent(a.id)}
                className={cx(
                  'flex items-center gap-3 p-3 rounded-md border text-left transition-colors cursor-pointer disabled:cursor-wait',
                  on ? 'border-primary ring-2 ring-primary bg-primary-50' : 'border-border hover:bg-surface-muted'
                )}
              >
                <span data-swatch={a.id} className="inline-grid grid-cols-2 w-8 h-8 rounded-md overflow-hidden shrink-0" aria-hidden>
                  <span className="bg-[var(--cm-accent-600)]" />
                  <span className="bg-[var(--cm-accent-100)]" />
                  <span className="bg-[var(--cm-accent-100)]" />
                  <span className="bg-[var(--cm-accent-600)]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-fg">{a.label}</span>
                  <span className="block text-xs text-fg-muted">{savingAccent === a.id ? 'Saving…' : a.hint}</span>
                </span>
                {on && <Check className="w-4 h-4 text-primary-700 shrink-0" aria-hidden />}
              </button>
            );
          })}
        </div>
      </Card>
      <Card>
        <CardHeader title="Modules" />
        <Toggle
          checked={s.fees_module_enabled !== false}
          disabled={!isSuperAdmin}
          onChange={(v) => run('/api/settings/fees-module', { enabled: v }, v ? 'Fees module turned on.' : 'Fees module turned off (hidden; all fee data is kept).')}
          label="Fees module"
          description={isSuperAdmin ? 'Off = the Fees page is hidden for everyone; no fee data is deleted.' : 'Only a Super Admin can switch modules.'}
        />
      </Card>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </div>
  );
};
