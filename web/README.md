# Clevermate — web app (front end + API)

The Clevermate web app: React front end, Express / Netlify API and Supabase migrations. Started from the coach-workspace app; see ../docs for the merged design.
(the original daily batch tracker, stats and WhatsApp report, plus a syllabus section). Admins manage
coaches, view everyone's classes and syllabuses, and delete classes behind a 4-digit PIN. A shared
**Students** list keeps every student's chess.com / lichess IDs, Clevermate level (1–10), joining date
and assigned coach.

One login can hold several roles: an Admin or Super Admin can also be a **Coach** (shown as
"Super Admin + Coach"), with the same ID and password.

> This is an **independent copy**. It uses its own Supabase project and never connects to the original
> app's database or deployment.

---

## Roles

| Capability | Super Admin | Admin | Coach |
|---|:-:|:-:|:-:|
| Own workspace: classes, syllabus, documents, WhatsApp report | ✅ | ✅ | ✅ |
| View all coaches, classes, syllabuses, availability | ✅ | ✅ | ❌ |
| Create Coach / Admin accounts, reset passwords, activate/deactivate | ✅ | ✅ | ❌ |
| Edit or delete any coach's classes, delete an entire month | ✅ | ✅ | ❌ |
| Restore deleted classes (archive), read audit log | ✅ | ✅ | ❌ |
| Change anyone's role (Coach ↔ Admin ↔ Super Admin), change PIN, coach deletion permissions | ✅ | ❌ | ❌ |
| Delete own classes with PIN | ✅ | ✅ | ✅ (if enabled) |
| Delete own entire month with PIN | ✅ | ✅ | only if enabled by Super Admin |
| See students (Current + Past), their chess.com / lichess IDs, level, coach | ✅ | ✅ | ✅ |
| See the General Curriculum (Level + Entire views) | ✅ | ✅ | ✅ |
| Rename levels; add, edit, delete and reorder curriculum topics | ✅ | ✅ | ❌ |
| See Weekly Class Reports of every coach, search a student's last class | ✅ | ✅ | ✅ |
| Add, edit, delete reports on the Weekly Class Reports page (coaches keep using My Workspace) | ✅ | ✅ | ❌ |
| Add, edit, remove (→ Past Students) and restore students | ✅ | ✅ | ❌ |

All of this is enforced in the database (Row Level Security + `SECURITY DEFINER` functions) and in the
server API — not just by hiding buttons.

---

## Setup (new Supabase project)

1. **Create a new Supabase project** (do *not* reuse the original one). In **Authentication → Sign In / Providers**
   turn **off** "Allow new users to sign up". Only admins create accounts.
2. **Configure environment**: `cp .env.example .env` and fill in the values (see comments in the file).
3. **Install**: `npm install`
4. **Create the database schema** (tables, RLS policies, functions, storage bucket):
   ```bash
   npm run db:migrate
   ```
   *(Alternative: paste `supabase/migrations/*.sql` into the Supabase SQL Editor.)*
5. **Create the first Super Admin and store the deletion PIN** (hashed):
   ```bash
   npm run bootstrap -- --username SUPERADMIN --name "Master Admin"
   ```
   The one-time password is printed once in the terminal. You must change it on first login.
   Then **remove `DELETE_PIN` from `.env`**. Bootstrap only stores a PIN when none exists yet, so running
   it again never replaces a PIN that a Super Admin has changed in **Admin → Settings**.
   *Forgotten PIN (emergency):* put a new 4-digit `DELETE_PIN` in `.env`, run
   `npm run bootstrap -- --reset-pin`, then remove the line again (the reset is written to the audit log).
6. **Run**: `npm run dev` → http://localhost:3000

### Creating accounts
Sign in as the Super Admin → **Admin Dashboard → Coaches → Create Coach** (or **Admins → Create Admin**).
Enter a name, a unique Coach ID (e.g. `PRAKASH01`) and an initial password (or leave it empty to generate one),
then share the login details with the coach. They must set their own password at first sign-in.

Usernames are mapped internally to `<id>@accounts.clevermate.invalid` for Supabase Auth; this address
is never shown and can't receive email. Forgotten passwords are reset by an Admin.

---

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Express + Vite dev server on port 3000 |
| `npm run build` / `npm start` | Production build (`dist/` = public site, `server-dist/` = server) and start |
| `npm run lint` | TypeScript type-check |
| `npm run db:migrate` | Apply `supabase/migrations` to the database in `SUPABASE_DB_URL` (refuses other projects) |
| `npm run bootstrap` | Create the first Super Admin + store the PIN hash |
| `npm run test:security` | End-to-end security tests against the real project (needs `npm run dev` running) |
| `npm run test:security:pin` | The same, plus the deletion-PIN checks (asks for the PIN at a hidden prompt) |

