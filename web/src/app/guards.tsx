import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { EmptyState, Button } from '../components/ui';
import { Compass } from 'lucide-react';

/**
 * Route guards. These only decide what the browser renders; every API behind these pages checks the
 * role again on the server (and RLS checks it in the database), so hiding a route is never the security.
 */
export const RequireStaff: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isStaff } = useAuth();
  return isStaff ? <>{children}</> : <NotFoundPage />;
};

export const RequireSuperAdmin: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isSuperAdmin } = useAuth();
  return isSuperAdmin ? <>{children}</> : <NotFoundPage />;
};

/** Approvals: attendance approvers only (Group G). Everyone else follows their own requests in My Requests. */
export const RequireApprover: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isStaff, canApprove } = useAuth();
  return isStaff && canApprove ? (
    <>{children}</>
  ) : (
    <NotFoundPage message="Approvals are for the attendance approvers a Super Admin chose. Your own requests are in My Requests." />
  );
};

export const RequireCoachRole: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isCoach, isStaff } = useAuth();
  return isCoach || !isStaff ? <>{children}</> : <NotFoundPage message="My Workspace is for accounts with the Coach role. Ask a Super Admin to add it." />;
};

export const NotFoundPage: React.FC<{ message?: string }> = ({ message }) => (
  <EmptyState
    icon={<Compass className="w-5 h-5" />}
    title="Page not found"
    message={message || 'This page does not exist or is not available for your account.'}
    action={
      <Link to="/today">
        <Button variant="primary">Go to Today</Button>
      </Link>
    }
  />
);
