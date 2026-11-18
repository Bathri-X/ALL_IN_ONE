import React from 'react';
import { Database, LogOut, User as UserIcon, KeyRound, LayoutDashboard, BookOpen, Users, Layers, ClipboardList } from 'lucide-react';
import { WeekdayThemeConfig, UserProfile, CoachProfile, isStaffRole, rolesLabel } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

export type AppView = 'workspace' | 'admin' | 'students' | 'curriculum' | 'reports';

interface NavbarProps {
  theme?: WeekdayThemeConfig;
  profile: UserProfile;
  coachProfile?: CoachProfile | null;
  view: AppView;
  onSwitchView: (view: AppView) => void;
  onOpenStatus: () => void;
  onChangePassword: () => void;
  onSignOut: () => void;
  onGoToToday: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  theme,
  profile,
  coachProfile,
  view,
  onSwitchView,
  onOpenStatus,
  onChangePassword,
  onSignOut,
  onGoToToday,
}) => {
  const staff = isStaffRole(profile.role);
  const roles = rolesLabel(profile.role, coachProfile?.coach_status === 'active');

  return (
    <header
      id="app-navbar"
      className="w-full border-b border-slate-800/90 bg-slate-950 text-slate-200 transition-colors shadow-xs"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        {/* Brand & Theme badge */}
        <div className="flex items-center gap-3">
          <button
            onClick={onGoToToday}
            className="flex items-center gap-2 text-left group cursor-pointer"
            title="Go to Today"
          >
            <span className="text-xl">♟️</span>
            <span className="font-extrabold tracking-wider text-white uppercase text-xs sm:text-sm">
              CLEVERMATE
            </span>
          </button>
          {theme && view === 'workspace' && (
            <span className="hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-300 border border-slate-700">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: theme.accentColor }} />
              <span>{theme.name} Theme ({theme.colorName})</span>
            </span>
          )}
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md bg-slate-900 p-0.5 border border-slate-800">
              {staff && (
              <button
                id="nav-admin-view-btn"
                title="Admin Dashboard"
                onClick={() => onSwitchView('admin')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  view === 'admin' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <LayoutDashboard className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Admin Dashboard</span>
              </button>
              )}
              <button
                id="nav-workspace-view-btn"
                title="My Workspace"
                onClick={() => onSwitchView('workspace')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  view === 'workspace' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">My Workspace</span>
              </button>
              <button
                id="nav-students-view-btn"
                onClick={() => onSwitchView('students')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  view === 'students' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
                title="Students"
              >
                <Users className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Students</span>
              </button>
              <button
                id="nav-curriculum-view-btn"
                onClick={() => onSwitchView('curriculum')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  view === 'curriculum' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
                title="General Curriculum"
              >
                <Layers className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Curriculum</span>
              </button>
              <button
                id="nav-reports-view-btn"
                onClick={() => onSwitchView('reports')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  view === 'reports' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
                title="Weekly Class Reports"
              >
                <ClipboardList className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Weekly Reports</span>
              </button>
          </div>

          <PWAInstallButton />

          <button
            id="supabase-setup-btn"
            onClick={onOpenStatus}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-semibold border transition-colors cursor-pointer border-emerald-500/40 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-900/50"
            title="Database connection status"
          >
            <Database className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden lg:inline">Cloud Sync</span>
          </button>

          <div
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-900 border border-slate-800 text-xs text-slate-300"
            title={`${profile.full_name} (${roles})`}
          >
            <UserIcon className="w-3.5 h-3.5 text-emerald-400" />
            <span id="nav-username" className="max-w-[120px] truncate font-medium">{profile.username}</span>
            <span id="nav-roles" className="px-1.5 rounded bg-slate-800 text-[10px] text-slate-400 font-bold uppercase whitespace-nowrap">
              {roles}
            </span>
          </div>
          <button
            id="change-password-btn"
            onClick={onChangePassword}
            className="p-1.5 rounded border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
            title="Change password"
          >
            <KeyRound className="w-3.5 h-3.5" />
          </button>
          <button
            id="sign-out-btn"
            onClick={onSignOut}
            className="p-1.5 rounded border border-slate-800 bg-slate-900 hover:bg-red-950/40 hover:border-red-800/50 text-slate-400 hover:text-red-300 transition-colors cursor-pointer"
            title="Sign out"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
