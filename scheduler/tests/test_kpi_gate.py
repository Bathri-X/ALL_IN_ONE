"""
Group H, H9 upgrade 11: the KPI regression gate (07 §6 item 11). CI runs this file with the rest of the suite, so a change that
makes the schedules worse than the last accepted benchmark (bench/kpi_baseline.json) fails the build, naming the numbers.
  * the gate itself: a drop is caught (v1 exactly; v2 beyond a 1 % / 1-student margin), a rule broken or a coach over a limit
    always fails, a run the wall-clock safety limit stopped is "can't judge", never pass or fail
  * the three scenarios against the accepted benchmark (≈ 1.5 min in all)
To accept better numbers: python -m bench.kpi_gate --update --reason "…" (and commit the file with the change that earned them).
Made-up academies only.
"""
import pytest

from bench.kpi_gate import SCENARIOS, compare, load_baseline, run


def test_the_gate_catches_a_drop():
    base = {"classes_placed": 900, "classes_needed": 1000, "students_fully_placed": 60, "students_with_0": 8,
            "one_student_group_squad_classes": 100, "classes_under_minimum": 300, "hard_rule_findings": 0,
            "coach_days_over_in_a_row": 0, "coach_weeks_over_week_max": 0}
    ok = dict(base, deterministic=True)
    assert compare("v1", ok, base) == ("pass", [])
    assert compare("v1", dict(ok, classes_placed=901), base)[0] == "pass", "better is fine"
    verdict, why = compare("v1", dict(ok, classes_placed=899), base)
    assert verdict == "fail" and why == ["classes_placed: 900 -> 899"], "v1 is exact"
    assert compare("v2", dict(ok, classes_placed=891), base)[0] == "pass", "v2: within 1 % of the classes needed"
    assert compare("v2", dict(ok, classes_placed=889), base)[0] == "fail"
    assert compare("v2", dict(ok, students_with_0=10), base)[0] == "fail", "two more students with no class"
    assert compare("v2", dict(ok, hard_rule_findings=1, classes_placed=999), base) == ("fail", ["hard_rule_findings: 1 (must be 0)"])
    assert compare("v2_coach_limits", dict(ok, coach_days_over_in_a_row=1), base)[0] == "fail"
    assert compare("v2", dict(ok, classes_placed=100, deterministic=False), base)[0] == "cant_judge"


def test_the_baseline_covers_every_scenario():
    base = load_baseline()
    assert set(base["numbers"]) == set(SCENARIOS) and base["reason"] and base["accepted_on"]
    for name, nums in base["numbers"].items():
        assert all(nums[k] == 0 for k in ("hard_rule_findings", "coach_days_over_in_a_row", "coach_weeks_over_week_max")), name


@pytest.mark.parametrize("name", sorted(SCENARIOS))
def test_no_drop_below_the_accepted_benchmark(name, fresh_db, monkeypatch):
    monkeypatch.setenv("MK_FAKE_NOW", "2030-02-25T09:00")       # as `python -m bench.kpi_gate`
    now = run(name)
    verdict, why = compare(name, now, load_baseline()["numbers"][name])
    if verdict == "cant_judge":
        pytest.skip(f"{name}: {why[0]}")
    assert verdict == "pass", f"{name} got worse than the accepted benchmark (bench/kpi_baseline.json): {'; '.join(why)}"


from tests.test_absolute_v3_rules import fresh_db  # noqa: E402,F401
