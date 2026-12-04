import {
  Activity, BadgeIndianRupee, BookOpen, CalendarDays, CheckSquare, ClipboardList, Contact, Home, LayoutGrid,
  MessageSquare, MoreHorizontal, NotebookPen, ScrollText, Settings, Trophy, UserCog, Users, GraduationCap, Layers, CalendarCheck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** Page lock keys (features/04 B; Settings added in Group G). */
export type LockKey = 'contacts' | 'records' | 'fees' | 'settings';
export type BadgeKey = 'approvals' | 'attention';

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  /** Matches NAVIGATION.md groups for the staff sidebar. */
  group?: 'Daily' | 'People' | 'Teaching' | 'Records' | 'System';
  lock?: LockKey;
  badge?: BadgeKey;
  /** Only shown to staff accounts that also have the Coach role. */
  coachOnly?: boolean;
  superAdminOnly?: boolean;
  /** Group G: only for attendance approvers (Super Admins + the Admins a Super Admin chose). */
  approverOnly?: boolean;
  /** Group G: only for accounts that are NOT approvers (they follow their own requests instead). */
  notApprover?: boolean;
}

/** Admin / Super Admin sidebar — ordered by how often the job is done (NAVIGATION.md). */
export const STAFF_NAV: NavItem[] = [
  { path: '/today', label: 'Today', icon: Home, group: 'Daily' },
  { path: '/approvals', label: 'Approvals', icon: CheckSquare, group: 'Daily', badge: 'approvals', approverOnly: true },
  { path: '/more/requests', label: 'My requests', icon: CheckSquare, group: 'Daily', coachOnly: true, notApprover: true },
  { path: '/schedule', label: 'Schedule', icon: CalendarDays, group: 'Daily', badge: 'attention' },
  { path: '/messages', label: 'Messages', icon: MessageSquare, group: 'Daily' },
  { path: '/workspace', label: 'My workspace', icon: NotebookPen, group: 'Daily', coachOnly: true },
  { path: '/students', label: 'Students', icon: Users, group: 'People' },
  { path: '/coaches', label: 'Coaches', icon: UserCog, group: 'People' },
  { path: '/batches', label: 'Batches', icon: Layers, group: 'People' },
  { path: '/class-reports', label: 'Class reports', icon: ClipboardList, group: 'Teaching' },
  { path: '/curriculum', label: 'Curriculum', icon: BookOpen, group: 'Teaching' },
  { path: '/attendance', label: 'Attendance & quota', icon: Activity, group: 'Teaching' },
  { path: '/month-end', label: 'Month-end close', icon: CalendarCheck, group: 'Teaching' },
  { path: '/fees', label: 'Fees', icon: BadgeIndianRupee, group: 'Records', lock: 'fees' },
  { path: '/achievements', label: 'Achievements', icon: Trophy, group: 'Records', lock: 'records' },
  { path: '/contacts', label: 'Contacts', icon: Contact, group: 'Records', lock: 'contacts' },
  { path: '/audit', label: 'Audit log', icon: ScrollText, group: 'System' },
  { path: '/settings', label: 'Settings', icon: Settings, group: 'System', lock: 'settings' },
];

/** Coach navigation — bottom bar on phones, sidebar on desktop. */
export const COACH_NAV: NavItem[] = [
  { path: '/today', label: 'Today', icon: Home },
  { path: '/workspace', label: 'My workspace', icon: NotebookPen },
  { path: '/my-students', label: 'My students', icon: GraduationCap },
  { path: '/curriculum', label: 'Curriculum', icon: BookOpen },
  { path: '/more', label: 'More', icon: MoreHorizontal },
];

/** Pages reachable from the coach "More" page. */
export const COACH_MORE: { path: string; label: string; description: string; icon: LucideIcon }[] = [
  { path: '/more/requests', label: 'My requests', description: 'Attendance requests and their status', icon: CheckSquare },
  { path: '/students', label: 'All students', description: 'Everyone in the academy (view only)', icon: Users },
  { path: '/class-reports', label: 'Class reports', description: 'Weekly class reports and last-class search', icon: ClipboardList },
  { path: '/more/schedule', label: 'My schedule', description: 'Your classes this month, with calendar download', icon: LayoutGrid },
  { path: '/more/profile', label: 'Profile & password', description: 'Your details, availability and password', icon: UserCog },
];

export const STAFF_GROUPS: NonNullable<NavItem['group']>[] = ['Daily', 'People', 'Teaching', 'Records', 'System'];
/** Groups that start collapsed on small screens (NAVIGATION.md). */
export const COLLAPSIBLE_GROUPS = new Set<NavItem['group']>(['Records', 'System']);
