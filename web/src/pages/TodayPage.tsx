import React from 'react';
import { useAuth } from '../app/AuthContext';
import { CoachToday } from '../features/today/CoachToday';
import { StaffToday } from '../features/today/StaffToday';

/** Landing page: what needs doing now (coach: my classes; staff: the Command Center). */
export const TodayPage: React.FC = () => {
  const { isStaff } = useAuth();
  return isStaff ? <StaffToday /> : <CoachToday />;
};
