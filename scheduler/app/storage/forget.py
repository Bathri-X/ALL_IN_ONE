"""
Clevermate force delete (owner 2026-12-04): the engine FORGETS deleted people.

When Clevermate deletes a coach or a student permanently, the engine's own stored data still names them: batch rosters
and trainers, every month plan (baseline), every saved run, the change overlay and the assignments layer. Building or
republishing a month from that data would bring their classes back. forget_people_db() removes them everywhere:

  * a class taught by a forgotten coach is dropped; a batch they trained keeps its students and gets no trainer
  * a forgotten student is taken out of every class, roster and student list; a class left with nobody in it is dropped
    (tournaments are kept: they are not about one student)
  * change records about only them, assignments of their classes, the engine's recycle-bin copies of them and the
    old-coach history rows are deleted

Students and coaches themselves live in Clevermate (on Postgres the engine reads them through views), so they are
already gone there. Running it twice changes nothing the second time.
"""
from __future__ import annotations

import json
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from app.storage.database import clear_read_cache, get_connection, get_db_path, init_db, note_local_write, using_postgres

STUDENT_LIST_KEYS = ("student_ids", "affected_student_ids")


def _norm(v: Any) -> str:
    return str(v or "").strip().upper()


class _Scrubber:
    def __init__(self, students: Iterable[str], coaches: Iterable[str]):
        self.students: Set[str] = {_norm(s) for s in students if _norm(s)}
        self.coaches: Set[str] = {_norm(c) for c in coaches if _norm(c)}

    def coach_gone(self, name: Any) -> bool:
        return bool(self.coaches) and _norm(name) in self.coaches

    def student_gone(self, sid: Any) -> bool:
        return bool(self.students) and _norm(sid) in self.students

    def _is_class(self, d: Dict[str, Any]) -> bool:
        return "class_id" in d and ("coach_name" in d or "student_ids" in d)

    def _class_dropped(self, before: Dict[str, Any], after: Dict[str, Any]) -> bool:
        if self.coach_gone(before.get("coach_name")):
            return True
        had = [x for x in (before.get("student_ids") or []) if x]
        now = after.get("student_ids")
        is_tournament = bool(before.get("is_tournament") or before.get("tournament"))
        return bool(had) and isinstance(now, list) and not now and not is_tournament and any(self.student_gone(x) for x in had)

    def scrub(self, obj: Any) -> Tuple[Any, bool]:
        """(the value without the forgotten people, changed?)"""
        if isinstance(obj, dict):
            return self._scrub_dict(obj)
        if isinstance(obj, list):
            return self._scrub_list(obj)
        return obj, False

    def _scrub_dict(self, d: Dict[str, Any]) -> Tuple[Dict[str, Any], bool]:
        out: Dict[str, Any] = {}
        changed = False
        for k, v in d.items():
            # maps keyed by a student code (compensation_for, per-student views) or by a coach name (per-coach views)
            if self.student_gone(k) or (isinstance(v, (dict, list)) and self.coach_gone(k)):
                changed = True
                continue
            if (k in STUDENT_LIST_KEYS or k.endswith("_student_ids")) and isinstance(v, list):
                kept = [x for x in v if not self.student_gone(x)]
                changed |= len(kept) != len(v)
                out[k] = kept
                continue
            nv, ch = self.scrub(v)
            changed |= ch
            out[k] = nv
        if "fixed_trainer" in out and self.coach_gone(out.get("fixed_trainer")):
            out["fixed_trainer"] = "Unassigned"
            changed = True
        if changed:
            for count_key, list_key in (("student_count", "student_ids"), ("student_count", "students")):
                if count_key in out and isinstance(out.get(list_key), list):
                    out[count_key] = len(out[list_key])
                    break
        return out, changed

    def _scrub_list(self, items: List[Any]) -> Tuple[List[Any], bool]:
        out: List[Any] = []
        changed = False
        for item in items:
            if isinstance(item, str) and self.student_gone(item):
                changed = True
                continue
            if isinstance(item, dict):
                if self._is_class(item) and self.coach_gone(item.get("coach_name")):
                    changed = True
                    continue
                if "student_id" in item and not self._is_class(item) and self.student_gone(item.get("student_id")):
                    changed = True
                    continue
                new, ch = self._scrub_dict(item)
                if self._is_class(item) and ch and self._class_dropped(item, new):
                    changed = True
                    continue
                changed |= ch
                out.append(new)
                continue
            new, ch = self.scrub(item)
            changed |= ch
            out.append(new)
        return out, changed


