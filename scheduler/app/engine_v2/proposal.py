"""
The proposal of an Engine v2 run (Group H, H3): a change set in plain words, built from two builds of the same month
with the same data — today's engine (v1, "before") and Engine v2 ("after"). Nothing is applied here.

  kpis_before / kpis_after   the same numbers for both builds (shadow.month_kpis)
  changes                    per student and weekly time: classes v2 adds (op "enroll") or v1 had and v2 doesn't
                             ("unenroll"); new weekly classes v2 opens ("open_class")
  students                   who gets a different schedule: classes before → after, the routine in words, the reason
                             (why short, or what was chosen) and up to 2 alternatives of a different kind
  students_moved             students the engine did NOT place this month whose classes would change — always empty
                             in H3 (only new students, top-ups and reschedules are placed; everyone else is replayed)
  messages                   the WhatsApp texts the change would need (each parent of a student with a new schedule;
                             each coach whose classes change) — names and times only, nothing else
  signature_v1 / _v2         fingerprints of both builds: Apply writes v2's build only if a fresh build still has the
                             same fingerprint (otherwise the data changed: compare again)
Sizes are capped (a few hundred lines at most), so reading a proposal stays small.
"""
import hashlib
import json
from collections import defaultdict
from datetime import date, datetime
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.engine.time_utils import parse_time_to_minutes

