/**
 * Group I, I3b — click any student's name, anywhere in the app, and the same academic profile opens as a right-side
 * panel (08 §2 P1), with "Open full page" leading to the existing Student Profile page (no new page). One provider in
 * the app shell; `StudentName` is the clickable name; `useStudentPanel().open(id)` opens it from code.
 * Coaches see the academic sections only (the database answer has nothing else); Admins keep every tab on the full page.
 */
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Drawer } from '../../components/ui';
import { cx } from '../../components/ui/cx';
import { AcademicProfileView } from './AcademicProfileView';

interface PanelCtx { open: (studentId: string) => void; close: () => void }
const Ctx = createContext<PanelCtx | null>(null);

export const StudentPanelProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [id, setId] = useState<string | null>(null);
  const close = useCallback(() => setId(null), []);
  const value = useMemo(() => ({ open: setId, close }), [close]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <Drawer
        open={Boolean(id)}
        onClose={close}
        size="lg"
        title="Student profile"
        description={id ? (
          <Link to={`/students/${id}`} onClick={close} className="inline-flex items-center gap-1 text-primary-700 underline">
            Open full page <ExternalLink className="w-3 h-3" />
          </Link>
        ) : undefined}
      >
        {id && <AcademicProfileView studentId={id} compact />}
      </Drawer>
    </Ctx.Provider>
  );
};

export function useStudentPanel(): PanelCtx {
  const v = useContext(Ctx);
  return v || { open: () => undefined, close: () => undefined };
}

/** A student's name that opens the profile panel. Falls back to plain text without an id. */
export const StudentName: React.FC<{ id?: string | null; className?: string; children: React.ReactNode }> = ({ id, className, children }) => {
  const { open } = useStudentPanel();
  if (!id) return <span className={className}>{children}</span>;
  return (
    <button
      type="button"
      data-student-name-link={id}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(id); }}
      className={cx('text-left hover:underline focus-visible:underline cursor-pointer bg-transparent p-0 font-inherit text-inherit', className)}
      title="Open the student's profile"
    >
      {children}
    </button>
  );
};
