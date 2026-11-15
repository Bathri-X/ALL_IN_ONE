import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, LogOut } from 'lucide-react';
import { COACH_MORE } from '../../app/nav';
import { useAuth } from '../../app/AuthContext';
import { Button, Card, PageHeader } from '../../components/ui';

export const MorePage: React.FC = () => {
  const { signOut } = useAuth();
  return (
    <>
      <PageHeader title="More" />
      <Card padded={false}>
        <ul className="divide-y divide-border">
          {COACH_MORE.map((m) => (
            <li key={m.path}>
              <Link to={m.path} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-muted">
                <m.icon className="w-5 h-5 text-fg-muted" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-fg">{m.label}</span>
                  <span className="block text-xs text-fg-muted">{m.description}</span>
                </span>
                <ChevronRight className="w-4 h-4 text-fg-subtle" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
      <div className="mt-4">
        <Button icon={<LogOut className="w-4 h-4" />} onClick={() => signOut()}>
          Sign out
        </Button>
      </div>
    </>
  );
};
