import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Lock, Search, User, UserCog, Zap } from 'lucide-react';
import { useAuth } from '../../app/AuthContext';
import { COACH_MORE, COACH_NAV, STAFF_NAV } from '../../app/nav';
import { getSupabase } from '../../lib/supabase';
import { cx } from '../../components/ui';

interface Hit {
  id: string;
  kind: 'page' | 'student' | 'coach' | 'action';
  label: string;
  detail?: string;
  to: string;
  locked?: boolean;
}

/**
 * Ctrl/⌘ + K: jump to a page, student, coach or action. Respects role: coaches only see their pages
 * and their own students; locked pages are listed but open their PIN screen (the route enforces it).
 */
export const GlobalSearch: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { isStaff, profile } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [people, setPeople] = useState<Hit[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  // Students + coaches, debounced. Student rows come from the general students list (no contact/fee data).
  useEffect(() => {
    if (!open) return;
    const term = q.trim();
    if (term.length < 2) {
      setPeople([]);
      return;
    }
    const t = window.setTimeout(async () => {
      const supabase = getSupabase();
      if (!supabase) return;
      const like = `%${term.replace(/[%_\\]/g, '\\$&')}%`;
      let sq = supabase.from('students').select('id, full_name, level, status, student_code, assigned_coach_id').ilike('full_name', like).limit(8);
      if (!isStaff && profile) sq = sq.eq('assigned_coach_id', profile.id);
      const [{ data: st }, coaches] = await Promise.all([
        sq,
        isStaff ? supabase.rpc('student_coach_directory') : Promise.resolve({ data: [] as any[] }),
      ]);
      const hits: Hit[] = (st || []).map((s: any) => ({
        id: `s-${s.id}`,
        kind: 'student',
        label: s.full_name,
        detail: `Level ${s.level}${s.student_code ? ` · ${s.student_code}` : ''}${s.status === 'past' ? ' · past' : ''}`,
        to: isStaff ? `/students/${s.id}` : `/my-students?student=${s.id}`,
      }));
      if (isStaff) {
        const lower = term.toLowerCase();
        ((coaches as any).data || [])
          .filter((c: any) => c.full_name.toLowerCase().includes(lower) || c.username.toLowerCase().includes(lower))
          .slice(0, 5)
          .forEach((c: any) => hits.push({ id: `c-${c.user_id}`, kind: 'coach', label: c.full_name, detail: c.username, to: `/coaches?coach=${c.user_id}` }));
        (st || []).slice(0, 3).forEach((s: any) =>
          hits.push({ id: `a-pay-${s.id}`, kind: 'action', label: `Record payment for ${s.full_name}`, to: `/fees?student=${s.id}`, locked: true })
        );
      }
      setPeople(hits);
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, open, isStaff, profile]);

  const pages: Hit[] = useMemo(() => {
    const nav = isStaff ? STAFF_NAV : [...COACH_NAV, ...COACH_MORE.map((m) => ({ ...m }))];
    const base: Hit[] = nav.map((n: any) => ({ id: `p-${n.path}`, kind: 'page', label: n.label, to: n.path, locked: Boolean(n.lock) }));
    const actions: Hit[] = isStaff
      ? [
          { id: 'a-student', kind: 'action', label: 'Add student', to: '/students?new=1' },
          { id: 'a-att', kind: 'action', label: 'Record attendance', to: '/approvals?tab=direct' },
          { id: 'a-tour', kind: 'action', label: 'New tournament record', to: '/achievements?new=1', locked: true },
          { id: 'a-pay', kind: 'action', label: 'Record payment', to: '/fees', locked: true },
        ]
      : [{ id: 'a-log', kind: 'action', label: 'Log a class', to: '/today?log=1' }];
    return [...base, ...actions];
  }, [isStaff]);

  const results = useMemo(() => {
    const term = q.trim().toLowerCase();
    const p = term ? pages.filter((h) => h.label.toLowerCase().includes(term)) : pages.slice(0, 8);
    return [...p, ...people].slice(0, 20);
  }, [q, pages, people]);

  if (!open) return null;

  const go = (h: Hit) => {
    onClose();
    navigate(h.to);
  };

  const icon = (k: Hit['kind']) =>
    k === 'student' ? <User className="w-4 h-4" /> : k === 'coach' ? <UserCog className="w-4 h-4" /> : k === 'action' ? <Zap className="w-4 h-4" /> : <ArrowRight className="w-4 h-4" />;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[10vh]" role="dialog" aria-modal="true" aria-label="Search">
      <div className="absolute inset-0 bg-overlay" onClick={onClose} />
      <div className="relative w-full max-w-xl bg-surface border border-border rounded-xl shadow-lg overflow-hidden">
        <div className="flex items-center gap-2 px-4 border-b border-border">
          <Search className="w-4 h-4 text-fg-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              }
              if (e.key === 'Enter' && results[active]) go(results[active]);
            }}
            placeholder="Type a student, coach, page or action"
            className="flex-1 h-12 bg-transparent text-fg text-sm outline-none placeholder:text-fg-subtle"
          />
        </div>
        <ul className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 && <li className="px-4 py-6 text-sm text-fg-muted text-center">No matches.</li>}
          {results.map((h, i) => (
            <li key={h.id}>
              <button
                onMouseEnter={() => setActive(i)}
                onClick={() => go(h)}
                className={cx('w-full flex items-center gap-3 px-4 py-2 text-left text-sm cursor-pointer', i === active ? 'bg-surface-muted' : '')}
              >
                <span className="text-fg-muted">{icon(h.kind)}</span>
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-fg">{h.label}</span>
                  {h.detail && <span className="block truncate text-xs text-fg-muted">{h.detail}</span>}
                </span>
                {h.locked && <Lock className="w-3.5 h-3.5 text-fg-subtle" aria-label="May need a PIN" />}
                <span className="text-[10px] uppercase tracking-wide text-fg-subtle">{h.kind}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
