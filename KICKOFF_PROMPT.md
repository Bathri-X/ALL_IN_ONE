# Paste this into Claude Code after opening the Clevermate folder

---

Read `CLAUDE.md`, then `docs/ARCHITECTURE.md`, `docs/NAVIGATION.md`, `docs/ROADMAP.md` and all of `docs/features/`. The two legacy projects are in `legacy/manager` and `legacy/mkca` (read-only reference).

Start implementing Clevermate now, following `docs/ROADMAP.md` phase by phase, beginning with Phase 0.

Important instructions:
1. Do not wait for clarification on doubts or pending ideas. Use the defaults in `docs/OPEN_QUESTIONS.md` and keep going.
2. Begin implementation immediately using the requirements in `docs/features/`.
3. Create the new pages and integrate their features properly with the shared modules, database, authentication, roles, permissions and UI.
4. All pages must work together consistently — no isolated implementations or duplicate functionality (one student list, one coach list, one "Finish class" form, one audit viewer).
5. Remove the MKCA / Mighty Knight names and theme. Use the neutral design-token system from `CLAUDE.md` so the final UI can be swapped in later without rebuilding pages.
6. Follow proper database relationships, security, validation and audit logging everywhere they are required.
7. If a requirement has several interpretations, choose the safest, most logical, reversible option and record it in `docs/DECISIONS.md`.
8. Keep the architecture flexible so upcoming clarifications can be added without rebuilding finished modules.

Execution: inspect both legacy codebases first, then implement. Do not stop at planning. After each phase run lint, the scheduler tests and the security tests, fix what fails, update `docs/PROGRESS.md`, and continue with the next phase. I will send clarifications while you work — fold them into the ongoing work.

The Supabase project is NOT set up yet. Until I give you the keys: do everything that doesn't need it (Phase 0 rename + new UI shell + design tokens + page placeholders, writing all migrations and server code, porting the scheduler with its tests on SQLite/temp DB). Don't invent keys or connect to the old Supabase project. When a step really needs the database, list exactly what you need from me in `docs/PROGRESS.md` and continue with other work.

Never write to `legacy/`, never open the live MKCA database except as a read-only copy, and never commit `.env` files or databases.

---
