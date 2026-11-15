# Feature 01 — Contact Details page (🔒 lockable)

## Requirements (from the owner)
A dedicated page with student and coach information.

**Student details:** student name · student photo · date of birth · email ID · parent's phone number · student's phone number.

**Coach details:** coach name · coach photo · designation (admin can enter any designation) · date of birth · email ID · personal phone number · emergency contact numbers (family members / friends — multiple).

**Validation setting:** one toggle at the top of this page: **Enable Required Details**.
- OFF: every field optional; admins can save records with any amount of information.
- ON:
  - Student mandatory: name, date of birth, email ID, parent's phone number. (Photo and student phone stay optional.)
  - Coach mandatory: name, designation, date of birth, email ID, personal phone number. (Photo and emergency contacts stay optional.)
  - Missing mandatory fields are highlighted with a clear visual indicator plus a helpful message saying what is missing. Saving is blocked until complete.
- Subtle placeholder text inside empty fields ("Enter student name", "Enter date of birth"). Never real sample data as saved values.

## Design
- Student/coach **name** comes from the existing `students` / `profiles` row (one source of truth — editing the name here updates that row, audited). Contact fields live in `student_contacts` / `staff_contacts` (see ARCHITECTURE §2).
- Two tabs: **Students** | **Coaches**. List with search, photo thumbnail, completeness chip ("4/6 details"). Row → side drawer form.
- Filter "Missing required details" (useful when the toggle is turned ON later — existing incomplete records are **not** changed or deleted; they are flagged and validated only when next edited).
- Validation runs in **both** the UI and the server endpoint (server is authoritative; it reads the toggle from `app_settings` at save time). Formats when filled: email syntax, phone = digits/+/space 7–15 digits, DOB not in the future. Formats apply even with the toggle OFF, but empty is always allowed when OFF.
- Photos: jpg/png/webp ≤ 5 MB, resized client-side to ≤ 800 px, private bucket, signed URLs (5 min).
- Emergency contacts: repeatable rows {name, relation, phone}, max 5.
- Toggle change: Admin + Super Admin may change it (it is an academy preference, not a security setting); saved in `app_settings.contacts_required_enabled`; audited; independent of the Records toggle.
- Access: Admin + Super Admin; Coach never. If the Contacts lock is ON → PIN screen first (features/04 §Locks).
- Audit: create/update/photo change in `audit_logs` (target_type `student_contact|staff_contact`), metadata lists changed field **names**, not values.

## Acceptance
- [ ] Toggle OFF: saving a student with only a name (or even nothing but a linked student) works.
- [ ] Toggle ON: saving without DOB is refused by the server even if the UI check is bypassed; message names the missing fields.
- [ ] Turning the toggle ON/OFF changes zero existing rows.
- [ ] Coach token calling the contacts endpoints → 403. Students list endpoint never returns contact fields.
