import React from 'react';
import { Link } from 'react-router-dom';
import { CheckSquare } from 'lucide-react';
import { Button, Card, CardHeader, PageHeader } from '../../components/ui';

/** Staff Command Center — the full version arrives in Phase 8 (NAVIGATION.md → Today). */
export const StaffToday: React.FC = () => (
  <>
    <PageHeader title="Today" description="What needs you right now." />
    <Card>
      <CardHeader icon={<CheckSquare className="w-4 h-4" />} title="Approvals waiting" subtitle="Review attendance requests from coaches." />
      <Link to="/approvals">
        <Button variant="primary">Open Approvals</Button>
      </Link>
    </Card>
  </>
);
