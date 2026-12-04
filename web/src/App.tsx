import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './app/AuthContext';
import { AppShell } from './app/AppShell';
import { NotFoundPage, RequireApprover, RequireCoachRole, RequireStaff, RequireSuperAdmin } from './app/guards';
import { isSupabaseConfigured } from './lib/supabase';
import { LoginScreen, ChangePasswordScreen, MessageScreen } from './components/LoginScreen';
import { ClassReportsRoute, CoachesRoute, CurriculumRoute, StudentsRoute, WorkspaceRoute } from './pages/managerPages';
import { TodayPage } from './pages/TodayPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { SchedulePage } from './pages/SchedulePage';
import { MessagesPage } from './pages/MessagesPage';
import { StudentProfileRoute } from './pages/CoachStudentPage';
import { AttendancePage } from './pages/AttendancePage';
import { FeesPage } from './pages/FeesPage';
import { AchievementsPage } from './pages/AchievementsPage';
import { ContactsPage } from './pages/ContactsPage';
import { AuditPage } from './pages/AuditPage';
import { SettingsPage } from './pages/SettingsPage';
import { MyStudentsPage } from './pages/coach/MyStudentsPage';
import { MorePage } from './pages/coach/MorePage';
import { MyRequestsPage } from './pages/coach/MyRequestsPage';
import { MySchedulePage } from './pages/coach/MySchedulePage';
import { ProfilePage } from './pages/coach/ProfilePage';
import { OwnerPinResetPage, PinResetPage, VerifyEmailPage } from './pages/PinResetPage';
import { MonthEndPage } from './pages/MonthEndPage';
import { BatchesPage } from './pages/BatchesPage';

export default function App() {
  if (!isSupabaseConfigured()) {
    return (
      <MessageScreen
        title="Not connected"
        message="Clevermate is not connected to its database yet. The administrator must set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the server environment."
      />
    );
  }
  return (
    <BrowserRouter>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </BrowserRouter>
  );
}

const AuthGate: React.FC = () => {
  const { authUserId, checkingSession, loadingProfile, profile, profileError, signOut, reloadProfile, loginNotice } = useAuth();

  if (checkingSession || (authUserId && loadingProfile && !profile)) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-primary animate-spin" />
      </div>
    );
  }
  if (!authUserId) return <LoginScreen notice={loginNotice} />;
  if (profileError) return <MessageScreen title="Could not load your account" message={profileError} onSignOut={() => signOut()} />;
  if (!profile || profile.account_status !== 'active') {
    return <MessageScreen title="No access" message="This account is inactive or has not been set up by an Admin. Please contact your Admin." onSignOut={() => signOut()} />;
  }
  if (profile.must_change_password) {
    return (
      <ChangePasswordScreen
        username={profile.username}
        forced
        onDone={() => reloadProfile()}
        onCancel={() => undefined}
        onSignOut={(notice) => signOut(notice)}
      />
    );
  }
  return <AppRoutes />;
};

const PasswordRoute: React.FC = () => {
  const { profile, reloadProfile, signOut } = useAuth();
  const navigate = useNavigate();
  return (
    <ChangePasswordScreen
      username={profile!.username}
      forced={false}
      onDone={() => {
        reloadProfile();
        navigate(-1);
      }}
      onCancel={() => navigate(-1)}
      onSignOut={(notice) => signOut(notice)}
    />
  );
};

const AppRoutes: React.FC = () => (
  <Routes>
    <Route path="/account/password" element={<PasswordRoute />} />
    <Route element={<AppShell />}>
      <Route index element={<Navigate to="/today" replace />} />
      <Route path="/today" element={<TodayPage />} />
      <Route path="/workspace" element={<RequireCoachRole><WorkspaceRoute /></RequireCoachRole>} />
      <Route path="/curriculum" element={<CurriculumRoute />} />
      <Route path="/class-reports" element={<ClassReportsRoute />} />

      {/* Staff only — these routes do not exist for coaches (the API refuses them too). */}
      <Route path="/approvals" element={<RequireApprover><ApprovalsPage /></RequireApprover>} />
      <Route path="/schedule" element={<RequireStaff><SchedulePage /></RequireStaff>} />
      <Route path="/schedule/:tab" element={<RequireStaff><SchedulePage /></RequireStaff>} />
      <Route path="/messages" element={<RequireStaff><MessagesPage /></RequireStaff>} />
      {/* Coaches get the view-only list back (owner Q22): no contacts, fees or records */}
      <Route path="/students" element={<StudentsRoute />} />
      {/* Group I, I3b: coaches get the academic profile (view only); Admins keep the full 360° page */}
      <Route path="/students/:id" element={<StudentProfileRoute />} />
      <Route path="/students/:id/:tab" element={<StudentProfileRoute />} />
      <Route path="/coaches" element={<RequireStaff><CoachesRoute /></RequireStaff>} />
      <Route path="/batches" element={<RequireStaff><BatchesPage /></RequireStaff>} />
      <Route path="/attendance" element={<RequireStaff><AttendancePage /></RequireStaff>} />
      <Route path="/fees" element={<RequireStaff><FeesPage /></RequireStaff>} />
      <Route path="/achievements" element={<RequireStaff><AchievementsPage /></RequireStaff>} />
      <Route path="/contacts" element={<RequireStaff><ContactsPage /></RequireStaff>} />
      <Route path="/audit" element={<RequireStaff><AuditPage /></RequireStaff>} />
      <Route path="/settings" element={<RequireStaff><SettingsPage /></RequireStaff>} />
      <Route path="/settings/:tab" element={<RequireStaff><SettingsPage /></RequireStaff>} />
      <Route path="/month-end" element={<RequireStaff><MonthEndPage /></RequireStaff>} />
      <Route path="/security/reset-pin" element={<RequireSuperAdmin><PinResetPage /></RequireSuperAdmin>} />
      <Route path="/security/verify-email" element={<RequireSuperAdmin><VerifyEmailPage /></RequireSuperAdmin>} />
      <Route path="/security/reset-owner-pin" element={<RequireSuperAdmin><OwnerPinResetPage /></RequireSuperAdmin>} />

      {/* Coach pages (an Admin needs the Coach role for them; the API also scopes every answer to the signed-in coach) */}
      <Route path="/my-students" element={<RequireCoachRole><MyStudentsPage /></RequireCoachRole>} />
      <Route path="/more" element={<MorePage />} />
      <Route path="/more/requests" element={<RequireCoachRole><MyRequestsPage /></RequireCoachRole>} />
      <Route path="/more/schedule" element={<RequireCoachRole><MySchedulePage /></RequireCoachRole>} />
      <Route path="/more/profile" element={<ProfilePage />} />

      <Route path="*" element={<NotFoundPage />} />
    </Route>
  </Routes>
);
