import React, { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { Alert, Button, Card, CardHeader, Field, Input, Toggle } from '../../components/ui';
import { useAuth } from '../../app/AuthContext';
import { getSupabase } from '../../lib/supabase';
import { unwrapRpcResult } from '../../lib/api';

/** Settings → Academy: name (used in messages) and the optional Fees module (Super Admin). */
export const AcademySettings: React.FC = () => {
  const { settings, reloadSettings, isSuperAdmin } = useAuth();
  const s: any = settings || {};
  const [name, setName] = useState(s.academy_name || '');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  useEffect(() => setName(s.academy_name || ''), [s.academy_name]);

  const run = async (fn: string, args: Record<string, unknown>, ok: string) => {
    setMsg(null);
    try {
      const { data, error } = await getSupabase()!.rpc(fn, args);
      unwrapRpcResult(data, error);
      await reloadSettings();
      setMsg({ tone: 'success', text: ok });
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Academy" subtitle="Logo and colours come with the final branding; the name is used in messages and exports." />
        <form
          className="flex flex-wrap gap-2 items-end"
          onSubmit={(e) => {
            e.preventDefault();
            run('update_academy_settings', { p_academy_name: name }, 'Academy name saved.');
          }}
        >
          <Field label="Academy name" htmlFor="ac-name" className="flex-1 min-w-64">
            <Input id="ac-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Enter academy name" maxLength={120} />
          </Field>
          <Button type="submit" icon={<Save className="w-4 h-4" />}>
            Save
          </Button>
        </form>
      </Card>
      <Card>
        <CardHeader title="Modules" />
        <Toggle
          checked={s.fees_module_enabled !== false}
          disabled={!isSuperAdmin}
          onChange={(v) => run('set_fees_module', { p_enabled: v }, v ? 'Fees module turned on.' : 'Fees module turned off (hidden; all fee data is kept).')}
          label="Fees module"
          description={isSuperAdmin ? 'Off = the Fees page is hidden for everyone; no fee data is deleted.' : 'Only a Super Admin can switch modules.'}
        />
      </Card>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </div>
  );
};
