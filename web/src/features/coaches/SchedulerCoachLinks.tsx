import React, { useEffect, useState } from 'react';
import { Link2 } from 'lucide-react';
import { Alert, Badge, Card, CardHeader, Select, Spinner } from '../../components/ui';
import { scheduling } from '../schedule/engineApi';
import { getSupabase } from '../../lib/supabase';

/**
 * Coaches → Scheduler rules: each scheduling-engine coach name is linked to ONE Clevermate account, so
 * published sessions, Finish class and attendance know which coach a class belongs to.
 */
export const SchedulerCoachLinks: React.FC = () => {
  const [links, setLinks] = useState<{ coach_name: string; profile_id: string | null; profile_name: string | null; active: boolean }[] | null>(null);
  const [people, setPeople] = useState<{ id: string; full_name: string; username: string }[]>([]);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const load = () =>
    scheduling
      .coachLinks()
      .then((r) => setLinks(r.links))
      .catch((e) => {
        setLinks([]);
        setMsg({ tone: 'danger', text: e.message });
      });
  useEffect(() => {
    load();
    getSupabase()!
      .from('profiles')
      .select('id, full_name, username')
      .eq('account_status', 'active')
      .order('full_name')
      .then(({ data }) => setPeople((data || []) as any));
  }, []);

  return (
    <Card>
      <CardHeader icon={<Link2 className="w-4 h-4" />} title="Scheduler coaches ↔ accounts" subtitle="Link each coach name used by the scheduling engine to the coach's Clevermate account." />
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      {links === null ? (
        <Spinner label="Loading…" />
      ) : links.length === 0 ? (
        <p className="text-sm text-fg-muted">No scheduler coaches yet (import master data first).</p>
      ) : (
        <ul className="divide-y divide-border">
          {links.map((l) => (
            <li key={l.coach_name} className="py-2 flex flex-wrap items-center gap-3">
              <span className="w-36 font-medium text-fg">{l.coach_name}</span>
              {!l.active && <Badge>inactive</Badge>}
              {!l.profile_id && <Badge tone="warning">not linked</Badge>}
              <Select
                className="w-auto min-w-56"
                value={l.profile_id || ''}
                aria-label={`Account for ${l.coach_name}`}
                onChange={async (e) => {
                  setMsg(null);
                  try {
                    await scheduling.linkCoach(l.coach_name, e.target.value || null);
                    setMsg({ tone: 'success', text: `${l.coach_name} linked.` });
                    load();
                  } catch (err: any) {
                    setMsg({ tone: 'danger', text: err.message });
                  }
                }}
              >
                <option value="">— not linked —</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name} ({p.username})
                  </option>
                ))}
              </Select>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
};
