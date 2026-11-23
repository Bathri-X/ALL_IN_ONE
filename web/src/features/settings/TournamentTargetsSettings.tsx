/**
 * Group I, I3a — Settings → Academy → Outside-tournament targets per level (docs/features/08 §2 T3).
 * The Student Profile counts the student's outside tournaments (Records: district / state / FIDE) since they reached
 * their current level, against this number ("4 of 3 ✓"; going beyond it is fine). Super Admin only; every change is
 * audited by the database (before → after). Empty = no target for that level.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Save, Trophy } from 'lucide-react';
import { Alert, Button, Card, CardHeader, Input, Skeleton } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../app/AuthContext';

interface Row { level: number; name: string; target: number | null; updated_at: string | null; updated_by: string | null }

export const TournamentTargetsSettings: React.FC = () => {
  const { isSuperAdmin } = useAuth();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setError('');
    apiFetch<{ targets: Row[] }>('/api/settings/tournament-targets')
      .then((r) => {
        setRows(r.targets);
        setDraft(Object.fromEntries(r.targets.map((x) => [x.level, x.target === null ? '' : String(x.target)])));
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    setError('');
    setMsg('');
    const targets: Record<string, number | null> = {};
    for (const r of rows || []) {
      const v = (draft[r.level] ?? '').trim();
      if (v !== '' && !/^\d{1,3}$/.test(v)) return setError(`Level ${r.level}: a whole number from 0 to 100, or empty.`);
      const n = v === '' ? null : Number(v);
      if (n !== null && n > 100) return setError(`Level ${r.level}: at most 100.`);
      if (n !== r.target) targets[String(r.level)] = n;
    }
    if (!Object.keys(targets).length) return setMsg('Nothing changed.');
    setBusy(true);
    try {
      await apiFetch('/api/settings/tournament-targets', { method: 'PUT', body: { targets } });
      setMsg('Targets saved.');
      load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        icon={<Trophy className="w-4 h-4" />}
        title="Outside-tournament targets per level"
        subtitle="The Student Profile counts district, state and FIDE tournaments since the student reached their current level. Empty = no target. Students may go beyond it."
        action={isSuperAdmin ? <Button variant="primary" icon={<Save className="w-4 h-4" />} loading={busy} disabled={!rows} onClick={save}>Save</Button> : undefined}
      />
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {msg && <Alert tone="success" className="mb-3">{msg}</Alert>}
      {!rows ? (
        !error && <Skeleton lines={4} />
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {rows.map((r) => (
              <label key={r.level} className="block text-sm">
                <span className="block text-xs text-fg-muted mb-1 truncate" title={`Level ${r.level} – ${r.name}`}>Level {r.level} – {r.name}</span>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={100}
                  value={draft[r.level] ?? ''}
                  disabled={!isSuperAdmin}
                  placeholder="No target"
                  aria-label={`Target for Level ${r.level}`}
                  onChange={(e) => setDraft((d) => ({ ...d, [r.level]: e.target.value }))}
                />
              </label>
            ))}
          </div>
          {!isSuperAdmin && <p className="mt-2 text-xs text-fg-muted">Only a Super Admin can change the targets.</p>}
        </>
      )}
    </Card>
  );
};
