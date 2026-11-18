# Integrity report — 18 Nov 2026, 6:10 am IST

Live academy: 200 current students · 20 active coaches · 1746 published classes (3633 seats) · 83 official attendance records · published months: 2026-11, 2026-12.

**Result:** ✅ every rule holds and the engine validates every published month · FEATURE_MAP ✅ 331 · ⚠️ 1 · ❌ 0

## Schedule rules (MKCA)

| Check | Kind | Found | Examples (IDs only) |
|---|---|---:|---|
| ✅ A class holds more students than its batch type allows (Group 8, Squad 4, Individual 1 — Academy Configuration) | violation | 0 | — |
| ✅ A tournament has more players than the configured maximum (2–20) | violation | 0 | — |
| ✅ Batch types mixed: a student sits in a class of another batch type (G with G, S with S, I with I) | violation | 0 | — |
| ✅ Levels mixed beyond the rules: an isolated level (1–2) shares a class, or levels more than one apart | violation | 0 | — |
| ✅ A student one level apart from the class (allowed only in Mixed mode, with the admin's OK) | notice | 0 | — |
| ✅ A class is taught by a coach who does not teach its level (Level Qualification Matrix) | violation | 0 | — |
| ✅ A coach has two classes at the same time (Workload & Overlap Caps) | violation | 0 | — |
| ✅ A student has two classes on one day (Daily Uniqueness Guarantee) | violation | 0 | — |
| ✅ A class starts or ends outside the academy hours (Mon–Sat 5–9 PM, Sun 9 AM–3 PM, morning window when on) | violation | 0 | — |
| ✅ A coach teaches more classes in a day than their daily cap (Coaches → Scheduling rules) | violation | 0 | — |
| ✅ A student who left is still in a class after the leaving date | violation | 0 | — |
| ✅ A student on a break still has a class during the break (breaks never resume by themselves) | violation | 0 | — |
| ✅ Upcoming classes of a coach who is no longer active (the Action Center offers "Give the class to …") | notice | 0 | — |
| ℹ️ Classes changed by an approved exception (Changed marker — accepted with a kind and a reason) | notice | 2 | 2026-11 · 112 changed classes<br>2026-12 · 157 changed classes |

## Quota & attendance

| Check | Kind | Found | Examples (IDs only) |
|---|---|---:|---|
| ✅ A student is planned for more classes in a month than the quota (make-up "C" classes replace a missed one and are not extra) | violation | 0 | — |
| ✅ A class is counted twice for the same student (one deduction per student per class) | violation | 0 | — |
| ✅ An approved student on a request has no official attendance record | violation | 0 | — |
| ✅ An attendance record points at a class that does not exist any more | violation | 0 | — |
| ✅ Students who attended more classes than the quota (accepted and flagged "over quota" — owner rule) | notice | 0 | — |

## People & IDs

| Check | Kind | Found | Examples (IDs only) |
|---|---|---:|---|
| ✅ A current student with a batch type has no Clevermate ID | violation | 0 | — |
| ✅ A Clevermate ID not in the CM + batch letter + level + 3 digits format (e.g. a code kept from an Excel import) | notice | 0 | — |
| ✅ Two students share a Clevermate ID | violation | 0 | — |
| ✅ A published roster names a student by something other than their one record (orphan roster row) | violation | 0 | — |
| ✅ Class logs (last 60 days) with no linked student — older free-typed names, kept as typed | notice | 0 | — |

## Security

| Check | Kind | Found | Examples (IDs only) |
|---|---|---:|---|
| ✅ A table in the public schema has row-level security switched off | violation | 0 | — |
| ✅ An audit history can be changed (no append-only trigger) | violation | 0 | — |
| ✅ Signed-in browsers may UPDATE / DELETE / TRUNCATE an audit history | violation | 0 | — |
| ✅ A browser role can read locked data directly (contacts, fees, records, credit, PIN secrets) | violation | 0 | — |
| ✅ A SECURITY DEFINER function has no fixed search_path | violation | 0 | — |

## The engine's own validation (every hard rule, per published month)

- 2026-11: Valid (0 violations)
- 2026-12: Valid (0 violations)

## FEATURE_MAP

✅ 331 · ⚠️ 1 · ❌ 0 — open: U3

