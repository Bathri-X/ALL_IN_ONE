import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Settings } from 'lucide-react';
import { useAuth } from '../app/AuthContext';
import { PageHeader, Tabs } from '../components/ui';
import { NotFoundPage } from '../app/guards';
import { SettingsView } from '../components/admin/AdminDashboard';
import { AcademySettings } from '../features/settings/AcademySettings';
import { ValidationSettings } from '../features/settings/ValidationSettings';
import { SecuritySettings } from '../features/settings/SecuritySettings';
import { ImportSettings } from '../features/settings/ImportSettings';
import { EngineSettings } from '../features/settings/EngineSettings';
import { AcademyConfigSettings } from '../features/settings/AcademyConfigSettings';
import { HolidaysPanel } from '../features/absences/HolidaysPanel';

type Tab = 'academy' | 'academy-config' | 'holidays' | 'validation' | 'security' | 'deletion' | 'import' | 'engine';

/** Settings (NAVIGATION.md #14). Security and Deletion are Super Admin only (the API enforces it too). */
export const SettingsPage: React.FC = () => {
  const { isSuperAdmin, settings, reloadSettings } = useAuth();
  const { tab = 'academy' } = useParams();
  const navigate = useNavigate();
  const t = tab as Tab;
  const superOnly: Tab[] = ['security', 'deletion'];
  if (superOnly.includes(t) && !isSuperAdmin) return <NotFoundPage />;

  return (
    <>
      <PageHeader title="Settings" icon={<Settings className="w-5 h-5" />} description="Academy preferences, batch types, levels, hours and tournaments, validation, page locks, data import and scheduling rules." />
      <Tabs<Tab>
        value={t}
        onChange={(id) => navigate(`/settings/${id}`)}
        tabs={[
          { id: 'academy', label: 'Academy' },
          { id: 'academy-config', label: 'Academy Configuration' },
          { id: 'holidays', label: 'Holidays' },
          { id: 'validation', label: 'Validation' },
          { id: 'security', label: 'Page locks & PINs', hidden: !isSuperAdmin },
          { id: 'deletion', label: 'Deletion & archive', hidden: !isSuperAdmin },
          { id: 'import', label: 'Master data import' },
          { id: 'engine', label: 'Engine rules' },
        ]}
      />
      {t === 'academy' && <AcademySettings />}
      {t === 'academy-config' && <AcademyConfigSettings />}
      {t === 'holidays' && <HolidaysPanel />}
      {t === 'validation' && <ValidationSettings />}
      {t === 'security' && <SecuritySettings />}
      {t === 'deletion' && <SettingsView settings={settings} onSaved={reloadSettings} />}
      {t === 'import' && <ImportSettings />}
      {t === 'engine' && <EngineSettings />}
    </>
  );
};
