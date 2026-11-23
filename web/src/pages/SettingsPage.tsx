import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Settings } from 'lucide-react';
import { useAuth } from '../app/AuthContext';
import { PageHeader, Tabs } from '../components/ui';
import { NotFoundPage } from '../app/guards';
import { AdminDashboard, SettingsView } from '../components/admin/AdminDashboard';
import { AcademySettings } from '../features/settings/AcademySettings';
import { ValidationSettings } from '../features/settings/ValidationSettings';
import { SecuritySettings } from '../features/settings/SecuritySettings';
import { ImportSettings } from '../features/settings/ImportSettings';
import { EngineSettings } from '../features/settings/EngineSettings';
import { AcademyConfigSettings } from '../features/settings/AcademyConfigSettings';
import { HolidaysPanel } from '../features/absences/HolidaysPanel';
import { LockGate } from '../features/locks/LockGate';
import { TournamentTargetsSettings } from '../features/settings/TournamentTargetsSettings';

type Tab = 'academy' | 'academy-config' | 'users' | 'holidays' | 'validation' | 'security' | 'deletion' | 'import' | 'engine';

/**
 * Settings (NAVIGATION.md #14). Security and Deletion are Super Admin only (the API enforces it too).
 * Group G: when the Settings lock is ON, the whole page — every tab — waits for the Settings PIN; with it the person
 * moves freely through Settings until the unlock session ends or they press "Lock now". Every settings API answers 423
 * on its own too.
 */
export const SettingsPage: React.FC = () => {
  const { isSuperAdmin, settings, reloadSettings, profile, reloadProfile } = useAuth();
  const { tab = 'academy' } = useParams();
  const navigate = useNavigate();
  const t = tab as Tab;
  const superOnly: Tab[] = ['security', 'deletion'];
  if (superOnly.includes(t) && !isSuperAdmin) return <NotFoundPage />;

  return (
    <>
      <PageHeader title="Settings" icon={<Settings className="w-5 h-5" />} description="Academy preferences, batch types, levels, hours and tournaments, validation, page locks, data import and scheduling rules." />
      <LockGate page="settings">
      <Tabs<Tab>
        value={t}
        onChange={(id) => navigate(`/settings/${id}`)}
        tabs={[
          { id: 'academy', label: 'Academy' },
          { id: 'academy-config', label: 'Academy Configuration' },
          { id: 'users', label: 'Users' },
          { id: 'holidays', label: 'Holidays' },
          { id: 'validation', label: 'Validation' },
          { id: 'security', label: 'Page locks & PINs', hidden: !isSuperAdmin },
          { id: 'deletion', label: 'Deletion & archive', hidden: !isSuperAdmin },
          { id: 'import', label: 'Master data import' },
          { id: 'engine', label: 'Engine rules' },
        ]}
      />
      {t === 'academy' && <div className="space-y-4"><AcademySettings /><TournamentTargetsSettings /></div>}
      {t === 'academy-config' && <AcademyConfigSettings />}
      {/* Group G: Users = the same account lists as People → Coaches (one component, not a second account system) */}
      {t === 'users' && profile && (
        <div className="-mx-4 sm:-mx-6">
          <AdminDashboard
            profile={profile}
            settings={settings}
            onSettingsChanged={reloadSettings}
            onMyCoachProfileChanged={reloadProfile}
            visibleTabs={['admins', 'coaches', 'classes']}
            initialTab="admins"
            title="Users"
            description="Accounts and their type: Coach, Admin, Admin + Coach, Super Admin, Super Admin + Coach. The owner's account (first Super Admin) is permanent."
          />
        </div>
      )}
      {t === 'holidays' && <HolidaysPanel />}
      {t === 'validation' && <ValidationSettings />}
      {t === 'security' && <SecuritySettings />}
      {t === 'deletion' && <SettingsView settings={settings} onSaved={reloadSettings} />}
      {t === 'import' && <ImportSettings />}
      {t === 'engine' && <EngineSettings />}
      </LockGate>
    </>
  );
};
