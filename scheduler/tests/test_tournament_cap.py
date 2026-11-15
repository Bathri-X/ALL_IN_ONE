"""
Every tournament (Sunday and the Friday 5:30 PM Intermediate 2 tournament) holds up to 20 students.
The regular-class split must leave tournaments alone, and the tournament split must cover Friday too.
"""
from app.config import DEFAULT_CONFIG
from app.engine.batch_builder import ClassMember, EngineClass
from app.engine.scheduler import _is_tournament_class, _split_oversized_regular, _split_oversized_tournaments
from app.models.coach import CoachModel


def _tournament(date, day, time_slot, coach, n, level):
    cls = EngineClass(class_id=f"T_{date}_{coach}", date=date, day=day, start_min=17 * 60 + 30,
                      time_slot=time_slot, coach_name=coach, protected=True, origin="recurring")
    for i in range(n):
        cls.add_member(ClassMember(f"S{i:03d}", f"Student {i}", level, "G"), placed=False)
    return cls


def test_friday_tournament_is_a_tournament():
    cls = _tournament("2026-11-06", "Friday", "05:30 PM", "ARSHATH", 12, "Intermediate 2")
    assert _is_tournament_class(cls, DEFAULT_CONFIG)


def test_regular_split_keeps_friday_tournament_up_to_20():
    cls = _tournament("2026-11-06", "Friday", "05:30 PM", "ARSHATH", 12, "Intermediate 2")
    _split_oversized_regular([cls], [CoachModel(coach_name="ARSHATH")], DEFAULT_CONFIG, {})
    assert len(cls.members) == 12


def test_friday_tournament_over_20_is_split():
    cls = _tournament("2026-11-06", "Friday", "05:30 PM", "ARSHATH", 25, "Intermediate 2")
    classes = [cls]
    _split_oversized_tournaments(classes, [CoachModel(coach_name=n) for n in ("ARSHATH", "PRAKASH", "SARAVANAN")],
                                 DEFAULT_CONFIG)
    assert len(cls.members) <= DEFAULT_CONFIG.tournament_rules.max_size == 20
    assert sum(len(c.members) for c in classes) == 25
    assert all(len(c.members) <= 20 for c in classes)