**Database changes** live in `supabase/migrations/` and are applied in filename order (`npm run db:migrate`,
or paste each new file into the Supabase SQL Editor). Every file is safe to run more than once.

**Tests and the deletion PIN:** the PIN is known only to the Super Admins, so `npm run test:security` skips the
few checks that need the *correct* PIN. To include them, a Super Admin runs `npm run test:security:pin` and types
the PIN at the hidden prompt: it isn't shown on screen, saved to a file or kept in the command history.
Don't put the PIN in `.env` or inside a typed command (PowerShell saves typed commands to a history file).
The tests never print it. To test the live site instead of localhost, first run
`$env:TEST_API_BASE = 'https://<your-site>.netlify.app'` (PowerShell).

---

## Students

**Students** (top bar) is available to every account:

- **Current Students** and **Past Students** tabs, each with search (name, chess.com ID, lichess ID, coach),
  level and coach filters ("My students" for coaches) and sorting. Students are listed Level 1 → 10 by default
  (A–Z by name within each level).
- Each student: name, chess.com ID, lichess ID (both optional — a pasted profile link is accepted), joining
  date, Clevermate level 1–10 and assigned coach. Clicking an ID opens the profile; "games" opens their games.
- **Remove** moves a student to Past Students (they leave the current list; every detail is kept and the
  leaving date is recorded). **Restore** brings them back. Students can never be permanently erased.
- Two current students can't share a chess.com or lichess ID.
- Only Admins and Super Admins can make changes — enforced by the database (RLS + column grants), and every
  change is recorded in the audit log.

---

## General Curriculum

One official curriculum: **Levels 1–10** (numbers are permanent; names are editable) and their topics.

- **Level Curriculum**: one card per level. Admins and Super Admins can rename a level and add, edit, delete and
  **drag to reorder** topics (within their own level only). Every change asks *Cancel / Confirm Update* and is then
  published to everyone as a numbered version (and written to the audit log). If two people change it at the same
  moment, the second one is told to refresh instead of overwriting.
- **Entire Curriculum**: all levels in one list, with search and expand / collapse. Both views read the same data.
- Open screens pick up a newly published version within 30 seconds (or when you return to the tab).

**Syllabus Covered** in the class form (My Workspace): *Search Curriculum* (default — search or pick a level, select
several topics) or *Others – Enter Manually*. Each class stores the topic **and a copy of its name and level**, so
renaming or deleting a curriculum topic later never changes old reports. Manual topics never change the curriculum.

## Weekly Class Reports

Every coach's daily class entries, Sunday → Saturday: Previous / Current / Next week and a calendar. Each day lists
one card per student (grouped by coach): student, coach, date, time, syllabus covered, homework. Several students in
one class are typed with commas (`Arjun, Kavin`); names in the Students list are recognised and suggested.
Search a student to see their **last class** and earlier ones. The page refreshes every minute.

---

## Deployment (Netlify)

1. Create a **new** Netlify site from this repository/branch (don't attach it to the original site).
2. Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   (mark the secret key as *secret* / functions-only). `SUPABASE_DB_URL` and `DELETE_PIN` are not needed on Netlify.
3. Build command `vite build`, publish directory `dist` (already in `netlify.toml`). All `/api/*` routes are
   served by `netlify/functions/api.mts`, which shares its code with the local Express server.
4. In Supabase → Authentication → URL Configuration, set the Site URL to the new Netlify URL.

Any Node host also works: `npm run build && npm start` (set `TRUST_PROXY=1` behind a reverse proxy).

---

## Security summary

- **Secrets**: only `VITE_*` values reach the browser. The service-role key lives only in the server/function.
- **Database**: RLS on every table; anon has no access; coaches see only their own rows; role checks via
  `SECURITY DEFINER` helpers; column grants stop users writing `deleted_at`; a trigger protects the last Super Admin.
- **Deletion PIN**: bcrypt hash in a table no user can read; checked inside the database; 5 wrong attempts
  → 15-minute lock; never logged or returned. Deletions are soft (archive with configurable retention + restore).
- **Storage**: private bucket; files live under `<coach uid>/…`; only the owner (and staff, read-only) can access them;
  HTML/scripts can't be uploaded.
- **API**: bearer-token auth on every admin route, role re-checked server-side, input validation, rate limiting,
  no CORS (same-origin only), JSON-only errors without internals.
- **Headers**: CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy.
- **Students**: everyone signed in can read; only Admin / Super Admin can write; no delete permission exists, so
  removed students are kept as Past Students. Coaches see other coaches' names only (no contact details).
- **Audit log**: account creation/updates/activation, coach roles, password resets, class deletions/restores,
  student changes (added, edited, moved to Past, restored), settings and PIN changes.
