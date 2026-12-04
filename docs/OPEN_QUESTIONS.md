# Open questions (owner to answer)

Use the default in brackets until answered, and record answers in `DECISIONS.md`.
Items 16+ came out of the Group A read of both legacy projects (2026-11-16). Each says which build step waits for it;
work that doesn't depend on an answer continues with the default.

## Still open from earlier phases

1. ~~Level mapping Legacy Scheduler names → levels 1–10~~ → superseded by **#18** (no Legacy Scheduler students are imported, so only the level *rules* need mapping).
2. ✅ ANSWERED 2026-11-16 — **Unused classes at month end**: no automatic carry-over. A missed class is compensated only through Action Center → Absences (Reschedule / Hold / Cancel). See `features/05_absence_and_holidays.md`.
3. ✅ ANSWERED 2026-12-03 (owner: allow, flag it — as built). Original question: **Over quota** — allow approving a class beyond the quota? [allow, flag "over quota"]
4. ✅ ANSWERED 2026-11-16 — **Make-up / cancelled / holiday classes**: compensation classes are marked **C** everywhere; holidays via a Holidays button with engine-suggested compensation that the admin reviews before anything moves. See `features/05_absence_and_holidays.md`.
5. ✅ ANSWERED 2026-12-03 (owner: as many as fit — as built). Original question: **Mid-month joiners / extra classes purchased** — how is quota set? Legacy Scheduler already computes a mid-month joiner's count automatically (weekly share × weeks left, `student_status.mid_month_quota`). [use Legacy Scheduler's automatic count; the admin can still override it (source = manual, audited)]
6. ✅ ANSWERED 2026-11-16 (prompt.md) — **Coordinator**: none in this academy; each level's coach runs that level's tournaments. A coordinator account can be added later as Admin + designation "Coordinator".
7. ✅ ANSWERED 2026-12-03 (owner: 6 digits — as built). Original question: **PIN length** for page locks? [6 digits]
8. ✅ ANSWERED 2026-12-03 (owner: yes, Super Admins enter the PIN too — as built). Original question: **Does Super Admin need the PIN too?** [yes]
9. ✅ ANSWERED 2026-12-03 (owner: Resend — the owner adds MAIL_PROVIDER=resend and MAIL_API_KEY on Railway (missing on the live site on 2026-12-03)). Original question: **Email provider** for PIN recovery (Resend, Brevo, Gmail SMTP…)? [pluggable; console in dev]
10. ✅ ANSWERED 2026-12-03 (owner: on, INR, no due day — as built). Original question: **Fees module** default ON or OFF? Currency only INR? Fee due day (for "overdue")? [ON, INR, no due day yet]
11. ✅ ANSWERED 2026-12-03 (owner: Admin + Super Admin — as built). Original question: **Who changes the "Enable Required Details" toggles** — Admin too, or Super Admin only? [Admin + Super Admin]
12. **Final UI/branding**: logo, colours, fonts. [neutral tokens until provided]
13. ✅ ANSWERED 2026-11-16 — **Parent portal, WhatsApp/SMS reminders, PDF receipts**: not wanted. Do not build them.
14. ✅ ANSWERED 2026-11-16 (prompt.md, data rules) — **Academy-specific scheduler rules** tied to real people (named coordinator, the approved Saturday 9 PM pair, named coach priorities/limits, the October baseline) become **empty configuration**: the mechanism stays, the data goes.
15. **Hosting plan**: Render paid tier for the scheduler (free tier sleeps)? [handle cold start gracefully]

## New — Group A (2026-11-16)

