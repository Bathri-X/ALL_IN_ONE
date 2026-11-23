import React from 'react';
import { useParams } from 'react-router-dom';
import { User } from 'lucide-react';
import { Alert, PageHeader } from '../components/ui';
import { useAuth } from '../app/AuthContext';
import { AcademicProfileView } from '../features/students/AcademicProfileView';
import { StudentProfilePage } from './StudentProfilePage';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Group I, I3b: /students/:id. Admins and Super Admins get the full Student Profile page (every tab they had). Coaches
 * get the same academic sections as the right-side panel: name, level, batch, coach, usernames, FIDE, syllabus,
 * attendance by month and outside tournaments, and nothing else (no contacts, fees, notes, evidence or action buttons).
 */
export const StudentProfileRoute: React.FC = () => {
  const { isStaff } = useAuth();
  const { id = '' } = useParams();
  if (isStaff) return <StudentProfilePage />;
  if (!UUID.test(id)) return <Alert tone="danger">This student link is not valid.</Alert>;
  return (
    <>
      <PageHeader title="Student profile" icon={<User className="w-5 h-5" />} description="Level, syllabus, attendance and tournaments. View only." />
      <AcademicProfileView studentId={id} />
    </>
  );
};
