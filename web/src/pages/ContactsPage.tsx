import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ForcePageButton } from '../features/forceDelete/ForcePageButton';
import { useSearchParams } from 'react-router-dom';
import { displayName } from '../../shared/names';
import { Camera, Contact, Plus, Trash2, User } from 'lucide-react';
import { Alert, Badge, Button, Card, Drawer, EmptyState, Field, FilterBar, Input, PageHeader, SearchInput, Select, Skeleton, Table, Tabs, Toggle } from '../components/ui';
import type { Column } from '../components/ui';
import { LockGate, useLockGate } from '../features/locks/LockGate';
import { apiFetch, ApiError } from '../lib/api';
import { getSupabase } from '../lib/supabase';
import { contactErrors, ContactKind, EmergencyContact, emailSuggestion, FIELD_LABELS, REQUIRED, resizeImage } from '../features/contacts/validation';
import { StudentProfileButton } from '../features/students/StudentPanel';

type Tab = 'students' | 'coaches';

/** Contacts (features/01) — 🔒 lockable. Nothing is fetched until the page is unlocked. */
export const ContactsPage: React.FC = () => {
  const [gen, setGen] = useState(0); // a Force delete reloads the list
  return (
    <>
      <PageHeader
        title="Contacts"
        icon={<Contact className="w-5 h-5" />}
        description="Contact details of students and coaches."
        actions={<ForcePageButton page="contacts" onDone={() => setGen((g) => g + 1)} what="Every student and staff contact card goes for good (phones, e-mails, addresses, parents' details, photos on the card). Students and accounts stay; an account's own sign-in details stay." />}
      />
      <LockGate page="contacts">
        <ContactsBody key={gen} />
      </LockGate>
    </>
  );
};

interface Row {
  id: string;
  full_name: string;
  sub: string;
  photo_url: string | null;
  filled: number;
  total: number;
  missing_required: string[];
  raw: any;
}

