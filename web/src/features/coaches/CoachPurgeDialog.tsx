import React, { useEffect, useState } from 'react';
import { Alert, Spinner, StrictConfirm } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { invalidateShared } from '../../lib/sharedCache';
import { refreshLiveVersion } from '../../lib/useLiveVersion';
import { refreshNavCounts } from '../../app/useNavCounts';

interface Preview {
  name: string;
  username: string;
  students: number;
  classes: number;
  class_reports: number;
  attendance: number;
  other_students_attendance: number;
}

/**
 * Delete a coach permanently (owner 2026-12-04): the login and password, their students and every record linked to them.
 * Shows what will go first (server preview), then asks for the coach's login ID. Super Admin + Settings PIN (server).
 */
export const CoachPurgeDialog: React.FC<{
  coach: { id: string; full_name: string; username: string } | null;
  onClose: () => void;
  onDone: (message: string) => void;
}> = ({ coach, onClose, onDone }) => {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPreview(null);
    setError('');
    if (!coach) return;
    apiFetch<Preview>(`/api/admin/coaches/${coach.id}/purge-preview`)
      .then(setPreview)
      .catch((e) => setError(e.message));
  }, [coach]);

  const confirm = async () => {
    if (!coach) return;
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch<{ students: number; classes: number; login_removed: boolean }>(`/api/admin/coaches/${coach.id}/purge`, {
        method: 'POST',
        body: { confirm: coach.username },
      });
      invalidateShared();
      refreshLiveVersion();
      refreshNavCounts();
      onDone(
        `${coach.full_name} was deleted permanently with ${r.students} student${r.students === 1 ? '' : 's'} and ${r.classes} class${r.classes === 1 ? '' : 'es'}.` +
          (r.login_removed ? '' : ' The sign-in could not be removed right now — tell the developer.')
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  return (
    <StrictConfirm
      open={Boolean(coach)}
      danger
      title={`Delete ${coach?.full_name || 'this coach'} permanently?`}
      word={coach?.username}
      confirmLabel="Delete permanently"
      busy={busy || (!preview && !error)}
      onClose={onClose}
      onConfirm={confirm}
      message={
        <>
          The coach's login and password stop working at once, and everything below is removed from the app for good.
          Other coaches and their students are not touched. Type the login ID <b>{coach?.username}</b> to confirm.
        </>
      }
    >
      {!preview && !error && (
        <div className="mt-3 flex items-center gap-2 text-sm text-fg-muted">
          <Spinner /> Counting what will be removed…
        </div>
      )}
      {preview && (
        <ul className="mt-3 list-disc pl-5 text-sm text-fg space-y-0.5">
          <li>The account, coach profile, scheduling rules, contacts and syllabus</li>
          <li>{n(preview.students, 'student', 'students')} assigned to this coach, with all their records (fees, achievements, contacts, quota)</li>
          <li>{n(preview.classes, 'class', 'classes')} and {n(preview.class_reports, 'class report', 'class reports')}</li>
          <li>{n(preview.attendance, 'attendance record', 'attendance records')}</li>
          {preview.other_students_attendance > 0 && (
            <li>
              <b>{n(preview.other_students_attendance, 'attendance record', 'attendance records')}</b> of other coaches' students who
              attended this coach's classes — those students get the class back in their monthly quota
            </li>
          )}
        </ul>
      )}
      {error && <Alert tone="danger" className="mt-3">{error}</Alert>}
    </StrictConfirm>
  );
};
