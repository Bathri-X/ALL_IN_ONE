/**
 * The coach-workspace screens moved into the Clevermate shell, behaviour unchanged (ROADMAP Phase 0.4).
 * Each one is the single implementation of its feature: Students, Curriculum, Class Reports, Workspace,
 * and account management (Coaches) are not duplicated anywhere else.
 */
import { CoachRules } from '../features/coaches/CoachRules';
import React, { useState } from 'react';
import { useAuth, useProfile } from '../app/AuthContext';
import { Workspace } from '../components/Workspace';
import { StudentsPage } from '../components/students/StudentsPage';
import { CurriculumPage } from '../components/curriculum/CurriculumPage';
import { WeeklyReportsPage } from '../components/reports/WeeklyReportsPage';
import { AdminDashboard } from '../components/admin/AdminDashboard';
import { SupabaseSetupModal } from '../components/SupabaseSetupModal';
import { SchedulerCoachLinks } from '../features/coaches/SchedulerCoachLinks';

export const WorkspaceRoute: React.FC = () => {
  const { coachProfile, settings, reloadProfile } = useAuth();
  const profile = useProfile();
  const [statusOpen, setStatusOpen] = useState(false);
  return (
    <div className="-mx-4 sm:-mx-6 -my-5">
      <Workspace
        key={profile.id}
        profile={profile}
        coachProfile={coachProfile}
        onProfileChanged={reloadProfile}
        settings={settings}
        onOpenStatus={() => setStatusOpen(true)}
      />
      <SupabaseSetupModal isOpen={statusOpen} onClose={() => setStatusOpen(false)} />
    </div>
  );
};

export const StudentsRoute: React.FC = () => {
  const profile = useProfile();
  return (
    <div className="-mx-4 sm:-mx-6 -my-5">
      <StudentsPage key={profile.id} profile={profile} />
    </div>
  );
};

export const CurriculumRoute: React.FC = () => {
  const profile = useProfile();
  return (
    <div className="-mx-4 sm:-mx-6 -my-5">
      <CurriculumPage key={profile.id} profile={profile} />
    </div>
  );
};

export const ClassReportsRoute: React.FC = () => {
  const profile = useProfile();
  return (
    <div className="-mx-4 sm:-mx-6 -my-5">
      <WeeklyReportsPage key={profile.id} profile={profile} />
    </div>
  );
};

/** Coaches page: one coach list = the accounts (profiles) list. */
export const CoachesRoute: React.FC = () => {
  const { settings, reloadSettings, reloadProfile } = useAuth();
  const profile = useProfile();
  return (
    <div className="-mx-4 sm:-mx-6 -my-5">
      <AdminDashboard
        profile={profile}
        settings={settings}
        onSettingsChanged={reloadSettings}
        onMyCoachProfileChanged={reloadProfile}
        visibleTabs={['coaches', 'admins', 'overview', 'classes', 'archive']}
        initialTab="coaches"
        title="Coaches"
        description="Coach and admin accounts: create, reset passwords, activate / deactivate, coach role, availability and classes."
      />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 pb-6">
        <CoachRules />
      </div>
    </div>
  );
};
