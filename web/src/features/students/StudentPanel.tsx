/**
 * Group I, I3b — click any student's name, anywhere in the app, and the same academic profile opens as a right-side
 * panel (08 §2 P1), with "Open full page" leading to the existing Student Profile page (no new page). One provider in
 * the app shell. A student is named by record id or by Student ID (the schedule screens only know the Student ID):
 *   <StudentName id|code>     the clickable name
 *   <StudentNames people>     a comma-separated list of clickable names
 *   <StudentProfileButton>    a small icon beside a name whose click already does something else (pick, edit, history)
 *   useStudentPanel().open()  from code
 * Coaches see the academic sections only (the database answer has nothing else); Admins keep every tab on the full page.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ExternalLink, IdCard } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Alert, Card, Drawer, Skeleton } from '../../components/ui';
import { cx } from '../../components/ui/cx';
import { AcademicProfileView } from './AcademicProfileView';
import { resolveStudentId } from './studentRef';

interface PanelCtx { open: (student: string) => void; close: () => void }
const Ctx = createContext<PanelCtx | null>(null);

export const StudentPanelProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ref, setRef] = useState<string | null>(null);
  const close = useCallback(() => setRef(null), []);
  const value = useMemo(() => ({ open: setRef, close }), [close]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {ref && <PanelDrawer key={ref} student={ref} onClose={close} />}
    </Ctx.Provider>
  );
};

/** The drawer sits after the page in the DOM, so it also opens on top of a dialog that shows student names. */
const PanelDrawer: React.FC<{ student: string; onClose: () => void }> = ({ student, onClose }) => {
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    resolveStudentId(student)
      .then((x) => alive && (x ? setId(x) : setError(`No student with the ID ${student}.`)))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [student]);
  return (
    <Drawer
      open
      onClose={onClose}
      size="lg"
      title="Student profile"
      description={id ? (
        // The "progress" tab is the academic profile on the Admins' page; coaches have only the academic page
        <Link to={`/students/${id}/progress`} onClick={onClose} className="inline-flex items-center gap-1 text-primary-700 underline">
          Open full page <ExternalLink className="w-3 h-3" />
        </Link>
      ) : undefined}
    >
      {error ? <Alert tone="danger">{error}</Alert> : id ? <AcademicProfileView studentId={id} compact /> : <Card><Skeleton lines={5} /></Card>}
    </Drawer>
  );
};

export function useStudentPanel(): PanelCtx {
  const v = useContext(Ctx);
  return v || { open: () => undefined, close: () => undefined };
}

interface StudentRef { id?: string | null; code?: string | null }

/**
 * A student's name that opens the profile panel. Falls back to plain text without an id or Student ID. A span with the
 * button role (not a <button>), so it wraps inside sentences and lists and can be dragged with the card around it.
 */
export const StudentName: React.FC<StudentRef & { className?: string; children: React.ReactNode }> = ({ id, code, className, children }) => {
  const { open } = useStudentPanel();
  const student = id || code;
  if (!student) return <span className={className}>{children}</span>;
  const go = (e: React.SyntheticEvent) => {
    // The name opens the profile; the row, card or label around it keeps its own click for everywhere else
    e.preventDefault();
    e.stopPropagation();
    open(student);
  };
  return (
    <span
      role="button"
      tabIndex={0}
      data-student-name-link={student}
      onClick={go}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') go(e);
      }}
      className={cx('hover:underline focus-visible:underline cursor-pointer', className)}
      title="Open the student's profile"
    >
      {children}
    </span>
  );
};

/** "Aaa, Bbb (C), Ccc" with every name clickable. */
export const StudentNames: React.FC<{ people: (StudentRef & { label: React.ReactNode; after?: React.ReactNode })[]; empty?: React.ReactNode }> = ({ people, empty = null }) => (
  <>
    {people.length === 0
      ? empty
      : people.map((p, i) => (
          <React.Fragment key={`${p.id || p.code || ''}-${i}`}>
            {i ? ', ' : ''}
            <StudentName id={p.id} code={p.code}>{p.label}</StudentName>
            {p.after}
          </React.Fragment>
        ))}
  </>
);

export const StudentProfileButton: React.FC<StudentRef & { name: string; className?: string }> = ({ id, code, name, className }) => {
  const { open } = useStudentPanel();
  const student = id || code;
  if (!student) return null;
  return (
    <button
      type="button"
      data-student-name-link={student}
      aria-label={`Open ${name}'s profile`}
      title="Open the student's profile"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        open(student);
      }}
      className={cx('inline-flex shrink-0 align-middle p-0.5 rounded text-fg-muted hover:text-primary-700 hover:bg-surface-muted cursor-pointer', className)}
    >
      <IdCard className="w-3.5 h-3.5" />
    </button>
  );
};
