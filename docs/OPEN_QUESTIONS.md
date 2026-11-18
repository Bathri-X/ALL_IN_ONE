# Open questions (owner to answer)

Use the default in brackets until answered, and record answers in `DECISIONS.md`.
Items 16+ came out of the Group A read of both legacy projects (2026-11-16). Each says which build step waits for it;
work that doesn't depend on an answer continues with the default.

## Still open from earlier phases

1. ~~Level mapping MKCA names → levels 1–10~~ → superseded by **#18** (no MKCA students are imported, so only the level *rules* need mapping).
2. ✅ ANSWERED 2026-11-16 — **Unused classes at month end**: no automatic carry-over. A missed class is compensated only through Action Center → Absences (Reschedule / Hold / Cancel). See `features/05_absence_and_holidays.md`.
3. **Over quota** — allow approving a class beyond the quota? [allow, flag "over quota"]
4. ✅ ANSWERED 2026-11-16 — **Make-up / cancelled / holiday classes**: compensation classes are marked **C** everywhere; holidays via a Holidays button with engine-suggested compensation that the admin reviews before anything moves. See `features/05_absence_and_holidays.md`.
5. **Mid-month joiners / extra classes purchased** — how is quota set? MKCA already computes a mid-month joiner's count automatically (weekly share × weeks left, `student_status.mid_month_quota`). [use MKCA's automatic count; the admin can still override it (source = manual, audited)]
6. ✅ ANSWERED 2026-11-16 (prompt.md) — **Coordinator**: none in this academy; each level's coach runs that level's tournaments. A coordinator account can be added later as Admin + designation "Coordinator".
7. **PIN length** for page locks? [6 digits]
8. **Does Super Admin need the PIN too?** [yes]
9. **Email provider** for PIN recovery (Resend, Brevo, Gmail SMTP…)? [pluggable; console in dev]
10. **Fees module** default ON or OFF? Currency only INR? Fee due day (for "overdue")? [ON, INR, no due day yet]
11. **Who changes the "Enable Required Details" toggles** — Admin too, or Super Admin only? [Admin + Super Admin]
12. **Final UI/branding**: logo, colours, fonts. [neutral tokens until provided]
13. ✅ ANSWERED 2026-11-16 — **Parent portal, WhatsApp/SMS reminders, PDF receipts**: not wanted. Do not build them.
14. ✅ ANSWERED 2026-11-16 (prompt.md, data rules) — **Academy-specific scheduler rules** tied to real people (named coordinator, the approved Saturday 9 PM pair, named coach priorities/limits, the October baseline) become **empty configuration**: the mechanism stays, the data goes.
15. **Hosting plan**: Render paid tier for the scheduler (free tier sleeps)? [handle cold start gracefully]

## New — Group A (2026-11-16)

