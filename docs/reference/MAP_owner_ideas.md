# MAP — Owner ideas, requests and decisions (as of 2026-12-04)

Sources: `docs/DECISIONS.md` (entries marked "(Owner)"), `docs/OPEN_QUESTIONS.md`, `docs/PROGRESS.md`, `docs/ROADMAP.md`,
`docs/features/01–09`, `docs/fixes/ROUND_1_manual_testing.md`, `docs/reference/OWNER_REQUIREMENTS_2026-11-23.md`, `CLAUDE.md`.
claude-mem memory search was attempted but the worker was unreachable ("could not complete this request"), so nothing here
comes from it. DECISIONS.md, PROGRESS.md and FEATURE_MAP.md are very large, so they were read by entry and heading, not
word for word. Where they differ, the newest decision wins.
Status key: **B** built · **P** partly · **N** not built · **R** rejected/dropped · **H** on hold. "Built" means the code and
docs say so. Several items still wait for push or deploy (PROGRESS.md headings).

## 1. Chronological timeline (owner-originated only)

| Date | Request / decision (quote where recorded) | Status |
|---|---|---|
| 2026-11-15 | Merge Legacy Manager + Legacy Scheduler into **Clevermate**, remove the legacy branding, neutral tokenised UI, legacy read-only (CLAUDE.md rules 1–10, ROADMAP phases 0–9) | B (phases 0–9 ✅ PROGRESS §Phase 0–9; live part of Phase 9 needs Supabase) |
| 2026-11-16 | Missed classes are compensated only through Action Center → Absences (Reschedule / Hold / Cancel). No carry-over. **C** badge (Q2, Q4) | B (features/05) |
| 2026-11-16 | Holidays button: any dates, engine suggests compensation, admin reviews first | B |
| 2026-11-16 | No parent portal, no WhatsApp/SMS reminders, no PDF receipts (Q13) | R (by design) |
| 2026-11-16 | Import no Legacy Scheduler people. Import only curriculum + settings. Demo = 200 students A1–J20 + 10 coaches | B (`seed-demo.ts`, importer `--people` refused) |
| 2026-11-16 | FIDE ID + Classical/Rapid/Blitz ratings. Optional gender (M/F). Each level's coach runs that level's tournaments. No coordinator (Q6) | B |
| 2026-11-16 | Batch types Individual=1, Squad=4 (replaces Limited), Group=7–8. Hours Mon–Sat 5–9 PM, Sun 9–3. Optional 6–8 AM morning slots | B |
| 2026-11-16 | Availability presets come from the academy hours | B |
| 2026-11-16 | Every tournament uses one class of the quota, deducted on approved attendance | B |
| 2026-11-16 | Work split into groups A–F, each with a model/effort, stopping with a hand-over after each group | B (process) |
| 2026-11-16 | Accept Q16 (C marker separate from "Changed"), Q19, Q20 (existing = in a published month), Q22 | B |
| 2026-11-16 | **Quota = 12 classes a month for every student**. Never set per student | B |
| 2026-11-16 | Sunday tournaments for every eligible student, own level only. Levels 1–2 never mix and never play. Every Sunday (Q30). No level 0 (Q29) | B (engine-built from 2027-01) |
| 2026-11-16 | Weekday tournaments = mixed-level compensation tournaments. Offered via Reschedule; admin decides (Q33) | B |
| 2026-11-16 | Grand tournament monthly (L3–6, L7–10), 7–8:30 PM, counts as 1 of the 12, any coach, L1–2 unaffected (Q32) | B |
| 2026-11-16 | Q21: no nightly purge and no permanent delete (Restore kept). Q25: a 6 AM class is arranged whenever a student asks | B. Q21 later partly superseded on 2026-11-18 and 2026-12-04 |
| 2026-11-16 | Two engine modes on build, **Straight / Mixed** | B |
| 2026-11-16 | Demo split of batch types at random (fixed seed), quota 12 (Q34) | B |
| 2026-11-16 | Student who can't play the Sunday tournament gets a regular class only. Manual weekday tournament on request | B |
| 2026-11-16 | **Clevermate ID** for every student. An absence is shown everywhere ("Absent — batch, date time"). Q35–Q38 | B |
| 2026-11-16 | Work rule: "read docs in order, ask the owner about any doubt first, build only after the owner's OK" | Process |
| 2026-11-16 | Q39–Q41: the demo stays a realistic stress test. Engine on Render Singapore | B. Hosting later moved to Railway |
| 2026-11-17 | Engine on Render Starter from `integration-expansion`, manual deploy. A temporary demo admin is allowed for browser tests | Superseded (Railway, MEMORY) |
| 2026-11-17 | Demo assistant coaches "<Coach>_Assist" per level as second choice | B |
| 2026-11-17 | Holidays/festival leave cancels classes; **quota stays 12**; every student gets make-ups | B |
| 2026-11-17 | Engine-built Sunday tournaments start **Jan 2027**. Each is 1 h at 9, 10 or 11 AM | B (config version + audit) |
| 2026-11-17 | Option for demo attendance (`seed:demo --attendance`). Run it only when the owner says so (Q42) | B (not run) |
| 2026-11-17 | Q42–Q46: no holiday by time slot; tournaments only in a built month; Nov/Dec Sundays stay regular | B |
| 2026-11-17 | Registration fields, FIDE rating history, four student actions (Convert · Change preference time · Break · Student left) (features/06, quoted word for word §"Owner's original request") | B (Group E 7a) |
| 2026-11-17 | Q47: three FIDE formats, each with its own ID + rating. Q48: ID format `CM`+type+level+3 digits (CMI1001) | B (+ `db:reissue-ids`) |
| 2026-11-17 | Q49–Q54: Credit is a typed number, staff only. IST. Legacy Scheduler-adjusted quota for break / leaving months. Group E on Opus xhigh | B |
| 2026-11-17 | Step 7a DB plan "ok". "run db:migrate" | B |
| 2026-11-18 | Group G: five role combinations, attendance approvers (2–3 Admins), Settings PIN lock. Q56–Q63 | B |
| 2026-11-18 | "finish every test", which led to the race test on throwaway local Postgres | B (`test:race`, CI `concurrency`) |
| 2026-11-18 | Q64: coaches keep their own syllabus docs and class logs in My Workspace | B |
| 2026-11-18 | Past coaches + delete a past coach (Super Admin) | B |
| 2026-11-18 | "when a role changes it should impact everywhere" / "if I change anyone it should change dynamically" | B (coach = active coach profile; `accounts_version` live refresh) |
| 2026-11-18 | Delete any account that has left. Owner login SUPERADMIN → **FENRIC** | B |
| 2026-11-18 | One-time audit reset before go-live (explicit request) | B (done once) |
| 2026-11-21 | Manual testing report (fixes/ROUND_1): 502 on Convert/Left, break shown as regular, dates before joining, coach counts, coach filter, Batches refresh. R1–R4 defaults accepted. "Latest batch wins" live repair | B (resync queue, `repair:engine-sync`, `check:integrity`) |
| 2026-11-22 | **Engine v2** (Group H): "the engine is very slow". Speed first, then port Legacy Scheduler Engine v2 beside v1. Multi-branch excluded | B (H0–H9 complete 2026-12-03) |
| 2026-11-22 | Q65–Q72 "yes for all": golden hour 7 PM, two shadow months before the switch, break frees the seat at once, ≤3 moves a month and each student once in 3 months, no parent link, hiring/what-if for admins | B |
| 2026-11-22 | "it's not optimised, remove the things that keep repeating unwanted" | B (optimisation pass 2026-11-23) |
| 2026-11-22 | Q73 "nothing should happen": never-overridable rules (student 2 classes a day, coach double, mixed batch types, break day) | B |
| 2026-11-22 | Q74/75 "yes … think logically": quota with a break = planned minus the classes the break removes | B |
| 2026-11-22 | Q76 "the most reasonable and perfect matching" for the last seat. Q77: the 19 Nov class stays | B (H3 solver) |
| 2026-11-22 | Q78: "Sunday we use only tournaments; if a student wants a class we create it manually". Q79: manual add outside the student's times needs a reason | B (v2) |
| 2026-11-23 | **OWNER_REQUIREMENTS doc**: (1) page-lock timer 15 s/30 s/1 min, (2) multi-branch, (3) intelligent reschedule, (4) Student Profile panel, syllabus donut, attendance, tournaments, level targets, (5) integration | (1) B I1 · (2) **H on hold** · (3) B H5–H6 · (4) B I2–I4 + gap fix 11-26 · (5) B |
| 2026-11-23 | CLAUDE.md rule 5 amended: coaches may see the academic profile through the coach-safe route only | B |
| 2026-11-23 | Syllabus done = Finished + approved attendance. "Other" topic. Admin "Mark as learned" with Undo. Level changes stay manual | B |
| 2026-11-23 | Profile attendance is per month and real. Tournaments = outside events only, every result counts, level target editable | B |
| 2026-11-23 | Egress: Supabase 12.5 GB on a 5 GB plan, so phase H1b. Budget raised to **4 GB/month** at 500 students / 20 coaches | B (`egress.test.ts`) |
| 2026-11-23 | Q80 "store only the needed data": old drafts deleted | B |
| 2026-11-23 | Q81: Supabase free plan for now. Move to a **new Supabase project in Singapore, same data** | B (`copy:project`) |
| 2026-11-23 | Q82/Q84: a holiday make-up counts in attendance %; an absence make-up does not ("attendance is only for the absolute schedule") | B |
| 2026-11-23 | Q83 "Netlify is tight": heartbeats and profile go straight to Supabase | B |
| 2026-11-24 | Q85: Engine v2 Apply on before H8. Q86 "just focus on building only" (no plan change). Q87: a booked waiting-list offer is permanent. Q88 "ok" (golden hour in v2 only). Q89 "yes". Q90: safe repairs apply by themselves. Q91 "yes" (this week = 7 days) | B |
| 2026-11-24 | Live data has deliberately built problem cases. "never tune the engine to them" | Rule |
| 2026-11-25 | "leave the render and netlify, develop everything first": no deploys while building | Superseded by later deploys to Railway |
| 2026-12-02 | Group J: Compensation Management + Vacant Batch Management (features/09, brief verbatim §4) | B (J1–J5) |
| 2026-12-02 | Q93 "free class comes first, then same coach". Q94 "it's not a monthly quota … it should leave the explicit factor". Q95 "if that for monthly quota problem, then yes; if additional … no". Q96 "yes, manual override is possible with claiming the violation" | B |
| 2026-12-02 | Learning from history: "suggestions only". Q97 "go with your suggestion". Q98 "do whatever" | B |
| 2026-12-02 | **Staff and coaches only**: "don't include the parents & students in this project". H9 upgrade 6 (parent links) dropped | R |
| 2026-12-02 | "run the migrations, commit and push to both repositories, next is H9 upgrade 10". "yes both" | B |
| 2026-12-03 | Known gaps: "any Android or iPhone, tab or iPad should show perfectly; 4 to 5 connections simultaneously should work; a font size adjustment … and font styles; change the engine to V2 for everyone; remove the zz Super Admin id; ask the unanswered questions". Text prefs "per person" | B (prefs, ≥16 px fields, engine write lock, v2 live). **P**: signed-in pages not checked on real devices. No zz account existed |
| 2026-12-03 | Q3, 5, 7, 8, 10, 11, 29, 31 answered as built. Q9 = **Resend** | B |
| 2026-12-03 | Slow saves: move Railway services to Singapore (owner action) | **B** (owner moved both services to Singapore, 2026-12-04) |
| 2026-12-04 | "a button to delete existing coaches permanently … Clear all data should delete the entire data except the coaches … keep Curriculum". Super Admin + PIN, delete the audit too ("delete it too"), "hidden snapshot" | B (migration applied; push and deploy pending) |
| 2026-12-04 | "Forgot PIN e-mails can't be sent yet … it should be in Settings, we use the PIN to open Settings, so it is safe" | B (mail_settings, AES-GCM; push and deploy pending) |