16. ✅ ANSWERED 2026-11-16 (owner: yes) — **"ⓒ" (Legacy Scheduler) and "C" (features/05) are two different markers.** In Legacy Scheduler, ⓒ marks *every* class an exception changed (moved, edited, student added/removed, a rule exception, or a make-up), and its badge opens a popover with author, reason, broken rules and **Revert**. features/05 uses **C** only for *compensation* classes created through Absences / Holidays.
    [Show both: **C** (compensation, with "Compensation for Tue 4 Nov, 5 PM") on compensation classes only, and a separate **"Changed"** marker with Legacy Scheduler's popover + Revert on every other changed class. Both filters ("C only", "Changed only") exist wherever Legacy Scheduler had "Filter ⓒ only", and "Hide markers in copy" stays on Messages.] — *Step 4 / 5*

17. **What "Automatic (Legacy Scheduler mode)" tournaments actually do.** Legacy Scheduler never *creates* tournaments by itself: a Sunday class at a tournament slot (10:00 AM, 11:00 AM, 1:30 PM) that contains eligible Group/Limited students simply *is* a tournament (up to 20 players, level groups never mix); existing students kept their Sunday tournament from the October schedule; a **new** eligible student only got an Action Center item "add them to a Sunday tournament". Clevermate has no October schedule, so in pure Legacy Scheduler mode no tournament would appear by itself.
    [Automatic mode = Legacy Scheduler's rules **plus** the engine creating the Sunday tournament sessions itself: one tournament per eligible level group at the configured Sunday tournament slots, run by that level's coach, inside each student's monthly quota. How often per student?  default **one tournament per month per eligible student** (configurable "tournaments per month", 0–5). Legacy Scheduler's "needs a tournament place" item stays for anyone the engine could not fit.] — *Step 6* (and the Step 3 engine work)

18. **Legacy Scheduler's level-specific rules on Clevermate's 10 levels.** Legacy Scheduler has 8 named levels with rules tied to names: *Basic 1 is isolated* (never shares a class with another level), Sunday tournaments for *Basic 2 – Intermediate 1* in groups **G1** (Basic 2, Beginner 1, Beginner 2), **G2** (Early Intermediate 1, 2), **G3** (Intermediate 1), *Intermediate 2 plays a Friday 5:30 PM tournament*, Basic 1 never plays.
    [Make each of these a per-level setting in Academy Configuration with these defaults: level 1 = isolated, not tournament-eligible · levels 2–4 = Sunday group 1 · 5–6 = Sunday group 2 · 7 = Sunday group 3 · level 8 = Friday tournament at **5:30 PM** (inside the 5–9 PM hours) · **levels 9–10 = Sunday group 4** (Legacy Scheduler had no levels 9–10).] — *Step 1 (config) / 6*

19. ✅ ANSWERED 2026-11-16 (owner: yes) — **Monthly quota: the number on the student, or Legacy Scheduler's "dynamic" count?** Legacy Scheduler gives an existing student "the number of dates in the month on their usual weekdays" (Wed + Thu with 5 Thursdays = 9), and uses the typed number only for new students. Requirement 6 makes "monthly class quota" a required field (demo: 8 Group/Squad, 12 Individual).
    [The student's quota field is the monthly number every month. Legacy Scheduler's dynamic count stays available as an Academy Configuration switch "Quota mode: fixed (default) / follow usual weekdays".] — *Step 3*

20. ✅ ANSWERED 2026-11-16 (owner: yes) — **When does a student count as "existing" (keeps their days, time and coach)?** Legacy Scheduler only treats students who were in the **October 2026** schedule as existing (hard-coded month); everyone else is re-planned every month. With no October data, every Clevermate student would be re-planned every month.
    [A student is "existing" once a month containing them has been **published** (and is therefore locked); the next month repeats their pattern from the latest published month. Students never published are new.] — *Step 3*

21. **Permanent deletes.** Legacy Scheduler's delete dialog offers "3. Permanently delete" (students, coaches, batches) and its Deleted Records list has a "Delete" (purge) button; Legacy Manager purges archived classes after 30 days by a nightly job — and Clevermate still runs that job (`purge-deleted-batches`). Clevermate's rule is "nothing is ever hard-deleted by staff", and class logs are now linked to attendance.
    [Keep "Remove from active schedule" and "Archive" with Restore; **turn the nightly purge off** and **don't offer permanent delete** (the Deleted & restored list keeps Restore only). A Super-Admin-only "purge archived classes older than N days" can be added later if you want it.] — *Step 4*

22. ✅ ANSWERED 2026-11-16 (owner: yes) — **Coaches and the Students list.** In Legacy Manager every coach could open **Students** (current + past, chess.com / lichess IDs, level, assigned coach — view only, with a "My students" filter). Clevermate currently gives coaches only "My Students" (their own students, with quota).
    [Restore Legacy Manager's view-only Students list for coaches (no contacts, fees or records), and keep "My Students" as their default filter.] — *Step 4*

23. ✅ ANSWERED 2026-11-16 (owner: yes) — **The student calendar lock.** Legacy Scheduler disables a student's .ics download until 100% of their monthly classes are scheduled ("Student Calendar Sync Locked"); Legacy Scheduler's owner marked removing it as "ask me". Clevermate's Student Profile offers the .ics without that lock.
    [Keep Legacy Scheduler's lock on Student timetables and Student Profile (with the same explanation), and add a staff-only "Download anyway" for partial calendars.] — *Step 4*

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

64. ✅ ANSWERED (owner: coaches edit their own space like Legacy Manager — kept) — **Coaches' own syllabus documents.** Q56 says coaches create, edit and delete nothing except their attendance
    requests and class logs. Legacy Manager also lets a coach keep their **own syllabus** (lesson-plan documents in My
    Workspace, linked to their class logs). [Default built: kept — it is the coach's own teaching material, only their own
    rows, and removing it would lose a Legacy Manager feature. Say "remove it" and one migration takes the write rights away.]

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

**Seventh round (ANSWERED 2026-11-17: Q47 = a separate FIDE ID and rating for each format, for every person; Q48 = new ID format `CMI1001`; Q49–Q54 = defaults accepted; Q55 = the ID never changes; everything that exists in Legacy Scheduler is copied exactly — see `DECISIONS.md`):**

47. ✅ ANSWERED (owner: each format has its own FIDE ID and rating; IDs and ratings change independently; students and coaches) — **One FIDE ID or one per format?** Requirement 1 (your answer of 2026-11-16) says one FIDE ID + three ratings. The new
    request says Rapid, Classical and Blitz each have a rating **and** a FIDE ID. FIDE gives a player one ID. [An ID field
    in each format row with "Same ID for all formats" ticked, so normally one ID is stored for all three. Untick it to type
    different IDs. Coaches keep one ID.]
48. ✅ ANSWERED (owner: `CM` + batch first letter + level number + `001`, e.g. `CMI1001`) — **Clevermate Student ID: automatic or typed?** The automatic `CM00001…` (Q35) is already unique and never changes.
    [Keep it automatic and read-only. No second ID column. "Not conflated with academy IDs" = it is never an old Legacy Scheduler code.]
49. **What is "Clevermate Credit"?** (A count of credits? Money? Can it have decimals? Who may see it — coaches? Should it be
    behind the Fees PIN?) [A plain number ≥ 0 with up to 2 decimals, typed by Admin / Super Admin only, never calculated
    or changed by anything else, never shown to coaches, not behind a PIN, every change audited]
50. **Time zone: display only?** [Yes. It is stored with the student (default IST) and shown on the profile. Classes stay in
    academy time (IST), and every date of breaks, reminders and leaving is an IST date. No converting of class hours for
    overseas students.]
51. **Quota in a month with a break or a leaving date.** For holidays the quota stays 12 (your decision). A break or
    leaving is the student's own choice. [Legacy Scheduler's adjusted quota: classes inside the break, or after the leaving date, are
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

29. ✅ ANSWERED 2026-12-03 (owner: level 0 = not placed yet; set to 1 or 2 before scheduling — as built). Original question: **Level 0.** Students sometimes arrive as "level 0". Should level 0 be a real level (0–10, with its own coach and curriculum), or a temporary "not placed yet" state that is changed to 1 or 2 before scheduling?
30. **How often a student plays the Sunday tournament** (inside the 12 classes): every Sunday (≈4 tournaments + 8 normal classes), or a fixed number per month (e.g. 1 or 2)?
31. ✅ ANSWERED 2026-12-03 (owner: levels 3–10 one level apart only with an Admin's OK — as built). Original question: **Mixing for levels 3–10 in normal classes.** Levels 1 and 2 never mix. Legacy Scheduler lets a student join a class one level away when nothing else fits, only with the admin's OK. Keep that for levels 3–10, or never mix any level?
32. **Grand tournament day** (levels 3–6 and 7–10): does it count as one of the 12 classes? Do all regular classes that day move to other days (like a holiday) or only those of levels 3–10 (levels 1–2 keep their classes)? Time and which coaches run it?
33. **Weekday compensation tournament**: does the engine suggest it automatically for a missed class (as one Reschedule option), or does the admin create it and pick the students? Can it mix all levels (incl. 1–2) and all batch types?
34. **Demo quota**: use 12 for all 200 demo students (Individual, Squad and Group)?

28. **The two Super Admin accounts.** One may be a leftover `zz_test_` account from the live security suite. — *see the hand-over in PROGRESS.md for what the read-only check found; nothing is deleted without your OK.*

**Eighth round (ANSWERED 2026-11-22: owner "yes for all" — every default in brackets below is the decision) — Engine v2
(Group H, `docs/features/07_engine_v2.md`).**

65. ✅ ANSWERED (owner: yes, the default) — **Golden hour.** Which start time(s) do most parents want, per weekday? [7 PM on every weekday, as in Legacy Scheduler, editable in
    Settings → Engine; the policy can be switched off.]
66. ✅ ANSWERED (owner: yes, the default) — **Engine server size.** The new solver needs more CPU and memory than today's engine. [Measure on Render Starter first
    (H1 / H3); if the 07 §2 targets aren't met there, I show you the numbers and you decide whether to move to the next
    Render plan.]
67. ✅ ANSWERED (owner: yes, the default) — **Shadow period before switching to v2.** [Two built months compared side by side, as in Legacy Scheduler; you switch in Settings
    → Engine; v1 stays one click away.]
68. ✅ ANSWERED (owner: yes, the default) — **Seat on a break.** Clevermate frees the seat as soon as a break starts (requirement 15). Legacy Scheduler v2 holds it up to 14
    days. [Keep Clevermate's rule: free at once, never auto-resume; the returning student gets their old time first if it
    is free.]
69. ✅ ANSWERED (owner: yes, the default) — **Moving existing students to better times (07 §6 item 2).** [At most 3 moves a month, each student at most once in 3
    months, every move approved by an Admin, parents told by WhatsApp text.]
70. ✅ ANSWERED AGAIN 2026-12-02 (owner: "don't include the parents & students in this project. This will handle only by the coaches and chess academy people like admin, super admin") — **not built, ever**: Clevermate has no parent- or student-facing part. Earlier answer: (owner: yes, the default) — **Parent self-service link (07 §6 item 6).** A link parents open to give their times. [Not built until you say yes
    after the security review; until then Admins enter the answers, with a copyable WhatsApp question.]
71. ✅ ANSWERED (owner: yes, the default) — **Who sees hiring advice and what-if.** [Admins and Super Admins; coaches never.]
72. ✅ ANSWERED (owner: yes, the default) — **Engine and database in different regions** (engine Singapore, database Tokyo). [Keep them; H1 cuts the number of
    round trips first. If it is still slow, I show you the numbers before anything moves.]


**Ninth round (Group H phase H0, 2026-11-22) — engine rules found by the audit (`docs/features/07_H0_audit.md` §3 / §5).
Work continues with the default in brackets.**

73. ✅ ANSWERED 2026-11-22 (owner: "nothing should happen"; over the size limit only by a manual edit) — **Rules that can never be overridden.** Today every hard rule except "Student On Break" can be saved with a reason
    (that is how the 19 Nov Individual class got 2 students). [Never: one student in two classes on a day; a coach in two
    classes at once; batch types mixed; over the batch type's maximum; a class on a break day. With a reason (logged):
    one level apart, permission-only (morning) slot, outside a coach's hours, coach over the daily cap.]
74. ✅ ANSWERED 2026-11-22 (owner: yes, keep Fix round 1's rules) — **A break entered after its start date (back-dated).** CMG1001: break from 10 Nov entered on 21 Nov → quota 0 but 3
    classes kept. [Classes already given before the entry day stay and count; nothing new after the break start; the
    month's quota = those classes + the classes before the start.]
75. ✅ ANSWERED 2026-11-22 (owner: yes) — **Month quota with a finished break.** Today: 12 × calendar days not on break ÷ days in the month (differs from the
    student's routine in 325 of 567 checked cases). [12 minus the routine classes inside the break; make-ups only when
    the admin chooses them.]
76. ✅ ANSWERED 2026-11-22 (owner: "the most reasonable and perfect matching" — the best overall match, built in H3) — **Who goes first when two new students want the last seat?** Today: the lower student ID. [Strict-time students
    first, then the student with the fewest workable times, then the earlier joining date; from H3 the solver decides
    globally.]
77. ✅ ANSWERED 2026-11-22 (owner: yes — left as it is) — **The 19 Nov class** (Individual class with 2 students, one student twice that day — still in November). [Left as it
    is until you decide: undo the change, or keep it as an approved exception.]

**Tenth round (Group H phase H2, 2026-11-22) — rule book parity (`docs/features/07_H2_parity.md`). Work continues with
the default in brackets.**

78. ✅ ANSWERED 2026-11-22 (owner: both allowed; "Sunday we use only tournaments; if a student wants a class we create it manually") — **A tournament-eligible student joining a regular Sunday class.** Today's plan check refuses joining one but allows
    opening a new one (16 cases in the copy). [Allowed, as Clevermate's rule says: the Sunday tournament is a class of
    its own; one class a day still applies.]
79. ✅ ANSWERED 2026-11-22 (owner: yes — ask for a reason, then save) — **A manual add outside the student's weekly times.** Today's manual-edit check doesn't look at the times at all (34
    cases). [The rule book asks for a reason (logged), then saves.]

**Tenth round (Group H phase H1b, 2026-11-23) — egress budget (`docs/features/07_engine_v2.md` §4b). Work continues
with the default in brackets.**

80. ✅ ANSWERED 2026-11-23 (owner: **no**, "I don't want to waste the storage; store only the needed data") — **Keep every old draft run?** Built: only the newest run of a month is kept besides the published one; DECISIONS 2026-11-23 (Q80). Original question: Each month build stores the whole run and a baseline (~2.4 MB at 500 students) and none
    is ever removed: ~12 MB a month with 6 builds, the largest share of the database's growth (~30 MB a month; the free
    plan allows 500 MB). Published months, their baselines and the newest runs are never touched. [Keep everything for
    now; when the database passes 300 MB, keep the newest 3 draft runs and superseded baselines per month and remove older
    ones after showing you the list.]
81. ✅ ANSWERED 2026-11-23 (owner: free plan) — **Supabase plan.** The forecast after H1b is ~1.75 GB egress a month at 500 students / 20 coaches (free plan: 5 GB);
    Pro adds daily backups and no pausing. [Stay on the free plan; check Supabase → Usage → Egress two days after the
    deploy and at the end of the first full month; move to Pro before real data goes in if you want backups.]

**Ninth round (2026-11-23) — Group I (Student Profile, syllabus, lock timer).** The owner answered every other question in
chat; all answers are in `docs/features/08_student_profile_and_syllabus.md` §2. One default is still open:

82. ✅ ANSWERED 2026-11-23 (owner: "we just rescheduled that; it comes under attendance because that is too a class") — **Holiday-cancelled class in the profile's attendance %.** The holiday class is shown as "Holiday" and is not counted itself, but its make-up counts in the % like a regular class (present or absent). Built. Earlier default: [Shown as "Holiday": not absent, not in the %; its make-up
    shows as Compensatory.]


**Eleventh round (2026-11-23) — Group I, part I1 (page-lock timer).**

83. ~~**Heartbeat calls and the Netlify plan.**~~ **Answered 2026-11-23: Netlify is tight.** Heartbeats now go straight
    to Supabase (`lock_heartbeat`, ~1,800 Netlify calls a month instead of ~69,000; DECISIONS). Original question: While a locked page is visible it tells the server every third of its timer
    (10 s at the default 30 s). Assume 3 staff × 2 h a day: about 69,000 extra function calls a month and ~90 MB of
    Supabase egress (already in the 1.84 GB forecast). [Keep 30 s. If the Netlify plan's function allowance is tight, set
    the pages to 1 min, which halves the calls.]

**Twelfth round (2026-11-23) — Group I, part I3a (profile attendance).**

84. ✅ ANSWERED 2026-11-23 (owner: yes; "attendance is only for the absolute schedule, not for the compensation") — **Two class statuses beyond your list.** "Cancelled" and "Not recorded yet" stay; the make-up of an *absence* is shown but not counted in the %, and the absence stays in it. Built. Original question: (a) A class cancelled for coach leave or by an Admin, which is not a holiday. (b) A past class the coach never submitted. [Shown as **"Cancelled"** and **"Not recorded yet"**. Neither counts in the real attendance %, and Academy tournament / demo classes are shown but not in it either.]

**Thirteenth round (2026-11-24) — Group H phase H3 (Engine v2 in shadow mode). Work continues with the default in
brackets.**

85. ✅ ANSWERED 2026-11-24 (owner: yes) — Apply and Engine version "v2" are switched on (`ENGINE_V2_APPLY`); v1 stays the default and drafts only. Original question: **Apply Engine v2's plan before the switch-over check?** H3 built "Apply this plan" (a draft month is rebuilt with v2
    and saved only if it is exactly the plan you saw; never a published month; audited) and Engine version "v2", but
    both are switched off (`ENGINE_V2_APPLY`), because Q67 says two built months are compared side by side first.
    [Keep them off: use Settings → Engine rules → Engine version **Shadow** and "Compare v1 and v2" for two months; H8
    switches Apply and v2 on after you have seen both.]
86. ✅ ANSWERED 2026-11-24 (owner: "just focus on building only") — no plan change now; the numbers stay in RESULTS.md for later. Original question: **Render plan for Engine v2** (Q66: measure first, then you decide). Measured on made-up academies, one laptop core
    limited like Render: **200 new students in one build — 2.8 s on a full core, 4.7 s like Starter (0.5 CPU), 32 s like the
    free plan (0.1 CPU); 1,000 new students — 22 s / 42 s / 4.4 min.** The 07 §2 targets (200 < 10 s, 1,000 < 60 s) are met
    at Starter speed, not at free-plan speed. A normal month places a few dozen students (seconds on either plan), builds
    and comparisons are queued tasks (no page waits on them), and a comparison runs both engines. [Stay on the free plan
    for now; if you move the engine to a paid plan anyway (the free hours ran out on 2026-11-23), Starter meets the
    targets.]

**Fourteenth round (2026-11-24) — Group H phase H4 (golden hour, waiting lists, swaps). Work continues with the default in
brackets.**

87. ✅ ANSWERED 2026-11-24 (owner: "yes — once a student gets the schedule, that schedule is permanent, almost 99 %") — a booked offer becomes the student's permanent time: the engine carries it into the next months by itself (built with H5). Original question: **After a waiting-list offer, the next months.** An accepted offer books the rest of the current month in the new class.
    The next months are planned from the student's own times. [Default: after booking, set the student's 1st-choice
    time (Students → the student → Preferred times) to the new time so the next builds keep it; the booking message
    reminds you. Say if the engine should do this by itself.]
88. ✅ ANSWERED 2026-11-24 (owner: "ok") — v1 stays unchanged; the golden hour works in Engine v2 only. Original question: **Golden hour in today's engine (v1).** The golden-hour policy (held seats, premiums, waiting-list pressure) works in
    Engine v2 only, so it applies to the months built with Engine version "v2" (or shown by Compare in "shadow"). [Keep
    v1 unchanged until the switch-over (H8): v1 has no global view, so a held seat there would only leave seats empty.]

**Fifteenth round (2026-11-24) — Group H phase H5 (events, fast repair, whole-class Reschedule). Work continues with the default in
brackets.**

89. ✅ ANSWERED 2026-11-24 (owner: yes) — for a month not built yet, also declare the leave in Schedule → Holidays (scope: some coaches); the Coach away form says so. Original question: **Coach away in a month not built yet.** "Coach away" finds substitutes in built months only. [For a month not built yet, also
    declare the leave in Schedule → Holidays (scope: some coaches) so the build skips that coach; the Coach away form says so. Say if
    the build should take substitutes for coach-away days by itself.]
90. ✅ ANSWERED 2026-11-24 (owner: yes) — safe repairs (they only add classes and move nobody) apply by themselves, audited, with Undo; built with "Fix all safe ones" in H6 part 2. Original question: **A repair that only adds classes and moves nobody** ("safe": a new student placed, a returning student's old time). [Still
    applied by an Admin one at a time; H6 adds "Fix all safe ones" with one Undo. Say if such repairs should apply by themselves.]

**Sixteenth round (2026-11-24) — Group H phase H6 part 1 (Action Center v2, the page). Work continues with the default in brackets.**

91. ✅ ANSWERED 2026-11-24 (owner: yes, 7 days). Original question: **What counts as "This week" in the Action Center.** A student with **no class at all in the next 7 days**, or a problem dated in the next 7 days.
    [Use 7 days. Say if you want another number, or if a student should be there as soon as their next class is more than 3 days away.]

92. **Long planning tasks and Build month (H9 upgrade 4, 2026-12-02).** Demand forecast, Months ahead and Hiring advice run on the engine's one task queue; a Demand forecast is ~5 minutes at 200 students, and a Build month pressed meanwhile waits for it. [keep one queue — a second worker risks Render Starter's 512 MB; run the forecast at a quiet time. Alternatives: a paid plan with more memory and a second worker for read-only planning, or fewer trial coaches (1 instead of 3)]

**Seventeenth round (2026-12-02) — Group J phase J1 (Compensation Management backend). Work continues with the default in brackets.**

93. ✅ ANSWERED 2026-12-02 (owner: "free class comes first, then same coach") — as built in J1. Original question: **Group / Squad compensation: free seats first, or the student's own coach first?** The brief asks for both "existing coach
    first" and "search the whole month for vacant seats first, only then propose new slots". When the student's coach has no free
    seat, the two disagree: a free seat in another coach's class on the 27th, or a new class with their own coach on the 7th?
    [Free seats first (anywhere in the month), the own coach first among seats and again among new classes — no class is opened
    while a seat is free, as the engine already does. Say "coach first" to make a new class with the own coach rank above a
    seat with another coach.]
94. ✅ ANSWERED 2026-12-02 (owner: "no, it's not a monthly quota … if the student goes to a tournament, we need to give the class, so it should leave the explicit factor") — read as: a compensation class is an explicit, separate factor owed to the student, NOT part of the month's quota, so it must never make the student "over quota" or hide the classes they are owed. Built in J5: an attended request class brings its own allowance in the quota function (migration `20261216000000`), so it never makes the student "over quota". Original question: **Do a compensation request's classes use the month's quota when attended?** Today every "C" class deducts one when attended
    (an absence's C class nets out, because the missed class never deducted). Classes owed from an earlier month, given through a
    request, would then push the student's month over the quota ("over quota" flag, #3). [Unchanged for now: they count like
    any attended class. Say "yes, extra" and J5 adds each request's given classes to that month's allowance in the quota
    function (as a make-up moved in from another month already does), so remaining and "over quota" stay right.]

**Eighteenth round (2026-12-02) — Group J phase J3 (Vacant Batch Management backend). Work continues with the default in brackets.**

95. ✅ ANSWERED 2026-12-02 (owner: "if that for monthly quota problem, then yes. if it for additional class over a monthly quota, then no") — a SUGGESTED fill (it covers classes the month was missing) becomes the student's time from now on; a manual override (an extra class) is this month only. Built. Original question: **Does a vacant-batch fill carry into the next months?** A booked waiting-list offer becomes the student's permanent weekly time
    (Q87). A student put into a vacant batch (suggested or override) gets the rest of THIS month only. [This month only — the next
    month's build plans the student from their own times as usual. Say "permanent" and J4 marks fills like the offers.]
96. ✅ ANSWERED 2026-12-02 (owner: "yes, manual override is possible with claiming the violation") — a manual override may go outside the student's own times when the Admin acknowledges the violation (the reason is kept). Built for that one rule; level, batch type, capacity, one class a day and breaks still refuse. Original question: **Manual override outside the student's own times?** The override lifts only the quota filter: a batch at a time outside the
    student's stated times is refused ("outside the student's times"). [Refuse — update the student's times (Students → Preferred
    times) first, or add the one class in the Day Planner with a rule exception. Say "allow with a reason" to let the override
    pass the times rule too.]