16. ✅ ANSWERED 2026-11-16 (owner: yes) — **"ⓒ" (MKCA) and "C" (features/05) are two different markers.** In MKCA, ⓒ marks *every* class an exception changed (moved, edited, student added/removed, a rule exception, or a make-up), and its badge opens a popover with author, reason, broken rules and **Revert**. features/05 uses **C** only for *compensation* classes created through Absences / Holidays.
    [Show both: **C** (compensation, with "Compensation for Tue 4 Nov, 5 PM") on compensation classes only, and a separate **"Changed"** marker with MKCA's popover + Revert on every other changed class. Both filters ("C only", "Changed only") exist wherever MKCA had "Filter ⓒ only", and "Hide markers in copy" stays on Messages.] — *Step 4 / 5*

17. **What "Automatic (MKCA mode)" tournaments actually do.** MKCA never *creates* tournaments by itself: a Sunday class at a tournament slot (10:00 AM, 11:00 AM, 1:30 PM) that contains eligible Group/Limited students simply *is* a tournament (up to 20 players, level groups never mix); existing students kept their Sunday tournament from the October schedule; a **new** eligible student only got an Action Center item "add them to a Sunday tournament". Clevermate has no October schedule, so in pure MKCA mode no tournament would appear by itself.
    [Automatic mode = MKCA's rules **plus** the engine creating the Sunday tournament sessions itself: one tournament per eligible level group at the configured Sunday tournament slots, run by that level's coach, inside each student's monthly quota. How often per student?  default **one tournament per month per eligible student** (configurable "tournaments per month", 0–5). MKCA's "needs a tournament place" item stays for anyone the engine could not fit.] — *Step 6* (and the Step 3 engine work)

18. **MKCA's level-specific rules on Clevermate's 10 levels.** MKCA has 8 named levels with rules tied to names: *Basic 1 is isolated* (never shares a class with another level), Sunday tournaments for *Basic 2 – Intermediate 1* in groups **G1** (Basic 2, Beginner 1, Beginner 2), **G2** (Early Intermediate 1, 2), **G3** (Intermediate 1), *Intermediate 2 plays a Friday 5:30 PM tournament*, Basic 1 never plays.
    [Make each of these a per-level setting in Academy Configuration with these defaults: level 1 = isolated, not tournament-eligible · levels 2–4 = Sunday group 1 · 5–6 = Sunday group 2 · 7 = Sunday group 3 · level 8 = Friday tournament at **5:30 PM** (inside the 5–9 PM hours) · **levels 9–10 = Sunday group 4** (MKCA had no levels 9–10).] — *Step 1 (config) / 6*

19. ✅ ANSWERED 2026-11-16 (owner: yes) — **Monthly quota: the number on the student, or MKCA's "dynamic" count?** MKCA gives an existing student "the number of dates in the month on their usual weekdays" (Wed + Thu with 5 Thursdays = 9), and uses the typed number only for new students. Requirement 6 makes "monthly class quota" a required field (demo: 8 Group/Squad, 12 Individual).
    [The student's quota field is the monthly number every month. MKCA's dynamic count stays available as an Academy Configuration switch "Quota mode: fixed (default) / follow usual weekdays".] — *Step 3*

20. ✅ ANSWERED 2026-11-16 (owner: yes) — **When does a student count as "existing" (keeps their days, time and coach)?** MKCA only treats students who were in the **October 2026** schedule as existing (hard-coded month); everyone else is re-planned every month. With no October data, every Clevermate student would be re-planned every month.
    [A student is "existing" once a month containing them has been **published** (and is therefore locked); the next month repeats their pattern from the latest published month. Students never published are new.] — *Step 3*

21. **Permanent deletes.** MKCA's delete dialog offers "3. Permanently delete" (students, coaches, batches) and its Deleted Records list has a "Delete" (purge) button; Chess Manager purges archived classes after 30 days by a nightly job — and Clevermate still runs that job (`purge-deleted-batches`). Clevermate's rule is "nothing is ever hard-deleted by staff", and class logs are now linked to attendance.
    [Keep "Remove from active schedule" and "Archive" with Restore; **turn the nightly purge off** and **don't offer permanent delete** (the Deleted & restored list keeps Restore only). A Super-Admin-only "purge archived classes older than N days" can be added later if you want it.] — *Step 4*

22. ✅ ANSWERED 2026-11-16 (owner: yes) — **Coaches and the Students list.** In Chess Manager every coach could open **Students** (current + past, chess.com / lichess IDs, level, assigned coach — view only, with a "My students" filter). Clevermate currently gives coaches only "My Students" (their own students, with quota).
    [Restore Chess Manager's view-only Students list for coaches (no contacts, fees or records), and keep "My Students" as their default filter.] — *Step 4*

23. ✅ ANSWERED 2026-11-16 (owner: yes) — **The student calendar lock.** MKCA disables a student's .ics download until 100% of their monthly classes are scheduled ("Student Calendar Sync Locked"); MKCA's owner marked removing it as "ask me". Clevermate's Student Profile offers the .ics without that lock.
    [Keep MKCA's lock on Student timetables and Student Profile (with the same explanation), and add a staff-only "Download anyway" for partial calendars.] — *Step 4*

24. ✅ ANSWERED 2026-11-16 (owner: yes) — **Where the FIDE ID and ratings live.** Requirement 1 puts one FIDE ID + Classical / Rapid / Blitz ratings on the student and coach profile forms. Today the student's FIDE ID is stored behind the **Records** lock (Decision 2026-11-19), because the Students list is readable by everyone signed in, coaches included.
    [Treat the profile FIDE ID and ratings like the chess.com / lichess IDs: normal profile data, visible on Students / Coaches and to coaches, **not** behind a lock. Tournament records keep their own FIDE fields (values at that time) behind the Records lock.] — *Step 1*

25. **Morning slots in the demo data.** Morning slots are off by default, but the demo gives 2 students per level a Morning preference (and every coach morning availability) "so the morning-slot rule gets tested". With morning slots off those 20 students can't be placed.
    [`npm run seed:demo` switches morning slots on for Mon–Sat (and records the previous setting); `seed:demo -- --remove` puts the previous setting back.] — *Step 2*

26. ✅ ANSWERED 2026-11-16 (owner: yes) — **"Batch type / batch" as a required student field.** Required: batch type. Is choosing a specific **batch** (e.g. the level's Group 1) also required, or may the engine place the student?
    [Batch type required; specific batch optional — the engine joins/creates classes. The demo creates the batches (two Groups of 7, one Squad of 4, two Individuals per level).] — *Step 1 / 2*

27. **Weekday tournament conversion: who is "affected"?** "Turn their regular class that day into the tournament."
    [Only eligible students who **already have a class that day** are converted (one class stays one class). Eligible students without a class that day are listed in the preview with "Add (uses 1 class of the quota)" unticked by default.] — *Step 6*

> ✅ Q28–Q34 ANSWERED 2026-11-16 (third round) — see `DECISIONS.md`.

> ✅ Q35–Q38 ANSWERED 2026-11-16 (fourth round, owner: OK to all four defaults) — see `DECISIONS.md`.

**Fourth round (answered 2026-11-16):**

35. ✅ ANSWERED (owner: yes) — **Clevermate ID format.** [`CM` + 5 digits, e.g. `CM00001`, given in order of creation, never reused; demo students get
    the same kind of ID (A1 = `CM00001` …)] Also for coaches? [no — coaches keep their login ID]
36. ✅ ANSWERED (owner: yes) — **When does "Absent" appear?** [as soon as the coach submits the class without that student it shows "Absent
    (waiting for approval)"; after the admin approves it shows "Absent"; a class with no submission yet shows "Not
    submitted", never "Absent"]
37. ✅ ANSWERED (owner: yes) — **What does an absence look like after a compensation class is given?** ["Absent — G Level 3 Batch 1, Tue 4 Nov 6 PM →
    C on Fri 7 Nov 6 PM"]
38. ✅ ANSWERED (owner: yes) — **Who sees absences?** [admins everywhere; a coach sees absences of their own classes and students]

**Ninth round (ANSWERED 2026-11-18):**

64. ✅ ANSWERED (owner: coaches edit their own space like Chess Manager — kept) — **Coaches' own syllabus documents.** Q56 says coaches create, edit and delete nothing except their attendance
    requests and class logs. Chess Manager also lets a coach keep their **own syllabus** (lesson-plan documents in My
    Workspace, linked to their class logs). [Default built: kept — it is the coach's own teaching material, only their own
    rows, and removing it would lose a Chess Manager feature. Say "remove it" and one migration takes the write rights away.]

**Eighth round (ANSWERED 2026-11-18 — roles, attendance approvers, Settings lock, prompt.md requirement 16):**

56. ✅ ANSWERED (owner: yes) — Coaches create, edit, delete nothing except their own attendance requests and class logs.
    Anyone who takes a class raises a request, also an Admin + Coach or Super Admin + Coach.
57. ✅ ANSWERED (owner: yes) — Same rule for editing accounts. **The first Super Admin (the owner's) is permanent:** no one,
    not even another Super Admin, can remove or change it.
58. ✅ ANSWERED (owner, see 56) — Approvers are chosen on the **Approvals page** from the Admins and Super Admins; only they
    approve all attendance.
59. ✅ ANSWERED (owner) — An approver **may** approve their own request.
60. ✅ ANSWERED (owner: yes) — Settings is a fourth lock with its own PIN covering the whole Settings page.
61. ✅ ANSWERED (owner) — Leave existing accounts as they are (the others are coaches).
62. ✅ ANSWERED (owner: a Super Admin appoints 2 to 3 approvers from the existing Admins; Super Admins can always approve) — **Who may change the approver list?** [Super Admins only. The first Super Admin is always an approver and can't be
    switched off, so the list is never empty.]
63. ✅ ANSWERED (owner: default) — **Who may unlock Settings?** [Anyone the Super Admin gives the Settings PIN to, Admins included, like the other locks.
    Only Super Admins turn the lock on / off and set the PIN.]

**Seventh round (ANSWERED 2026-11-17: Q47 = a separate FIDE ID and rating for each format, for every person; Q48 = new ID format `CMI1001`; Q49–Q54 = defaults accepted; Q55 = the ID never changes; everything that exists in MKCA is copied exactly — see `DECISIONS.md`):**

47. ✅ ANSWERED (owner: each format has its own FIDE ID and rating; IDs and ratings change independently; students and coaches) — **One FIDE ID or one per format?** Requirement 1 (your answer of 2026-11-16) says one FIDE ID + three ratings. The new
    request says Rapid, Classical and Blitz each have a rating **and** a FIDE ID. FIDE gives a player one ID. [An ID field
    in each format row with "Same ID for all formats" ticked, so normally one ID is stored for all three. Untick it to type
    different IDs. Coaches keep one ID.]
48. ✅ ANSWERED (owner: `CM` + batch first letter + level number + `001`, e.g. `CMI1001`) — **Clevermate Student ID: automatic or typed?** The automatic `CM00001…` (Q35) is already unique and never changes.
    [Keep it automatic and read-only. No second ID column. "Not conflated with academy IDs" = it is never an old MKCA code.]
49. **What is "Clevermate Credit"?** (A count of credits? Money? Can it have decimals? Who may see it — coaches? Should it be
    behind the Fees PIN?) [A plain number ≥ 0 with up to 2 decimals, typed by Admin / Super Admin only, never calculated
    or changed by anything else, never shown to coaches, not behind a PIN, every change audited]
50. **Time zone: display only?** [Yes. It is stored with the student (default IST) and shown on the profile. Classes stay in
    academy time (IST), and every date of breaks, reminders and leaving is an IST date. No converting of class hours for
    overseas students.]
51. **Quota in a month with a break or a leaving date.** For holidays the quota stays 12 (your decision). A break or
    leaving is the student's own choice. [MKCA's adjusted quota: classes inside the break, or after the leaving date, are
    not owed and not compensated; a full month is still 12]
52. **Where the four buttons go, and the status names.** "Student Records" in the request = People → Students (Current /
    Past) and the Student profile, **not** the Achievements page (which features/02 also calls "student records").
    [The four buttons go on every Current Students row in one line, and on the profile header. The screens say Active / On
    break / Left; the database keeps its working `current` / `past` values plus the engine's break records, and one
    status function joins them]
53. **Convert with no free seat.** You wrote "release the old seat immediately", even when the new placement isn't
    possible yet. Then the student has no classes until the Action Center ticket is solved. [Yes, as you wrote. The
    preview warns "no classes from <date> until placed".]
54. **Model for Group E.** Group E was the Audit page alone (Sonnet 5.5 · high). With Step 7a it now also changes the
    database, the engine's planning, seats in published months and the Action Center, like Group D. [Opus 5.5 · xhigh
    for the whole of Group E]
55. ✅ ANSWERED (owner: keep the original ID for life) — **Does the Clevermate ID change when the batch type or level changes?** The new ID shows both (`CMI1001` = Individual,
    Level 1). After a Convert to Group or a move to Level 2 it would no longer match. [Keep the ID for life (it shows the
    batch type and level at joining), so every record, audit row and export keeps its link. The other choice: give a new
    ID (e.g. `CMG1001`) and keep the old one as a searchable alias.]

**Sixth round (ANSWERED 2026-11-17: owner accepted all defaults; was open, from Group D — see the hand-over in PROGRESS.md; defaults in brackets are what is built):**

42. **Demo attendance on the live demo data.** `npm run seed:demo -- --attendance` submits (as each demo coach) and approves
    (as you) every past demo class not submitted yet, with about 1 student in 12 absent — so Action Center → Absences has
    real cases to try. It is only undone by removing all demo data (`--remove`). [I run it when you say so; until then you
    can run it yourself]
43. **Holiday "only some time slots"** (features/05 B, e.g. evening only). Your 2026-11-17 answer named whole academy or some
    coaches. [not built; a coach-leave holiday covers one coach's day]
44. **Grand / manual tournament in a month that is not built yet.** A tournament changes an existing schedule, so it is
    refused until the month is built (a later build would not know about it and would add regular classes on top).
    [build the month on Month plans first, then add the tournament — it converts that day's classes]
45. **November / December Sunday classes and 🏆.** Clevermate tournaments are now only classes built or created as
    tournaments, so the regular Sunday classes of November / December (published as regular classes) no longer show 🏆
    in the engine screens. The engine builds real Sunday tournaments from January 2027 as you decided. [keep]
46. **Weekday compensation tournament from Reschedule.** The Reschedule dialog offers the upcoming tournaments the student
    could play (any level for an academy tournament, own level for a Sunday one); a new weekday tournament is created on
    Schedule → Tournaments (its "add" list takes the student). [keep]

**Fifth round (open, 2026-11-16, from the Group B demo build — see the hand-over in PROGRESS.md):**

39. ✅ ANSWERED (owner: yes) — **Demo capacity.** In December 47 of 200 demo students are short (42 of them Individuals): one coach per level, the
    engine's default limit of 100 classes a month, and up to 9 Individuals in a level (9 × 12 one-to-one classes).
    [Keep it as a realistic stress test; I can give the demo coaches more room (e.g. 140 a month, 6 a weekday) or limit
    Individuals per level if you prefer.] — *demo data only*
40. ✅ ANSWERED (owner: yes) — **Where the engine runs.** From this computer, against the database in Tokyo, the Action Center took about 3 minutes
    for a month (seconds on a local database). [Deploy the engine on Render in Singapore (closest region) with background
    plan computation on; move the database later only if it is still slow.] — *before Step 4's Action Center work*
41. ✅ ANSWERED (owner: yes) — **Demo coach passwords.** The 10 temporary passwords were printed once to a private file on the owner's computer
    (not in the repo, not in the chat). [You reset them on Coaches → Reset password when you want to sign in as a coach.]
>
> Owner answers of 2026-11-16 (second round) for Q3, Q5, Q7–Q12, Q15, Q17, Q18, Q21, Q25, Q27 are in `DECISIONS.md`. Follow-up doubts are Q29–Q34 below.

29. **Level 0.** Students sometimes arrive as "level 0". Should level 0 be a real level (0–10, with its own coach and curriculum), or a temporary "not placed yet" state that is changed to 1 or 2 before scheduling?
30. **How often a student plays the Sunday tournament** (inside the 12 classes): every Sunday (≈4 tournaments + 8 normal classes), or a fixed number per month (e.g. 1 or 2)?
31. **Mixing for levels 3–10 in normal classes.** Levels 1 and 2 never mix. MKCA lets a student join a class one level away when nothing else fits, only with the admin's OK. Keep that for levels 3–10, or never mix any level?
32. **Grand tournament day** (levels 3–6 and 7–10): does it count as one of the 12 classes? Do all regular classes that day move to other days (like a holiday) or only those of levels 3–10 (levels 1–2 keep their classes)? Time and which coaches run it?
33. **Weekday compensation tournament**: does the engine suggest it automatically for a missed class (as one Reschedule option), or does the admin create it and pick the students? Can it mix all levels (incl. 1–2) and all batch types?
34. **Demo quota**: use 12 for all 200 demo students (Individual, Squad and Group)?

28. **The two Super Admin accounts.** One may be a leftover `zz_test_` account from the live security suite. — *see the hand-over in PROGRESS.md for what the read-only check found; nothing is deleted without your OK.*
