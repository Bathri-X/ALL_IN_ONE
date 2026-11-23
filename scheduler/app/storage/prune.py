"""
One-off clean-up of schedule storage (owner 2026-11-23, Q80: keep only the needed data).

    python -m app.storage.prune            dry run: how many old draft runs / superseded baselines and how many MB
    python -m app.storage.prune --apply    delete them

Uses the same database the engine uses (SCHEDULER_DB_URL, else the local file). Never deletes a Finalized (published)
run, an Active or Draft baseline, the newest run of a month, or the 2 newest superseded baselines of a month.
"""
import json
import sys

from app.storage.database import prune_storage_db

if __name__ == "__main__":
    print(json.dumps(prune_storage_db(apply="--apply" in sys.argv), indent=2))
