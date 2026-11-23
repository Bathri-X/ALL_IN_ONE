/**
 * Column lists of the big browser reads, in one place so the egress budget test (scripts/db/egress.test.ts) measures
 * exactly what the app selects (Group H, H1b). Supabase bills every byte a read sends: select only what the screen uses.
 */

/** Students page: every column the page shows or edits. */
export const STUDENT_COLUMNS =
  'id, full_name, chesscom_username, lichess_username, joining_date, level, assigned_coach_id, status, left_at, left_by, created_by, created_at, updated_by, updated_at, student_code, batch_type, availability, time_preference, preferred_coach_id, batch_id, fide_classical_id, fide_classical, fide_rapid_id, fide_rapid, fide_blitz_id, fide_blitz, region_timezone, previous_codes, left_on, name_keep_exact, start_date, standing_exceptions, linked_student_id, level_unresolved';

/**
 * Student pickers and name lookups (Weekly reports, class log form): who the student is, nothing more — the fields
 * src/lib/studentNames.ts matches on (name, chess.com / lichess IDs, current first) and the code / level they show.
 */
export const STUDENT_PICKER_COLUMNS = 'id, full_name, status, level, student_code, chesscom_username, lichess_username';

/** Coach class logs (Workspace, class log form). */
export const BATCH_COLUMNS =
  'id, user_id, syllabus_id, work_date, start_time, end_time, class_name, topic, homework, class_type, class_status, notes, created_at, updated_at';
