export type BatchType = 'general' | 'demo';
export type ClassStatus = 'scheduled' | 'completed' | 'cancelled';

export interface Batch {
  id: string;
  user_id: string;
  work_date: string; // 'YYYY-MM-DD'
  start_time: string; // e.g. '06:00 AM'
  end_time: string; // e.g. '07:00 AM'
  class_name: string; // Student / Class name
  topic: string;
  homework?: string;
  class_type: BatchType;
  class_status?: ClassStatus;
  syllabus_id?: string | null;
  notes?: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  deleted_by?: string | null;
  /** Requirement 3: the students of this class by record ID (saved to batch_students; not a column of batches). */
  student_ids?: string[];
}

export type TrackingPeriod = 'MONTHLY' | 'YEARLY' | 'SO_FAR';

export interface TrackingStats {
  grand: number;
  general: number;
  demo: number;
}

export type WeekdayName =
  | 'Monday'
  | 'Tuesday'
  | 'Wednesday'
  | 'Thursday'
  | 'Friday'
  | 'Saturday'
  | 'Sunday';

export interface WeekdayThemeConfig {
  name: WeekdayName;
  colorName: string;
  accentColor: string; // Hex or CSS color
  borderClass: string;
  badgeClass: string;
  buttonClass: string;
  headerGlowClass: string;
  cardAccentClass: string;
  textAccentClass: string;
  subtleBgClass: string;
  headerBgClass?: string;
  cardLeftBorderClass?: string;
}

export type AppRole = 'super_admin' | 'admin' | 'coach';
export type AccountStatus = 'active' | 'inactive';

export interface UserProfile {
  id: string;
  username: string;
  full_name: string;
  role: AppRole;
  account_status: AccountStatus;
  must_change_password: boolean;
  contact_email: string | null;
  phone: string | null;
  availability: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  /** Group G: an Admin a Super Admin chose as an attendance approver (Super Admins always approve). */
  can_approve_attendance?: boolean;
}

/** The COACH role: a coach profile linked 1:1 to an account (any admin level can have one). */
export interface CoachProfile {
  user_id: string;
  coach_status: AccountStatus;
  specialization: string;
  experience: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface Syllabus {
  id: string;
  coach_id: string;
  title: string;
  content: string;
  document_path: string | null;
  document_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyllabusHistoryEntry {
  id: number;
  syllabus_id: string;
  coach_id: string;
  title: string;
  content: string;
  document_name: string | null;
  change_type: 'update' | 'delete';
  changed_at: string;
}

export interface AppSettings {
  coach_can_delete_classes: boolean;
  coach_can_delete_month: boolean;
  archive_retention_days: number;
  contacts_required_enabled?: boolean;
  records_required_enabled?: boolean;
  fees_module_enabled?: boolean;
  academy_name?: string;
  /** The academy's accent colour (Settings → Academy): ink · board · walnut · clay · plum · slate. */
  accent?: string;
  /** Version of the academy logo (Settings → Academy), or null when there is none. Picture: /api/branding/logo?v=… */
  logo_version?: string | null;
  /** The first Super Admin = the academy owner's account (permanent) and the PIN-recovery owner. */
  recovery_owner_id?: string | null;
}

export interface AuditLogEntry {
  id: number;
  actor_user_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  metadata: Record<string, any>;
  action_timestamp: string;
}

export interface DashboardStats {
  total_coaches: number;
  active_coaches: number;
  inactive_coaches: number;
  total_admins: number;
  total_classes: number;
  total_syllabuses: number;
  today_classes: number;
  month_classes: number;
  per_user: { user_id: string; class_count: number; month_count: number; upcoming_count?: number; syllabus_count: number;
              /** Fix round 1 (2.2): the ONE coach definition (database): Current · Past · null = not a coach. */
              coach_state?: 'current' | 'past' | null }[];
}

export const isStaffRole = (role?: AppRole | null) => role === 'admin' || role === 'super_admin';

export const ROLE_LABELS: Record<AppRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  coach: 'Coach',
};

/** "Super Admin + Coach", "Admin + Coach", "Admin" or "Coach". */
/** The account type shown everywhere. `coaching` = the coach profile is ACTIVE (a paused one is not "+ Coach"). */
export const rolesLabel = (role: AppRole, coaching: boolean) =>
  isStaffRole(role) && coaching ? `${ROLE_LABELS[role]} + Coach` : ROLE_LABELS[role];

/** Can this person be given classes right now? */
export const isActiveCoach = (p: Pick<UserProfile, 'account_status'>, c?: Pick<CoachProfile, 'coach_status'> | null) =>
  Boolean(c) && c!.coach_status === 'active' && p.account_status === 'active';

/** A student of Clevermate Chess Academy (managed by Admins / Super Admins, visible to everyone). */
export type StudentStatus = 'current' | 'past';

export interface Student {
  id: string;
  full_name: string;
  chesscom_username: string | null;
  lichess_username: string | null;
  joining_date: string; // 'YYYY-MM-DD'
  level: number; // 1–10
  assigned_coach_id: string | null;
  status: StudentStatus;
  left_at: string | null;
  left_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
  // Scheduling fields (Step 1): the Clevermate ID and everything the engine needs
  student_code?: string | null;
  batch_type?: 'I' | 'S' | 'G' | 'L' | null;
  availability?: Record<string, [string, string][]> | null;
  time_preference?: 'evening' | 'morning' | 'sunday' | 'none';
  preferred_coach_id?: string | null;
  batch_id?: string | null;
  fide_id?: string | null;
  // FIDE (owner Q47): each format has its own ID and rating; a missing rating is shown as "Unrated"
  fide_classical_id?: string | null;
  fide_classical?: number | null;
  fide_rapid_id?: string | null;
  fide_rapid?: number | null;
  fide_blitz_id?: string | null;
  fide_blitz?: number | null;
  // Clevermate details (Step 7a): time zone (default IST), old IDs (kept as a searchable alias), leaving date
  region_timezone?: string | null;
  previous_codes?: string[];
  left_on?: string | null;
  name_keep_exact?: boolean;
  start_date?: string | null;
  standing_exceptions?: string[];
  linked_student_id?: string | null;
  level_unresolved?: boolean;
}

export interface CoachDirectoryEntry {
  user_id: string;
  full_name: string;
  username: string;
  active: boolean;
}

export const ACADEMY_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
