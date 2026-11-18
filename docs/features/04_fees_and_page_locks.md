# Feature 04 — Fees Management + Super-Admin page locks

## A. Fees — requirements (from the owner)
- Dedicated, **optional** Fees page (a module that can be switched off in Settings; off = hidden, data kept).
- Rows = students; columns = January–December checkboxes (paid for that month).
- Each student's fee is individually configurable (₹5,000 for one, ₹10,000 for another). No fixed fee structure.
- Admin/Super Admin mark paid with: amount paid, payment date, optional remarks. Status can be updated/corrected with audit history. Fields optional wherever sensible.
- Dashboard: total students, paid count, not-paid count, total collected, total pending, monthly collection summary.
- Pie chart: green = paid, red = pending, percentage + student count each; updates instantly when a checkbox changes.
- Revenue = sum of **actual amounts paid**; pending = each student's **own configured fee** minus paid. Never a common fixed fee.
- Monthly payment history per student and month (amount, date, month, year, status); view previous months/years; no duplicate payment for the same month unless recorded as a separate instalment; history preserved when a student's fee changes.

### Design
```
fee_plans(id, student_id, monthly_fee numeric(12,2) ≥ 0, currency default 'INR', effective_from date, created_by, created_at)
  -- fee for month M = latest plan with effective_from ≤ first day of M  (history kept, never overwritten)
fee_payments(id, student_id, year, month 1–12, instalment_no default 1, amount numeric(12,2) null, paid_on date null,
             remarks, status active|voided, voided_reason, created_by, created_at, updated_by, updated_at)
  UNIQUE (student_id, year, month, instalment_no) WHERE status='active'
fee_audit(...)  -- INSERT only: action, actor, student, year, month, before jsonb, after jsonb, at
```
- Month cell states: **Paid** (sum of active instalments ≥ fee) green ✓ · **Partial** amber · **Unpaid** red/empty · **No fee set** grey · **Not enrolled** (before joining date / after leaving) hatched, excluded from pending.
- Clicking a cell opens a small popover: amount (pre-filled with the month's fee), date (default today), remarks, "+ add instalment". Unticking = void with reason (never delete).
- Year switcher; "Fee" column editable (creates a new `fee_plan` effective from a chosen month).
- Dashboard numbers come from one SQL view/function for the selected year/month so the table and the pie never disagree. Pie: Chart.js or Recharts, colours from tokens (success/danger), labels "Paid 18 (72%)" / "Pending 7 (28%)".
- Coaches: no access at all. Fee data never appears in student list APIs, exports or other dashboards (Today shows totals only when the Fees page is unlocked for that session).
- Receipts (PDF) and reminders are **out of scope** for now (OPEN_QUESTIONS).

## B. Protected pages — requirements (from the owner)
- Three independent locks: **Contacts**, **Student Records (Achievements)**, **Fees**. Each has its own toggle and its own PIN (all three different).
- **Group G (2026-11-18, prompt.md requirement 16): a fourth lock, Settings** — the whole Settings page (every tab) and every
  settings API, incl. account management (Users). Same feature: own PIN (different from the other three), unlock session,
  Lock now, forgot PIN to the owner Super Admin only, every attempt audited; Super Admins need the PIN too; it can be turned
  ON only after its PIN is set; anyone the Super Admin gives the PIN to (Admins included) may unlock it. Details:
  `ARCHITECTURE_PLAN.md` §9 Step 9, `DECISIONS.md` 2026-11-18 (Group G).
- Toggle ON → that page requires its PIN before any content. OFF → normal role permissions.
- Only **Super Admin** can enable/disable locks, set/change PINs and authorise access. Admins and Coaches can't change them. Super Admin may share a PIN with selected Admins.
- No bypass via direct URL, refresh, API calls, settings changes or frontend edits.
- **Forgot PIN** → recovery request goes ONLY to the registered Super Admin email (set during first Super Admin registration); reset requires verification through that email; never to Admin/Coach emails.
- PINs hashed with strong hashing, never plaintext. Lock enforced on the backend. No sensitive data in responses before authorisation. Audit: PIN changes, lock changes, successful access, failed attempts, recovery requests. Session-based authorisation + failed-attempt rate limits. Locks independent.

### Design
- PIN: 6 digits (4 allowed? → OPEN_QUESTIONS; default 6), hashed with `crypt(pin, gen_salt('bf', 12))` as manager's delete PIN does; compare in a SECURITY DEFINER function; the three PINs must differ (check on set by comparing against the other hashes).
- **Unlock = server session**: `POST /api/locks/:page/unlock {pin}` → on success creates `page_unlock_sessions` row (user, page, expires_at = now + 30 min idle / 8 h max) and returns an opaque token stored in an **httpOnly, Secure, SameSite=Strict cookie** scoped per page. Refresh keeps access while valid; logout, role change, PIN change or lock toggle revokes all sessions for that page.
- Every endpoint that returns contacts / records / fees data runs `requirePageAccess(page)` middleware: role check → if lock enabled, valid unlock session for this user + page → else **423 Locked** with no data. The tables have no SELECT policy for `authenticated`, so the Supabase anon client can't read them directly either.
- Super Admin: does the Super Admin also need the PIN? **Yes by default** (protects an unattended logged-in screen); setting "Super Admin bypasses PIN" can be added later.
- Rate limit: 5 failed attempts per user per page → 15 min cooldown; 20 per IP per hour; reuse manager's `pin_attempts` table. Every attempt audited (success/fail, IP hash, user agent short).
- Recovery: `POST /api/locks/:page/forgot` (any logged-in staff may *request*) → email with a single-use token link (hash stored, 30 min expiry) sent **only** to the Super Admin's verified recovery email → the link opens a reset page that also requires the Super Admin to be logged in → set new PIN → all unlock sessions revoked → audit + confirmation email. Mailer pluggable; dev prints to console.
- Settings → **Security** tab (Super Admin only; route + API refuse others): three cards, each: toggle, "Set / Change PIN" (asks current PIN or login password re-entry), last changed, recent access log.
- `security_audit` (INSERT only): lock_enabled/disabled, pin_set/changed/reset, unlock_success, unlock_failed, rate_limited, recovery_requested/completed.

## Acceptance
- [ ] Fee ₹5,000 and ₹10,000 students: pending = sum of their own fees for unpaid months; collected = actual amounts (partial counted).
- [ ] Fee change from July keeps Jan–Jun pending/collected unchanged.
- [ ] Duplicate payment for same month without "new instalment" → refused.
- [ ] Lock ON: direct URL, refresh before unlock, and raw API call all return no data; wrong PIN ×5 → cooldown; correct PIN → access; PIN of Fees doesn't open Contacts.
- [ ] Admin calling lock/PIN endpoints → 403. Recovery email never goes to anyone but the Super Admin address.
