/**
 * The ONE student / coach picker (prompt.md requirement 3). Searches the central records (name, Clevermate ID, level,
 * coach), stores IDs — never names — and never creates a record from typed text. Keyboard: ↑ ↓ Enter Esc Backspace.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { cx } from '../ui';
import { displayCoachName, displayName } from '../../../shared/names';
import { lookupPeople, PersonOption, searchPeople } from '../../features/people/api';

interface BaseProps {
  kind: 'student' | 'coach';
  placeholder?: string;
  /** Narrow the list (e.g. students of one level, coaches qualified for a level). */
  level?: number | null;
  coach?: string | null;
  status?: 'current' | 'past' | 'all';
  exclude?: string[];
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  'aria-label'?: string;
}

interface SingleProps extends BaseProps {
  multiple?: false;
  value: string | null;
  onChange: (id: string | null, person: PersonOption | null) => void;
}
interface MultiProps extends BaseProps {
  multiple: true;
  value: string[];
  onChange: (ids: string[], people: PersonOption[]) => void;
}

const cache = new Map<string, PersonOption>();

export const PersonName: React.FC<{ kind: 'student' | 'coach'; name: string | null | undefined; keepExact?: boolean; code?: string | null; className?: string }> = ({
  kind,
  name,
  keepExact,
  code,
  className,
}) => (
  <span className={className}>
    {displayName(kind, name, keepExact)}
    {code && kind === 'student' && <span className="ml-1 text-xs text-fg-muted font-mono">{code}</span>}
  </span>
);

function describe(p: PersonOption): string {
  if (p.kind === 'coach') return [p.code, p.status !== 'active' ? 'inactive' : ''].filter(Boolean).join(' · ');
  // One lifecycle (features/06 D): a student on break or who left is marked, so nobody books them by mistake
  const life = p.lifecycle === 'on_break' ? 'ON BREAK' : p.lifecycle === 'left' || p.status === 'past' ? 'LEFT' : '';
  return [p.code, p.level ? `Level ${p.level}` : '', p.coach_name ? displayCoachName(p.coach_name, !!p.coach_keep_exact) : '', life]
    .filter(Boolean)
    .join(' · ');
}

export const PersonPicker: React.FC<SingleProps | MultiProps> = (props) => {
  const { kind, placeholder, level, coach, status = 'current', exclude, disabled, invalid } = props;
  const ids = useMemo(() => (props.multiple ? props.value : props.value ? [props.value] : []), [props.multiple, props.value]);
  const [selected, setSelected] = useState<PersonOption[]>(() => ids.map((i) => cache.get(i)).filter(Boolean) as PersonOption[]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<PersonOption[]>([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const reqRef = useRef(0);

  // Names for IDs chosen elsewhere (e.g. an edit form).
  useEffect(() => {
    const missing = ids.filter((i) => !cache.has(i));
    const sync = () => setSelected(ids.map((i) => cache.get(i)).filter(Boolean) as PersonOption[]);
    if (!missing.length) return sync();
    lookupPeople(kind, missing)
      .then((rows) => {
        rows.forEach((r) => cache.set(r.id, r));
        sync();
      })
      .catch(() => sync());
  }, [ids.join(','), kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Search (debounced); stale answers are dropped.
  useEffect(() => {
    if (!open) return;
    const n = ++reqRef.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      searchPeople({ kind, q, level, coach, status, limit: 20 })
        .then((rows) => {
          if (n !== reqRef.current) return;
          rows.forEach((r) => cache.set(r.id, r));
          setOptions(rows.filter((r) => !ids.includes(r.id) && !(exclude || []).includes(r.id)));
          setActive(0);
          setError(null);
        })
        .catch((e) => n === reqRef.current && setError(e.message || 'Search failed.'))
        .finally(() => n === reqRef.current && setLoading(false));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [open, q, kind, level, coach, status, ids.join(','), (exclude || []).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const choose = (p: PersonOption) => {
    if (props.multiple) {
      const next = [...selected, p];
      props.onChange(next.map((x) => x.id), next);
      setQ('');
      inputRef.current?.focus();
    } else {
      props.onChange(p.id, p);
      setQ('');
      setOpen(false);
    }
  };
  const remove = (id: string) => {
    if (props.multiple) {
      const next = selected.filter((x) => x.id !== id);
      props.onChange(next.map((x) => x.id), next);
    } else props.onChange(null, null);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, Math.max(options.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      if (open && options[active]) {
        e.preventDefault();
        choose(options[active]);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'Backspace' && !q && selected.length) {
      remove(selected[selected.length - 1].id);
    }
  };

  const showInput = props.multiple || selected.length === 0;
  return (
    <div ref={boxRef} className="relative">
      <div
        className={cx(
          'flex flex-wrap items-center gap-1 min-h-9 w-full rounded-md border bg-surface px-2 py-1 text-sm focus-within:ring-2 focus-within:ring-focus',
          invalid ? 'border-danger-500 bg-danger-50' : 'border-border',
          disabled && 'opacity-60'
        )}
        onClick={() => !disabled && inputRef.current?.focus()}
      >
        {selected.map((p) => (
          <span key={p.id} className={cx('inline-flex items-center gap-1 rounded px-1.5 py-0.5', props.multiple ? 'bg-surface-muted' : '')}>
            <PersonName kind={p.kind} name={p.full_name} keepExact={p.name_keep_exact} code={p.code} />
            {!disabled && (
              <button type="button" aria-label={`Remove ${p.full_name}`} className="text-fg-muted hover:text-fg cursor-pointer" onClick={(e) => (e.stopPropagation(), remove(p.id))}>
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </span>
        ))}
        {showInput && (
          <span className="flex items-center gap-1 flex-1 min-w-[8rem]">
            <Search className="w-3.5 h-3.5 text-fg-subtle shrink-0" />
            <input
              ref={inputRef}
              id={props.id}
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-label={props['aria-label'] || placeholder || (kind === 'coach' ? 'Choose a coach' : 'Choose a student')}
              aria-activedescendant={open && options[active] ? `${listId}-${options[active].id}` : undefined}
              className="flex-1 bg-transparent outline-none py-1 placeholder:text-fg-subtle"
              placeholder={placeholder || (kind === 'coach' ? 'Search coach by name' : 'Search student by name or Clevermate ID')}
              value={q}
              disabled={disabled}
              onChange={(e) => (setQ(e.target.value), setOpen(true))}
              onFocus={() => setOpen(true)}
              onKeyDown={onKey}
            />
          </span>
        )}
      </div>
      {open && !disabled && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-40 mt-1 w-full max-h-72 overflow-auto rounded-md border border-border bg-surface shadow-lg py-1 text-sm"
        >
          {loading && options.length === 0 && (
            <li className="px-3 py-2 text-fg-muted flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching…</li>
          )}
          {error && <li className="px-3 py-2 text-danger-700">{error}</li>}
          {!loading && !error && options.length === 0 && (
            <li className="px-3 py-2 text-fg-muted">{q ? 'No match. Pick an existing record — new people are added on the Students / Coaches pages.' : 'No one to choose.'}</li>
          )}
          {options.map((p, i) => (
            <li
              key={p.id}
              id={`${listId}-${p.id}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => (e.preventDefault(), choose(p))}
              className={cx('px-3 py-2 cursor-pointer', i === active ? 'bg-primary-50 text-fg' : 'hover:bg-surface-muted')}
            >
              <div className="font-medium">{displayName(p.kind, p.full_name, p.name_keep_exact)}</div>
              <div className="text-xs text-fg-muted">{describe(p)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
