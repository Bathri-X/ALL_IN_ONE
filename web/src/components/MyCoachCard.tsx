/**
 * "My Coach Profile" for My Workspace: the signed-in user's own coaching information.
 * Works for pure coaches and for Admins / Super Admins who also have the COACH role.
 * Everything here is filtered to the signed-in user's own id (their classes are already
 * loaded by the workspace, and the database only returns their own rows).
 */
import React, { useMemo, useState } from 'react';
import { GraduationCap, Edit3, Save, X, CalendarClock, Users, History } from 'lucide-react';
import { Batch, CoachProfile, UserProfile, rolesLabel } from '../types';
import { getTodayString, sortBatchesByTime } from '../lib/dateUtils';
import { updateMyProfile } from '../lib/coaches';
import { Link } from 'react-router-dom';

const input =
  'w-full rounded-md bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white';

interface MyCoachCardProps {
  profile: UserProfile;
  coachProfile: CoachProfile | null;
  batches: Batch[];
  onSaved: () => void;
  onSelectDate: (date: string) => void;
}

export const MyCoachCard: React.FC<MyCoachCardProps> = ({ profile, coachProfile, batches, onSaved, onSelectDate }) => {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ availability: '', phone: '', contact_email: '', specialization: '', experience: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const today = getTodayString();

  const upcoming = useMemo(() => {
    const future = batches.filter((b) => b.work_date >= today && b.class_status !== 'cancelled');
    const days = [...new Set(future.map((b) => b.work_date))].sort().slice(0, 7);
    return days.map((d) => ({ date: d, classes: sortBatchesByTime(future.filter((b) => b.work_date === d)) }));
  }, [batches, today]);

  // "Students / batches" are the class names this coach teaches (taken from their own classes).
  const students = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of batches) counts.set(b.class_name, (counts.get(b.class_name) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  }, [batches]);

  const history = useMemo(() => {
    const past = batches.filter((b) => b.work_date < today);
    return {
      total: past.length,
      completed: past.filter((b) => b.class_status === 'completed').length,
      cancelled: past.filter((b) => b.class_status === 'cancelled').length,
    };
  }, [batches, today]);

  const startEdit = () => {
    setForm({
      availability: profile.availability || '',
      phone: profile.phone || '',
      contact_email: profile.contact_email || '',
      specialization: coachProfile?.specialization || '',
      experience: coachProfile?.experience || '',
    });
    setError('');
    setEditing(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { specialization, experience, ...contact } = form;
      await updateMyProfile(coachProfile ? form : contact);
      setEditing(false);
      onSaved();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const status = coachProfile?.coach_status;

  return (
    <div id="my-coach-card" className="bg-white border border-slate-200 p-5 rounded-lg shadow-2xs space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <GraduationCap className="w-4 h-4 text-blue-600" />
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">My Coach Profile</div>
            <div className="text-[0.6875rem] text-slate-500">{rolesLabel(profile.role, coachProfile?.coach_status === 'active')}</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {status && (
            <span
              id="my-coach-status"
              className={`px-1.5 py-0.5 rounded border text-[0.625rem] font-bold uppercase ${
                status === 'active' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'
              }`}
            >
              Coach {status}
            </span>
          )}
          {!editing && (
            <button id="my-coach-edit" onClick={startEdit} className="p-1 rounded text-blue-600 hover:bg-blue-50" title="Edit my profile">
              <Edit3 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {!coachProfile && (
        <p className="text-xs text-slate-600 p-2.5 rounded bg-slate-50 border border-slate-200">
          You don’t have the Coach role yet. An Admin can add it from <b>Admin Dashboard → Admins → Add Coach role</b>.
        </p>
      )}

      {editing ? (
        <form onSubmit={save} className="space-y-2 text-xs">
          {error && <div className="p-2 rounded bg-red-50 border border-red-200 text-red-700">{error}</div>}
          {coachProfile && (
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-0.5"><span className="font-semibold text-slate-600">Specialisation</span>
                <input id="my-coach-specialization" value={form.specialization} onChange={set('specialization')} maxLength={200} className={input} placeholder="e.g. Openings, Endgames" />
              </label>
              <label className="space-y-0.5"><span className="font-semibold text-slate-600">Experience</span>
                <input id="my-coach-experience" value={form.experience} onChange={set('experience')} maxLength={300} className={input} placeholder="e.g. 6 years, FIDE 1850" />
              </label>
            </div>
          )}
          <label className="block space-y-0.5"><span className="font-semibold text-slate-600">Note about my availability</span>
            <input id="my-coach-availability" value={form.availability} onChange={set('availability')} maxLength={1000} className={input} placeholder="Enter a note (optional)" />
          </label>
          {coachProfile && (
            <p className="text-[0.6875rem] text-slate-500">
              The hours the scheduler uses are set on <Link to="/more/profile" className="underline">Profile → My teaching hours</Link>.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-0.5"><span className="font-semibold text-slate-600">Phone</span>
              <input value={form.phone} onChange={set('phone')} maxLength={32} className={input} />
            </label>
            <label className="space-y-0.5"><span className="font-semibold text-slate-600">Email</span>
              <input type="email" value={form.contact_email} onChange={set('contact_email')} maxLength={254} className={input} />
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setEditing(false)} className="px-3 py-1.5 rounded bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700 inline-flex items-center gap-1"><X className="w-3.5 h-3.5" /> Cancel</button>
            <button id="my-coach-save" type="submit" disabled={busy} className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1"><Save className="w-3.5 h-3.5" /> {busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      ) : (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
          <dt className="text-slate-500">Coach ID</dt><dd className="font-mono font-semibold text-slate-800">{profile.username}</dd>
          {coachProfile && (<><dt className="text-slate-500">Specialisation</dt><dd className="text-slate-800">{coachProfile.specialization || '—'}</dd></>)}
          {coachProfile && (<><dt className="text-slate-500">Experience</dt><dd className="text-slate-800">{coachProfile.experience || '—'}</dd></>)}
          <dt className="text-slate-500">Availability note</dt><dd id="my-coach-availability-text" className="text-slate-800">{profile.availability || '—'}</dd>
          <dt className="text-slate-500">Phone</dt><dd className="text-slate-800">{profile.phone || '—'}</dd>
          <dt className="text-slate-500">Email</dt><dd className="text-slate-800 break-all">{profile.contact_email || '—'}</dd>
          {coachProfile && (<><dt className="text-slate-500">Coach since</dt><dd className="text-slate-800">{new Date(coachProfile.created_at).toLocaleDateString()}</dd></>)}
        </dl>
      )}

      <div>
        <div className="flex items-center gap-1.5 text-[0.6875rem] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
          <CalendarClock className="w-3.5 h-3.5 text-purple-600" /> Upcoming classes · coaching schedule
        </div>
        {upcoming.length === 0 ? (
          <p id="my-upcoming-empty" className="text-xs text-slate-500">No upcoming classes.</p>
        ) : (
          <ul id="my-upcoming" className="space-y-1.5 text-xs">
            {upcoming.map((d) => (
              <li key={d.date}>
                <button onClick={() => onSelectDate(d.date)} className="font-mono font-semibold text-blue-700 hover:underline">
                  {d.date === today ? 'Today' : d.date}
                </button>
                <span className="text-slate-500"> · {d.classes.length} class{d.classes.length === 1 ? '' : 'es'}</span>
                <div className="text-slate-600 truncate">
                  {d.classes.map((b) => `${b.start_time} ${b.class_name}`).join(' • ')}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-[0.6875rem] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
            <Users className="w-3.5 h-3.5 text-amber-600" /> My students / batches
          </div>
          {students.length === 0 ? (
            <p className="text-xs text-slate-500">None yet.</p>
          ) : (
            <ul className="text-xs text-slate-700 space-y-0.5">
              {students.map(([name, n]) => (
                <li key={name} className="flex justify-between gap-2"><span className="truncate">{name}</span><span className="text-slate-400">{n}</span></li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <div className="flex items-center gap-1.5 text-[0.6875rem] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
            <History className="w-3.5 h-3.5 text-slate-600" /> Class history
          </div>
          <ul className="text-xs text-slate-700 space-y-0.5">
            <li className="flex justify-between"><span>Past classes</span><b>{history.total}</b></li>
            <li className="flex justify-between"><span>Completed</span><b>{history.completed}</b></li>
            <li className="flex justify-between"><span>Cancelled</span><b>{history.cancelled}</b></li>
            <li className="flex justify-between"><span>All my classes</span><b>{batches.length}</b></li>
          </ul>
        </div>
      </div>
    </div>
  );
};