## 2. By area (summary)
- **Brand/UI**: neutral tokens until the owner supplies the final branding (Q12 open). Text size and font per person. Mobile and tablet must look perfect (partly).
- **Scheduling engine**: Straight/Mixed modes, quota 12, Sunday tournaments, grand/weekday tournaments, never-override rules, Engine v2 live for everyone, golden hour, waiting lists, churn budget, safe auto-repairs, learning that only suggests, KPI gate.
- **Attendance/quota/compensation**: approvers, the C marker, holiday quota stays 12, compensation outside the quota (Q94), free seat first (Q93), vacant-batch fill permanent only when it covers a quota shortfall (Q95).
- **Students**: Clevermate ID format, four actions, FIDE per format, profile panel open to coaches (academic data only), syllabus rules, attendance %, outside tournaments + level targets.
- **Security**: 6-digit PINs, Super Admins need them too, lock timer, Settings lock, coaches get no contact/fee/notes data, audit append-only except Clear all / coach purge.
- **Ops/hosting**: Netlify tight (now Railway), egress 4 GB/month, Supabase free plan, new Singapore project, Railway region move pending, mail via Resend in Settings.
- **Rejected / on hold**: parent portal, SMS/WhatsApp reminders, PDF receipts, parent self-service links, multi-branch (on hold), backup-coach robustness (measured with no gain, not shipped), fairness across months (built, off by default).

