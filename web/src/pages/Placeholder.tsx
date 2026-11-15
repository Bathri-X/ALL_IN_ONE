import React from 'react';
import { Construction } from 'lucide-react';
import { Card, EmptyState, PageHeader } from '../components/ui';

/** Temporary page for modules that are not built yet (see docs/ROADMAP.md / docs/PROGRESS.md). */
export const PlaceholderPage: React.FC<{ title: string; description: string; phase: string; children?: React.ReactNode }> = ({ title, description, phase, children }) => (
  <>
    <PageHeader title={title} description={description} />
    <Card>
      <EmptyState icon={<Construction className="w-5 h-5" />} title="Coming soon" message={`This module is scheduled for ${phase}. The navigation, permissions and data model are already in place.`} />
      {children}
    </Card>
  </>
);