def _loads(text: Optional[str]) -> Any:
    if not text:
        return None
    try:
        return json.loads(text)
    except Exception:
        return None


def _scrub_json_columns(cur, s: _Scrubber, table: str, key: str, cols: List[str], counts: Dict[str, int]) -> None:
    cur.execute(f"SELECT {key}, {', '.join(cols)} FROM {table}")
    for row in cur.fetchall():
        updates: Dict[str, str] = {}
        for c in cols:
            value = _loads(row[c])
            if value is None:
                continue
            new, ch = s.scrub(value)
            if ch:
                updates[c] = json.dumps(new, separators=(",", ":"))
        if updates:
            sets = ", ".join(f"{c} = ?" for c in updates)
            cur.execute(f"UPDATE {table} SET {sets} WHERE {key} = ?", (*updates.values(), row[key]))
            counts[table] = counts.get(table, 0) + 1


def forget_people_db(student_ids: Iterable[str] = (), coach_names: Iterable[str] = (), db_path: Optional[str] = None) -> Dict[str, Any]:
    """Removes the given student codes and coach names from every stored engine structure. Returns what changed."""
    s = _Scrubber(student_ids, coach_names)
    counts: Dict[str, int] = {}
    if not s.students and not s.coaches:
        return {"changed": counts, "students": [], "coaches": []}
    target = db_path or get_db_path()
    init_db(target)
    conn = get_connection(target)
    cur = conn.cursor()
    try:
        # Batches: rosters, trainer, and the columns kept beside the JSON
        cur.execute("SELECT batch_id, data_json FROM batches")
        for row in cur.fetchall():
            b = _loads(row["data_json"])
            if not isinstance(b, dict):
                continue
            new, ch = s.scrub(b)
            if ch:
                cur.execute("UPDATE batches SET data_json = ?, student_ids_json = ?, fixed_trainer = ? WHERE batch_id = ?",
                            (json.dumps(new), json.dumps(new.get("student_ids") or []), new.get("fixed_trainer"), row["batch_id"]))
                counts["batches"] = counts.get("batches", 0) + 1

        # Saved runs and month plans
        _scrub_json_columns(cur, s, "schedules", "schedule_id", ["data_json"], counts)

        cur.execute("SELECT id, students_data_json, classes_data_json, baseline_exceptions_json FROM absolute_baselines")
        for row in cur.fetchall():
            sets: Dict[str, Any] = {}
            for c in ("students_data_json", "classes_data_json", "baseline_exceptions_json"):
                value = _loads(row[c])
                if value is None:
                    continue
                new, ch = s.scrub(value)
                if ch:
                    sets[c] = json.dumps(new, separators=(",", ":"))
                    if c == "students_data_json" and isinstance(new, list):
                        sets["student_count"] = len(new)
                    if c == "classes_data_json" and isinstance(new, list):
                        sets["class_count"] = len(new)
                        sets["student_class_count"] = sum(len(x.get("student_ids") or []) for x in new if isinstance(x, dict))
            if sets:
                cur.execute(f"UPDATE absolute_baselines SET {', '.join(f'{k} = ?' for k in sets)} WHERE id = ?", (*sets.values(), row["id"]))
                counts["absolute_baselines"] = counts.get("absolute_baselines", 0) + 1

        # Change overlay: a change about a forgotten coach, or only about forgotten students, goes
        cur.execute("SELECT id, coach_id, affected_student_ids_json, before_json, after_json FROM exception_records")
        for row in cur.fetchall():
            affected = _loads(row["affected_student_ids_json"]) or []
            kept = [x for x in affected if not s.student_gone(x)] if isinstance(affected, list) else affected
            if s.coach_gone(row["coach_id"]) or (isinstance(affected, list) and affected and not kept):
                cur.execute("DELETE FROM exception_records WHERE id = ?", (row["id"],))
                counts["exception_records_deleted"] = counts.get("exception_records_deleted", 0) + 1
                continue
            sets = {}
            if isinstance(affected, list) and len(kept) != len(affected):
                sets["affected_student_ids_json"] = json.dumps(kept)
            for c in ("before_json", "after_json"):
                value = _loads(row[c])
                if value is None:
                    continue
                new, ch = s.scrub(value)
                if ch:
                    sets[c] = json.dumps(new)
            if sets:
                cur.execute(f"UPDATE exception_records SET {', '.join(f'{k} = ?' for k in sets)} WHERE id = ?", (*sets.values(), row["id"]))
                counts["exception_records"] = counts.get("exception_records", 0) + 1

        # Assignments layer: one class per row
        cur.execute("SELECT id, class_data_json FROM assignments_layer")
        for row in cur.fetchall():
            value = _loads(row["class_data_json"])
            if value is None:
                continue
            wrapped, ch = s.scrub([value] if isinstance(value, dict) else value)
            if not ch:
                continue
            if not wrapped:
                cur.execute("DELETE FROM assignments_layer WHERE id = ?", (row["id"],))
                counts["assignments_layer_deleted"] = counts.get("assignments_layer_deleted", 0) + 1
            else:
                new = wrapped[0] if isinstance(value, dict) else wrapped
                cur.execute("UPDATE assignments_layer SET class_data_json = ? WHERE id = ?", (json.dumps(new), row["id"]))
                counts["assignments_layer"] = counts.get("assignments_layer", 0) + 1

        # The engine's recycle bin and old-coach history: their copies could be restored, so they go
        cur.execute("SELECT record_id, record_type, record_name, data_json FROM deleted_records")
        for row in cur.fetchall():
            data = _loads(row["data_json"]) or {}
            rtype = str(row["record_type"] or "").lower()
            gone = (rtype == "student" and (s.student_gone(data.get("student_id")) or s.student_gone(row["record_name"]))) or \
                   (rtype == "coach" and (s.coach_gone(row["record_name"]) or s.coach_gone(data.get("coach_name"))))
            if gone:
                cur.execute("DELETE FROM deleted_records WHERE record_id = ?", (row["record_id"],))
                counts["deleted_records"] = counts.get("deleted_records", 0) + 1
        try:
            cur.execute("SELECT coach_name FROM historical_coaches")
            for row in cur.fetchall():
                if s.coach_gone(row["coach_name"]):
                    cur.execute("DELETE FROM historical_coaches WHERE coach_name = ?", (row["coach_name"],))
                    counts["historical_coaches"] = counts.get("historical_coaches", 0) + 1
        except Exception:
            pass  # the table appears only after the engine's first coach delete (SQLite)

        # SQLite (tests, local engine without Clevermate): the people rows themselves. On Postgres they are views over
        # Clevermate's tables, already deleted there.
        if not using_postgres():
            for sid in s.students:
                cur.execute("DELETE FROM students WHERE UPPER(student_id) = ?", (sid,))
            for name in s.coaches:
                cur.execute("DELETE FROM coaches WHERE UPPER(coach_name) = ?", (name,))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    note_local_write()
    clear_read_cache()
    return {"changed": counts, "students": sorted(s.students), "coaches": sorted(s.coaches)}
