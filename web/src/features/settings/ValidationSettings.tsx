import React, { useState } from 'react';
import { Alert, Card, CardHeader, Toggle } from '../../components/ui';
import { useAuth } from '../../app/AuthContext';
import { getSupabase } from '../../lib/supabase';
import { unwrapRpcResult } from '../../lib/api';

/**
 * Settings → Validation: the two independent "Enable Required Details" switches (Contacts, Achievements).
 * Academy preference for Admin + Super Admin (OPEN_QUESTIONS #11); audited; changes no existing records.
 * The same switches also sit at the top of each (locked) page.
 */
export const ValidationSettings: React.FC = () => {
  const { settings, reloadSettings } = useAuth();
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const s: any = settings || {};
  const save = async (contacts: boolean | null, records: boolean | null) => {
    setMsg(null);
    try {
      const { data, error } = await getSupabase()!.rpc('update_validation_settings', { p_contacts_required: contacts, p_records_required: records });
      unwrapRpcResult(data, error);
      await reloadSettings();
      setMsg({ tone: 'success', text: 'Saved. Existing records are not changed; they are checked when next edited.' });
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };
  return (
    <Card>
      <CardHeader title="Required details" subtitle="When ON, saving a record without its mandatory fields is refused (the server checks too)." />
      <div className="space-y-4">
        <Toggle checked={Boolean(s.contacts_required_enabled)} onChange={(v) => save(v, null)} label="Contacts — Enable Required Details" description="Students: name, date of birth, e-mail, parent's phone. Coaches: name, designation, date of birth, e-mail, personal phone." />
        <Toggle checked={Boolean(s.records_required_enabled)} onChange={(v) => save(null, v)} label="Achievements — Enable Required Details" description="Student, tournament name, address / city, category, and format when FIDE." />
      </div>
      {msg && <Alert tone={msg.tone} className="mt-4">{msg.text}</Alert>}
    </Card>
  );
};
