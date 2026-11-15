# Feature 02 — Student Tournament & Achievement Records (🔒 lockable)

## Requirements (from the owner)
A dedicated page to maintain every student's tournament participation and achievement history. Multiple records per student.

**Basic tournament details:** student name (selected from existing student records) · tournament name · tournament address or city · tournament category: **District | State | FIDE**.

**When FIDE is selected:** tournament format **Classical | Rapid | Blitz** · FIDE ID · relevant FIDE rating. FIDE ID and rating are always optional.

**Achievement details:** position secured (1st, 2nd, 3rd, 10th, 30th …) · awards received: Trophy, Medal, Certificate, any combination.

**Evidence:** Google Drive link for photographs, certificates and supporting documents.

**Validation setting:** a separate toggle at the top: **Enable Required Details**.
- OFF: all fields optional; incomplete records can be saved.
- ON mandatory: student name · tournament name · address/city · category · format (only when FIDE).
- Always optional: FIDE ID, FIDE rating, position, awards, Drive link.
- Missing mandatory fields clearly highlighted with an explanation before saving.

## Design
- Table `tournament_records`: id, student_id (FK, required at DB level? → **nullable** so OFF mode can save incomplete drafts; UI still always offers the picker), tournament_name, location, category enum (district|state|fide|null), fide_format enum (classical|rapid|blitz|null), fide_id, fide_rating int (0–3500), position int (≥1) , awards text[] ⊂ {trophy,medal,certificate}, evidence_url, tournament_date (optional, extra — needed for sorting/timeline; optional, not covered by the toggle), notes, created_by/at, updated_by/at, deleted_at (soft delete).
- Server rules: if category ≠ fide, fide_format is cleared (fide_id/rating kept only for FIDE). evidence_url must be https and, if present, a `drive.google.com` / `docs.google.com` link (warn, don't block, for other hosts). Position shown as ordinal (1st, 2nd, 3rd, 10th, 30th).
- FIDE ID: when entered once for a student, offer it as default on that student's next FIDE record (store latest on `students.fide_id`, optional).
- UI: list with filters (student, category, format, award, year), group-by student view, "+ Record" drawer. Student Profile → Achievements tab shows the same data (locked by the same Records lock). Optional later: FIDE rating trend chart per student.
- Toggle in `app_settings.records_required_enabled`, independent of Contacts; Admin + Super Admin; audited; never changes existing records.
- Access: Admin + Super Admin. Coach never (API 403). Lock key `records`.
- Audit every create/update/delete in `audit_logs` (target_type `tournament_record`).

## Acceptance
- [ ] Several records for one student; each shows under the right student.
- [ ] Toggle ON + FIDE without format → server refuses with message; District without format → OK.
- [ ] Toggle ON: missing FIDE ID / rating / position / awards / link never blocks save.
- [ ] Coach → 403; lock ON without unlock → 423/403 with no record data in the body.