MAX_STUDENTS = 300
MAX_CHANGES = 600
MAX_MESSAGES = 300
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def signature(classes: Iterable[Dict[str, Any]]) -> str:
    """Fingerprint of a build: every class (date, time, coach) with its students. Same build = same fingerprint."""
    rows = sorted((str(c.get("date")), str(c.get("time_slot")), str(c.get("coach_name")), tuple(sorted(c.get("student_ids") or [])))
                  for c in classes)
    return hashlib.sha1(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()[:16]


def _weekday(d: str) -> str:
    return date.fromisoformat(d[:10]).strftime("%A")


def _short(slot: str) -> str:
    from app.engine_v2.explain.explain import short_time
    m = parse_time_to_minutes(slot)
    return short_time(m) if m is not None else str(slot)


def _seats(res: Dict[str, Any]) -> Dict[str, Dict[Tuple[str, str, str], List[str]]]:
    """student -> (weekday, time, coach) -> dates."""
    out: Dict[str, Dict[Tuple[str, str, str], List[str]]] = defaultdict(lambda: defaultdict(list))
    for c in res.get("scheduled_classes") or []:
        d = str(c.get("date"))[:10]
        key = (_weekday(d), str(c.get("time_slot")), str(c.get("coach_name")))
        for sid in c.get("student_ids") or []:
            out[sid][key].append(d)
    return out


def _routine(groups: Dict[Tuple[str, str, str], List[str]]) -> str:
    from app.engine_v2.explain.explain import days_text
    by_time_coach: Dict[Tuple[str, str], List[str]] = defaultdict(list)
    for (wd, slot, coach), _dates in groups.items():
        by_time_coach[(slot, coach)].append(wd)
    parts = sorted(by_time_coach.items(), key=lambda kv: (min(WEEKDAYS.index(w) for w in kv[1]), parse_time_to_minutes(kv[0][0]) or 0))
    return "; ".join(f"{days_text(days)} {_short(slot)} with {coach}" for (slot, coach), days in parts) or "no classes"


def _class_keys(res: Dict[str, Any]) -> Dict[Tuple[str, str, str], Dict[str, Any]]:
    """(date, time, coach) -> the class, to tell an existing class from a new one and to describe new weekly classes."""
    return {(str(c.get("date"))[:10], str(c.get("time_slot")), str(c.get("coach_name"))): c for c in res.get("scheduled_classes") or []}


def build_proposal(month: str, v1: Dict[str, Any], v2: Dict[str, Any], kpis_before: Dict[str, Any], kpis_after: Dict[str, Any],
                   v2_infos: List[Dict[str, Any]], students: List[Any], level_mixing: Optional[str] = None) -> Dict[str, Any]:
    names = {s.student_id: (s.student_name or s.student_id) for s in students}
    placer_ids = {sid for info in v2_infos for sid in (info.get("students") or {})}
    info_of: Dict[str, Dict[str, Any]] = {}
    for info in v2_infos:
        for sid, st in (info.get("students") or {}).items():
            info_of[sid] = st
    a, b = _seats(v1), _seats(v2)
    cls_v1, cls_v2 = _class_keys(v1), _class_keys(v2)
    changed = sorted(sid for sid in set(a) | set(b) if {k: sorted(v) for k, v in a.get(sid, {}).items()} != {k: sorted(v) for k, v in b.get(sid, {}).items()})
    changes: List[Dict[str, Any]] = []
    people: List[Dict[str, Any]] = []
    moved: List[str] = []
    messages: List[Dict[str, str]] = []
    coach_new: Dict[str, set] = defaultdict(set)          # coach -> new weekly class times
    coach_gone: Dict[str, set] = defaultdict(set)         # coach -> weekly times today's engine would teach, v2 not
    coach_people: Dict[str, Dict[str, set]] = defaultdict(lambda: defaultdict(set))  # coach -> student -> times added
    month_word = datetime.strptime(month, "%Y-%m").strftime("%B")

    # New weekly classes v2 opens (a class v1 doesn't have at that date, time and coach)
    new_weekly: Dict[Tuple[str, str, str], List[str]] = defaultdict(list)
    for key, c in cls_v2.items():
        if key not in cls_v1 and not c.get("tournament"):
            new_weekly[(_weekday(key[0]), key[1], key[2])].append(key[0])
    for (wd, slot, coach), ds in sorted(new_weekly.items(), key=lambda kv: (kv[0][2], WEEKDAYS.index(kv[0][0]), parse_time_to_minutes(kv[0][1]) or 0)):
        sample = cls_v2[(sorted(ds)[0], slot, coach)]
        changes.append({"op": "open_class", "weekday": wd, "time": slot, "coach": coach, "level": sample.get("student_level"),
                        "batch_type": sample.get("batch_type"), "dates": sorted(ds)})
        coach_new[coach].add((WEEKDAYS.index(wd), parse_time_to_minutes(slot) or 0, f"{wd[:3]} {_short(slot)}"))
    gone_weekly: Dict[Tuple[str, str, str], List[str]] = defaultdict(list)
    for key, c in cls_v1.items():
        if key not in cls_v2 and not c.get("tournament"):
            gone_weekly[(_weekday(key[0]), key[1], key[2])].append(key[0])
    for (wd, slot, coach), ds in sorted(gone_weekly.items(), key=lambda kv: (kv[0][2], WEEKDAYS.index(kv[0][0]), parse_time_to_minutes(kv[0][1]) or 0)):
        changes.append({"op": "no_class", "weekday": wd, "time": slot, "coach": coach, "dates": sorted(ds)})
        coach_gone[coach].add((WEEKDAYS.index(wd), parse_time_to_minutes(slot) or 0, f"{wd[:3]} {_short(slot)}"))

    for sid in changed:
        before, after = a.get(sid, {}), b.get(sid, {})
        if sid not in placer_ids:
            moved.append(sid)
        for key in sorted(set(before) | set(after), key=lambda k: (WEEKDAYS.index(k[0]), parse_time_to_minutes(k[1]) or 0, k[2])):
            add = sorted(set(after.get(key, [])) - set(before.get(key, [])))
            drop = sorted(set(before.get(key, [])) - set(after.get(key, [])))
            if add:
                existing = all((d, key[1], key[2]) in cls_v1 for d in add)
                changes.append({"op": "enroll", "student_id": sid, "weekday": key[0], "time": key[1], "coach": key[2], "dates": add,
                                "class": "existing" if existing else "new"})
                coach_people[key[2]][names.get(sid, sid)].add((WEEKDAYS.index(key[0]), parse_time_to_minutes(key[1]) or 0, f"{key[0][:3]} {_short(key[1])}"))
            if drop:
                changes.append({"op": "unenroll", "student_id": sid, "weekday": key[0], "time": key[1], "coach": key[2], "dates": drop})
        st = info_of.get(sid) or {}
        n_before = sum(len(v) for v in before.values())
        n_after = sum(len(v) for v in after.values())
        expl = st.get("explanation") or {}
        gap = (st.get("gap") or {}).get("text")
        if n_after > n_before:
            why = f"{n_after - n_before} more classes with the new engine." + (f" Still short: {gap}" if gap else "")
        elif n_after < n_before:
            why = gap or ("Fewer classes: other students who were further behind needed those seats more "
                          "(the new engine gives the next seat to whoever is furthest behind, never by registration order).")
        else:
            why = ("The same number of classes at other times or with another coach: the month fits better as a whole "
                   "(joining existing classes, the coach list, the time choices)." + (f" Short: {gap}" if gap else ""))
        people.append({"student_id": sid, "name": names.get(sid, sid), "classes_before": n_before, "classes_after": n_after,
                       "quota": st.get("quota"), "before": _routine(before), "after": _routine(after), "why": why,
                       "alternatives": (expl.get("alternatives") or [])[:2], "placed_by_engine": sid in placer_ids})
        if after and sid in placer_ids:
            first_date = min(d for v in after.values() for d in v)
            first_name = str(names.get(sid, sid)).split()[0]
            messages.append({"to": "parent", "student_id": sid,
                             "text": f"{first_name}'s chess classes in {month_word}: {_routine(after)}, from "
                                     f"{date.fromisoformat(first_date).strftime('%d %b').lstrip('0')}."})
    def few(items, n=4) -> str:
        words = [x[2] for x in sorted(items)]
        return ", ".join(words[:n]) + (f" (+{len(words) - n} more)" if len(words) > n else "")
    for coach in sorted(set(coach_new) | set(coach_gone) | set(coach_people)):
        bits = []
        if coach_new.get(coach):
            bits.append(f"new class times {few(coach_new[coach])}")
        people_now = coach_people.get(coach) or {}
        if people_now:
            who = [f"{name} ({few(times, 3)})" for name, times in sorted(people_now.items())]
            bits.append("students added: " + ", ".join(who[:4]) + (f" (+{len(who) - 4} more)" if len(who) > 4 else ""))
        if coach_gone.get(coach):
            bits.append(f"no longer {few(coach_gone[coach])}")
        messages.append({"to": "coach", "coach": coach, "text": f"{coach}, your {month_word} classes: " + "; ".join(bits) + "."})

    more = sum(1 for p in people if p["classes_after"] > p["classes_before"])
    fewer = sum(1 for p in people if p["classes_after"] < p["classes_before"])
    pb, pa = kpis_before.get("classes_placed"), kpis_after.get("classes_placed")
    summary = (f"Engine v2 would place {pa} of {kpis_after.get('classes_needed')} classes (today's engine: {pb}). "
               f"{len(people)} students get a different schedule ({more} with more classes, {fewer} with fewer); "
               f"{len(new_weekly)} new weekly class times. "
               + ("Nobody the engine did not place this month is moved." if not moved else f"{len(moved)} other students would change: check before applying."))
    return {
        "proposal_id": f"P_{month}_{signature(v2.get('scheduled_classes') or [])[:8].upper()}",
        "month": month, "level_mixing": level_mixing, "created_at": datetime.now().isoformat(timespec="seconds"),
        "summary": summary, "kpis_before": kpis_before, "kpis_after": kpis_after,
        "kpi_changes": {k: (kpis_after.get(k) - kpis_before.get(k)) for k in ("classes_placed", "students_fully_placed", "students_with_0",
                                                                               "one_student_group_squad_classes", "classes_under_minimum", "hard_rule_findings")
                        if isinstance(kpis_after.get(k), (int, float)) and isinstance(kpis_before.get(k), (int, float))},
        "counts": {"students": len(people), "more": more, "fewer": fewer, "new_weekly_classes": len(new_weekly), "changes": len(changes),
                   "moved": len(moved)},
        "changes": changes[:MAX_CHANGES], "students": people[:MAX_STUDENTS], "students_moved": moved[:MAX_STUDENTS],
        "messages": messages[:MAX_MESSAGES], "truncated": len(changes) > MAX_CHANGES or len(people) > MAX_STUDENTS or len(messages) > MAX_MESSAGES,
        "signature_v1": signature(v1.get("scheduled_classes") or []), "signature_v2": signature(v2.get("scheduled_classes") or []),
        "needs_approval": True, "safe": False,
    }
