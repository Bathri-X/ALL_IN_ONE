# Clevermate

Chess academy management: scheduling, coach workspace, attendance with approval and monthly quotas, students & coaches, curriculum, class reports, achievements, fees, and Super-Admin page locks.

| Folder | What |
|---|---|
| `web/` | React + TypeScript + Tailwind front end, Express / Netlify API (`web/server`), Supabase migrations |
| `scheduler/` | Python FastAPI scheduling engine (private service, called only by `web/server`) |
| `scripts/migrate-legacy/` | one-off importers from the two legacy systems into the new Supabase project |
| `docs/` | architecture, navigation, roadmap, feature specs, decisions, progress |

Quick start (see `CLAUDE.md` for every command):

```bash
cd web && npm install && npm run dev            # http://localhost:3000
cd scheduler && pip install -r requirements.txt && python -m pytest -q -p no:cacheprovider
```

Status and what is still needed from the owner: `docs/PROGRESS.md`.