## 3. Still open (OPEN_QUESTIONS.md items without ✅; the bracketed default is what is built)
Q12 final branding/logo/fonts [neutral] · Q15 hosting plan / cold start · Q17 meaning of automatic-mode tournaments · Q18 per-level rules on 10 levels
· Q21 permanent deletes (partly answered by the 2026-11-18 and 2026-12-04 deletes) · Q25 morning slots in the demo · Q27 weekday conversion: who is affected
· Q28 two Super Admins (checked: FENRIC + Harish_B, no zz account) · Q30/32/33/34 (answered in DECISIONS, not ticked in OPEN_QUESTIONS)
· Q42–Q46 (accepted 11-17, not ticked) · Q49–Q54 (accepted, not ticked) · Q92 long planning tasks block Build month on the single queue
· fixes R1–R4 (accepted 11-21). Engineering still open: H9 upgrade 7 part 2 (live solver model), fair sharing inside the date-by-date placer, signed-in device test (needs a temporary live Admin), Railway → Singapore, push and deploy of the 12-03 and 12-04 work, `MAIL_*` / Settings mail key.

## 4. How the owner likes work done (recurring)
- Work phase by phase. Stop with a hand-over after each group/phase and wait for "ok". The model and effort are named per group.
- Ask doubts first, as numbered questions with a built default in brackets. Short answers ("yes for all", "do whatever", "go with your suggestion") accept the default.
- Plain language, no jargon. The owner tests by hand and sends word-for-word reports (fixes/ROUND_1).
- Changes must appear everywhere at once without reloading ("impact everywhere", "change dynamically", every page in step).
- Cost-conscious: "Netlify is tight", egress budgets, "store only the needed data", no plan upgrades now ("just focus on building only").
- Measure, don't guess. Never tune the engine to the live problem data. Use made-up academies. Keep v1/v2 switches reversible.
- Suggestions over automation for judgement calls, except safe add-only repairs.
- Staff-only product. No parent/student features.
- The owner applies migrations and deploys (or OKs Claude to). Railway builds from a second repo. Push to both repositories when asked.
- Strong security: PIN on everything sensitive, Super Admin also enters PINs, audit on everything.
