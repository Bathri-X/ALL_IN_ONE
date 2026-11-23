"""
A read never writes (optimisation pass, 2026-11-22).

GET /api/schedule/latest/active used to save the whole run back (about 1 MB) on EVERY view of an out-of-date draft.
The save bumped the data version, so every open screen reloaded and called it again: a refresh loop per open tab that
also emptied every version-keyed cache. The read now only reports the draft as out of date.
"""
from tests.test_absolute_v3_rules import api, fresh_db, student  # noqa: F401


def test_viewing_a_stale_draft_reports_it_and_writes_nothing(api):
    from app.storage.database import data_version_token, get_latest_schedule_for_month_db, save_single_student_db
    from tests.test_admin_review_fixes import _future_month_setup

    _future_month_setup()
    built = api.post("/api/schedule/run", json={"year": 2030, "month": 4})
    assert built.status_code == 200, built.text
    save_single_student_db(student("LATE1", "Beginner 1"))  # master data changed after the build: the draft is stale

    before_row = get_latest_schedule_for_month_db("2030-04")
    before_token = data_version_token()
    for _ in range(3):
        r = api.get("/api/schedule/latest/active?month=2030-04")
        assert r.status_code == 200, r.text
        assert r.json()["is_stale"] is True
        assert "out of date" in r.json()["stale_reason"]
    assert data_version_token() == before_token, "a read must not write (no data-version bump, no refresh loop)"
    after_row = get_latest_schedule_for_month_db("2030-04")
    assert after_row == before_row, "the stored run is untouched by a read"