const ContactsBody: React.FC = () => {
  const { handleLockError } = useLockGate();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'students';
  const [required, setRequired] = useState<boolean | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [past, setPast] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Row | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const [s, list] = await Promise.all([
        apiFetch<{ required: boolean }>('/api/contacts/settings'),
        tab === 'students' ? apiFetch<{ rows: any[] }>(`/api/contacts/students${past ? '?past=1' : ''}`) : apiFetch<{ rows: any[] }>('/api/contacts/staff'),
      ]);
      setRequired(s.required);
      setRows(
        list.rows.map((r) =>
          tab === 'students'
            ? { id: r.student_id, full_name: r.full_name, sub: `Level ${r.level}${r.student_code ? ` · ${r.student_code}` : ''}${r.status === 'past' ? ' · past' : ''}`, photo_url: r.photo_url, filled: r.filled, total: r.total, missing_required: r.missing_required || [], raw: r }
            : { id: r.profile_id, full_name: r.full_name, sub: `${r.designation || (r.role === 'coach' ? 'Coach' : r.role === 'admin' ? 'Admin' : 'Super Admin')} · ${r.username}`, photo_url: r.photo_url, filled: r.filled, total: r.total, missing_required: r.missing_required || [], raw: r }
        )
      );
    } catch (e) {
      if (!handleLockError(e)) setError((e as Error).message);
      setRows([]);
    }
  }, [tab, past, handleLockError]);
  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  const toggleRequired = async (on: boolean) => {
    try {
      await apiFetch('/api/contacts/settings', { method: 'PUT', body: { required: on } });
      setRequired(on);
      load();
    } catch (e) {
      if (!handleLockError(e)) setError((e as Error).message);
    }
  };

  const shown = (rows || []).filter((r) => (!q.trim() || `${r.full_name} ${r.sub}`.toLowerCase().includes(q.trim().toLowerCase())) && (!onlyMissing || r.missing_required.length > 0));
  const columns: Column<Row>[] = [
    {
      key: 'name',
      header: 'Name',
      sortValue: (r) => r.full_name,
      render: (r) => (
        <span className="flex items-center gap-3">
          <Avatar url={r.photo_url} />
          <span>
            <span className="block font-medium text-fg">{displayName(tab === 'students' ? 'student' : 'coach', r.full_name)}{tab === 'students' && <StudentProfileButton id={r.id} name={displayName('student', r.full_name)} className="ml-1" />}</span>
            <span className="block text-xs text-fg-muted">{r.sub}</span>
          </span>
        </span>
      ),
    },
    {
      key: 'complete',
      header: 'Details',
      sortValue: (r) => r.filled / r.total,
      render: (r) => (
        <span className="flex flex-wrap items-center gap-1">
          <Badge tone={r.filled === r.total ? 'success' : 'neutral'}>{r.filled}/{r.total} details</Badge>
          {r.missing_required.length > 0 && <Badge tone="danger" title={r.missing_required.map((m) => FIELD_LABELS[m]).join(', ')}>Missing required</Badge>}
        </span>
      ),
    },
  ];

  return (
    <>
      <Card className="mb-4">
        {required === null ? (
          <Skeleton />
        ) : (
          <Toggle
            checked={required}
            onChange={toggleRequired}
            label="Enable Required Details"
            description={
              required
                ? `Students need ${REQUIRED.student.map((k) => FIELD_LABELS[k]).join(', ')}; coaches need ${REQUIRED.staff.map((k) => FIELD_LABELS[k]).join(', ')}. Existing records are only checked when next edited.`
                : 'Every field is optional. Formats (e-mail, phone, date) are still checked when filled.'
            }
          />
        )}
      </Card>
      <Tabs<Tab> value={tab} onChange={(t) => setParams({ tab: t })} tabs={[{ id: 'students', label: 'Students' }, { id: 'coaches', label: 'Coaches' }]} />
      <FilterBar>
        <SearchInput value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${tab}`} />
        <label className="text-sm text-fg inline-flex items-center gap-2">
          <input type="checkbox" className="accent-[var(--cm-primary)]" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} /> Missing required details
        </label>
        {tab === 'students' && (
          <label className="text-sm text-fg inline-flex items-center gap-2">
            <input type="checkbox" className="accent-[var(--cm-primary)]" checked={past} onChange={(e) => setPast(e.target.checked)} /> Include past students
          </label>
        )}
      </FilterBar>
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {rows === null ? (
        <Card>
          <Skeleton lines={8} />
        </Card>
      ) : (
        <Table columns={columns} rows={shown} rowKey={(r) => r.id} onRowClick={setEditing} initialSort={{ key: 'name', dir: 'asc' }} empty={<Card><EmptyState title="Nobody matches" /></Card>} />
      )}
      {editing && (
        <ContactForm
          kind={tab === 'students' ? 'student' : 'staff'}
          row={editing}
          required={Boolean(required)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </>
  );
};

const Avatar: React.FC<{ url: string | null; size?: number }> = ({ url, size = 36 }) =>
  url ? (
    <img src={url} alt="" className="rounded-full object-cover bg-surface-muted shrink-0" style={{ width: size, height: size }} />
  ) : (
    <span className="rounded-full bg-surface-muted text-fg-subtle flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <User className="w-4 h-4" />
    </span>
  );

const ContactForm: React.FC<{ kind: ContactKind; row: Row; required: boolean; onClose: () => void; onSaved: () => void }> = ({ kind, row, required, onClose, onSaved }) => {
  const { handleLockError } = useLockGate();
  const r = row.raw;
  const [f, setF] = useState<Record<string, any>>(() =>
    kind === 'student'
      ? { full_name: r.full_name, date_of_birth: r.date_of_birth || '', gender: r.gender || '', email: r.email || '', parent_phone: r.parent_phone || '', student_phone: r.student_phone || '' }
      : { full_name: r.full_name, designation: r.designation || '', date_of_birth: r.date_of_birth || '', gender: r.gender || '', email: r.email || '', personal_phone: r.personal_phone || '', emergency_contacts: (r.emergency_contacts || []) as EmergencyContact[] }
  );
  const [photoPath, setPhotoPath] = useState<string | undefined>(undefined);
  const [photoPreview, setPhotoPreview] = useState<string | null>(row.photo_url);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const live = useMemo(() => (touched ? contactErrors(kind, f, required) : {}), [touched, kind, f, required]);
  const err = (k: string) => errors[k] || live[k] || null;
  const set = (k: string, v: any) => {
    setF((x) => ({ ...x, [k]: v }));
    setErrors((e) => {
      const n = { ...e };
      delete n[k];
      return n;
    });
  };
  const isReq = (k: string) => required && REQUIRED[kind].includes(k);

  const upload = async (file: File) => {
    setMsg('');
    try {
      const blob = await resizeImage(file);
      const { path, token } = await apiFetch<{ path: string; token: string }>('/api/contacts/photo-upload', { method: 'POST', body: { kind, id: row.id, content_type: 'image/jpeg' } });
      const { error } = await getSupabase()!.storage.from('people-photos').uploadToSignedUrl(path, token, blob, { contentType: 'image/jpeg' });
      if (error) throw new Error('The photo could not be uploaded.');
      setPhotoPath(path);
      setPhotoPreview(URL.createObjectURL(blob));
    } catch (e) {
      if (!handleLockError(e)) setMsg((e as Error).message);
    }
  };

  const save = async () => {
    setTouched(true);
    const local = contactErrors(kind, f, required);
    if (Object.keys(local).length) {
      setErrors(local);
      setMsg(`Please fix: ${Object.keys(local).map((k) => FIELD_LABELS[k] || k).join(', ')}.`);
      return;
    }
    setBusy(true);
    setMsg('');
    try {
      await apiFetch(`/api/contacts/${kind === 'student' ? 'students' : 'staff'}/${row.id}`, { method: 'PUT', body: { ...f, ...(photoPath !== undefined ? { photo_path: photoPath } : {}) } });
      onSaved();
    } catch (e) {
      if (handleLockError(e)) return;
      if (e instanceof ApiError && e.details && typeof e.details === 'object') {
        setErrors(e.details as Record<string, string>);
        setMsg(`${e.message} ${Object.keys(e.details).map((k) => FIELD_LABELS[k] || k).join(', ')}.`);
      } else setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // a field is checked as soon as you leave it (it used to wait for Save)
  const input = (k: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} htmlFor={`cf-${k}`} required={isReq(k)} error={err(k)}>
      <Input id={`cf-${k}`} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} onBlur={() => setTouched(true)} invalid={Boolean(err(k))} {...props} />
      {k === 'email' && !err(k) && emailSuggestion(f.email) && (
        <p className="mt-1 text-xs text-warning-800">
          Did you mean <span className="font-medium">{emailSuggestion(f.email)}</span>?{' '}
          <button type="button" className="underline font-medium" onClick={() => set('email', emailSuggestion(f.email))}>Use it</button>
        </p>
      )}
    </Field>
  );

  return (
    <Drawer
      open
      onClose={onClose}
      title={row.full_name}
      description={kind === 'student' ? 'Student contact details' : 'Coach contact details'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-4">
          <Avatar url={photoPreview} size={72} />
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file); }} />
          <div className="space-y-1">
            <Button size="sm" icon={<Camera className="w-4 h-4" />} onClick={() => fileRef.current?.click()}>
              {photoPreview ? 'Change photo' : 'Add photo'}
            </Button>
            {photoPreview && (
              <Button size="sm" variant="ghost" onClick={() => { setPhotoPath(''); setPhotoPreview(null); }}>
                Remove
              </Button>
            )}
            <p className="text-xs text-fg-muted">JPG, PNG or WebP, up to 5 MB (resized to 800 px).</p>
          </div>
        </div>
        {input('full_name', kind === 'student' ? 'Student name' : 'Coach name', { placeholder: kind === 'student' ? 'Enter student name' : 'Enter coach name' })}
        {kind === 'staff' && input('designation', 'Designation', { placeholder: 'Enter designation, e.g. Senior Coach' })}
        {input('date_of_birth', 'Date of birth', { type: 'date', placeholder: 'Enter date of birth' })}
        <Field label="Gender" htmlFor="cf-gender" hint="Optional." error={err('gender')}>
          <Select id="cf-gender" value={f.gender || ''} onChange={(e) => set('gender', e.target.value)} invalid={Boolean(err('gender'))}>
            <option value="">Not given</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
          </Select>
        </Field>
        {input('email', 'E-mail', { type: 'email', placeholder: 'Enter e-mail address' })}
        {kind === 'student' ? (
          <>
            {input('parent_phone', "Parent's phone number", { type: 'tel', placeholder: "Enter parent's phone number" })}
            {input('student_phone', "Student's phone number", { type: 'tel', placeholder: "Enter student's phone number" })}
          </>
        ) : (
          <>
            {input('personal_phone', 'Personal phone number', { type: 'tel', placeholder: 'Enter personal phone number' })}
            <EmergencyList value={f.emergency_contacts} onChange={(v) => set('emergency_contacts', v)} error={err('emergency_contacts')} />
          </>
        )}
        {msg && <Alert tone="danger">{msg}</Alert>}
      </div>
    </Drawer>
  );
};

const EmergencyList: React.FC<{ value: EmergencyContact[]; onChange: (v: EmergencyContact[]) => void; error: string | null }> = ({ value, onChange, error }) => (
  <div>
    <div className="text-xs font-medium text-fg mb-1">Emergency contacts (family / friends)</div>
    <ul className="space-y-2">
      {value.map((c, i) => (
        <li key={i} className="grid grid-cols-[1fr_7rem_1fr_auto] gap-2 items-center">
          <Input placeholder="Enter name" value={c.name} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label={`Emergency contact ${i + 1} name`} />
          <Input placeholder="Relation" value={c.relation} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, relation: e.target.value } : x)))} aria-label={`Emergency contact ${i + 1} relation`} />
          <Input type="tel" placeholder="Enter phone number" value={c.phone} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))} aria-label={`Emergency contact ${i + 1} phone`} />
          <Button size="icon" variant="ghost" aria-label="Remove" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            <Trash2 className="w-4 h-4" />
          </Button>
        </li>
      ))}
    </ul>
    {value.length < 5 && (
      <Button size="sm" className="mt-2" icon={<Plus className="w-4 h-4" />} onClick={() => onChange([...value, { name: '', relation: '', phone: '' }])}>
        Add emergency contact
      </Button>
    )}
    {error && <p className="text-xs text-danger-700 mt-1">{error}</p>}
  </div>
);
