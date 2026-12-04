# 07 · H2 — Rule book parity report (Group H, 2026-11-22)

The new rule book (`scheduler/app/engine_v2/rules/`, 30 rules, every hard rule once) against today's checks, on real
candidate placements of a **read-only data copy** (data version 5662, December 2026, "today" = 22 Nov 2026). Command:
`python -m bench.rule_parity --db <copy>`. Nothing was changed; the copy was deleted afterwards.

| Comparison | Candidates | Agree | Disagree |
|---|---:|---:|---:|
| **Plans** — today's plan checks (`_PlanContext` date filter, `evaluate_hard_feasibility` to join a class, `check_new_class_feasibility` for a new class) vs the rule book in engine mode. Every active student × every usable date × every academy start that day × every coach of the student's level (+ one coach of another level) | **108,566** | 108,550 | **16** |
| **Manual edits** — today's per-class check (`validate_all_rules_for_occurrence`, hard findings, as the Day Planner and change sets run it) vs the rule book in manual mode. Every active student added to up to 40 upcoming classes | **7,960** | 7,926 | **34** |

Left out of the plan comparison on purpose (today's plan checks don't have them; reported for the solver): "published
month" (the engine never rebuilds one) and "the month's count" (plans are made for owed classes).

Not exercised by this data (no case in the copy, covered by `tests/test_h2_rule_book.py` instead): academy holiday, coach
leave, mixed mode (the academy runs Straight), temporary changes, strict times (no confirmed preferences yet).

## Every disagreement — for the owner to decide

### D1 · A tournament-eligible student joining a regular Sunday class (16 candidates)
Example: CMG3001 (Level 3, Group), Sunday 27 Dec 2026, 12 PM, joining the existing Level 3 class of the level's coach.

* **Today:** refused when **joining** a regular Sunday class ("Sunday is their tournament day"), but **allowed** when a new
  Sunday class is opened for the same student — the two checks disagree (`suggestion_engine.evaluate_hard_feasibility`
  is not limited to Legacy Scheduler's profile; `_PlanContext.sunday_tournament_student` is).
* **Rule book:** allowed — Clevermate's own rule: the Sunday tournament is a class of its own, so a regular Sunday class
  is fine on any other Sunday (and "one class a day" still keeps them out of a second class on the tournament Sunday).
* **Default (used until you decide):** the rule book's answer — allowed. → Q78

### D2 · A manual add outside the student's weekly times (34 candidates)
Example: CMG10001 (Level 10, Group) added to a Tuesday 8 Dec 6 PM Level 10 Group class; the student's weekly times don't
include that hour.

* **Today:** the manual-edit check never looks at the student's weekly times: saved without a word.
* **Rule book:** "Inside the student's times" is a hard rule that an admin may override **with a reason** (logged).
* **Default (used until you decide):** the rule book's answer — asked for a reason, then saved. → Q79

## How the rule book will be used
Built and tested in H2; **not yet wired into today's engine** (v1's answers stay exactly as they are — H1's proof
stands). From H3 the new solver uses it for every placement; the validator, previews, the Day Planner and manual edits
switch to it with the v1 → v2 switch (Settings → Engine version), once D1 / D2 are decided. The engine already answers
`POST /api/v2/rules/check` for one class, and Settings → Engine rules shows the rule book in plain words.