**Nineteenth round (2026-12-02) — Group H, H9 upgrade 5 (learning from history). Work continues with the default in brackets.**

97. ✅ ANSWERED 2026-12-02 (owner: "go with your suggestion") — the card stays visible, read-only. Original question: **Keep the "Learned from your decisions" card visible?** Measured on made-up academies, the scoring weights change the recommended fix for at most 3 % of students, so weight suggestions will be rare; strictness suggestions appear once parents refuse or accept other times. [keep it visible, read-only — it only suggests with clear evidence. Say "hide it" to show it only once the academy has 6 months of decisions]
98. ✅ ANSWERED 2026-12-02 (owner: "do whatever") — the unused list is no longer shown in Engine policy (its saved values are kept; nothing read them). Original question: **Two lists of "weights".** Settings → Engine policy shows weights (`policy.weights`) that no engine code reads; the weights that rank the options are Engine settings → scoring weights (the ones the learning card changes). [leave both for now; say "remove the unused list" to drop it from Engine policy, or "make the solver use it" for a new engine task]

**Twentieth round (2026-12-03).** Answered: 3, 5, 7, 8, 9, 10, 11, 29, 31 (all as built; 9 = Resend). The other items without a ✅ keep the default in brackets, as built (owner: "ask the unanswered questions" — the open business rules were asked; the rest were settled by what has been built since). Q28: no zz_test account exists on the live project (checked 2026-12-03: two Super Admins, FENRIC and Harish_B; no orphaned login).

99. **Should every coach scheduling rule need the Settings PIN?** Today only *Who may teach a level* (priority order) asks for it; a coach's hours, limits and Scheduler links are edited on Coaches without the PIN (staff only, audited). [Default: as built — no PIN on Coaches; found in the 2026-12-04 code review.]
100. **May coaches change their own teaching hours without an Admin's approval?** Built: yes — Profile → *My teaching hours* saves at once (audited; the engine uses it from the next build; existing classes do not move). The alternative is a request the Admin approves. [Default: as built.]
101. **The demo academy's coach names** (`web/scripts/demo/data.ts`, seeded on the live project on 2026-12-03) are ordinary first names, some shared with real staff. Should the demo seed use clearly fictional names? Changing it now would stop `seed:demo --remove` from finding the demo logins already created, so it waits until the demo data is cleared. [Default: unchanged until the live demo data is cleared; then rename.]
