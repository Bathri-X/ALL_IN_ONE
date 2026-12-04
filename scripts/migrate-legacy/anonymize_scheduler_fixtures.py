"""
Builds the ANONYMISED scheduler test fixtures from a READ-ONLY copy of the legacy academy data.

Why: the legacy scheduler tests replay the academy's real October schedule. Clevermate keeps those
tests (they protect the engine's most important rules) but must not ship real children's names
(CLAUDE.md rule 8). This script keeps the schedule *shape* (dates, times, coaches, levels, batch
types, student codes) and replaces every student name with a pseudonym derived from the student
code ("MKS00165" -> "Student 165"). Free text is scrubbed of phone numbers and e-mail addresses.

Usage (never point it at the live files; copy them first):
  python -I anonymize_scheduler_fixtures.py --db <copy of chess_scheduler.db> \
      --data-dir <folder with the legacy data files (copies)> --out <scheduler/tests/fixtures/academy_sample>

It refuses to write inside a folder named "legacy". It verifies the output and exits non-zero if any
name token from the source survived.
"""
import argparse
import csv
import io
import json
import os
import re
import sqlite3
import sys

FILES = ["reference_oct_schedule.json", "Oct26_Master_Absolute_Schedule.tsv", "Oct26_Schedule_Final.xlsx", "september_raw.txt"]
# Words that also appear as name tokens but are ordinary vocabulary. Coach names are added at run time (from the coach
# map's fictional names) so a student who shares a coach's first name never turns a coach column into a pseudonym.
KEEP_TOKENS = {
    "student", "students", "class", "group", "batch", "level", "basic", "beginner", "intermediate", "early",
    "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "and", "the", "new",
}
NL = chr(10)
FREE_TEXT_SHEETS = {"change log", "attention required"}
# Phone numbers: 10+ digits, optionally with spaces (never dashes, so ISO dates like 2026-10-15 are kept).
PHONE = re.compile(r"(?<![\d-])\+?\d(?:[ ]?\d){9,}(?![\d-])")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")


def pseudonym(code: str) -> str:
    digits = re.sub(r"\D", "", code or "")
    return f"Student {int(digits)}" if digits else "Student"


def collect_names(db_path: str, data_dir: str) -> dict:
    """{real name: pseudonym}. Composite records ("A & B" / "MKS1 & MKS2") are mapped part by part."""
    pairs = []
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    pairs += [(r[0], r[1]) for r in con.execute("select student_id, student_name from students")]
    for (raw,) in con.execute("select students_data_json from absolute_baselines"):
        try:
            pairs += [(s.get("student_id"), s.get("student_name")) for s in json.loads(raw or "[]")]
        except Exception:
            pass
    con.close()
    ref = json.load(open(os.path.join(data_dir, FILES[0]), encoding="utf-8"))
    pairs += [(s.get("student_id"), s.get("student_name")) for s in ref.get("students_raw", [])]
    with open(os.path.join(data_dir, FILES[1]), encoding="utf-8") as f:
        for row in list(csv.reader(f, delimiter="\t"))[1:]:
            if len(row) > 1:
                pairs.append((row[1], row[0]))

    mapping = {}
    for code, name in pairs:
        if not name or not code:
            continue
        codes = [c.strip() for c in str(code).split("&")]
        names = [n.strip() for n in str(name).split("&")]
        if len(codes) == len(names):
            for c, n in zip(codes, names):
                if n:
                    mapping[n] = pseudonym(c)
        mapping[str(name).strip()] = " & ".join(pseudonym(c) for c in codes)
    # A student who shares a coach's first name must not turn the coach columns into pseudonyms.
    return {n: v for n, v in mapping.items() if n.lower() not in KEEP_TOKENS}


def load_coach_map(db_path: str, map_path: str) -> dict:
    """{name in the source (lower case): fictional name}; refuses when a coach of the source copy has no entry."""
    with open(map_path, encoding="utf-8") as f:
        raw = json.load(f)
    coach_map = {str(k).strip().lower(): str(v).strip() for k, v in raw.items() if str(k).strip() and str(v).strip()}
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    source = {str(r[0]).strip().lower() for r in con.execute("select coach_name from coaches") if r[0]}
    con.close()
    missing = sorted(source - set(coach_map))
    if missing:
        sys.exit(f"The coach map has no fictional name for {len(missing)} coach(es) of the source copy; nothing written.")
    return coach_map


def build_coach_renamer(coach_map: dict):
    names = sorted(coach_map, key=len, reverse=True)
    rx = re.compile(r"(?<![A-Za-z])(" + "|".join(re.escape(n) for n in names) + r")(?![A-Za-z])", re.I)

    def rename(text: str) -> str:
        def one(m):
            word, new = m.group(1), coach_map[m.group(1).lower()]
            return new.upper() if word.isupper() else new.lower() if word.islower() else new.title()
        return rx.sub(one, text) if text else text

    return rename, rx


def build_scrubber(mapping: dict):
    full = sorted((n for n in mapping if len(n) >= 2), key=len, reverse=True)
    full_re = re.compile(r"(?<![A-Za-z])(" + "|".join(re.escape(n) for n in full) + r")(?![A-Za-z])", re.I)
    lower_map = {k.lower(): v for k, v in mapping.items()}
    tokens = set()
    for n in mapping:
        for t in re.split(r"[^A-Za-z]+", n):
            if len(t) >= 3 and t.lower() not in KEEP_TOKENS:
                tokens.add(t.lower())
    tok_re = re.compile(r"(?<![A-Za-z])(" + "|".join(sorted(map(re.escape, tokens), key=len, reverse=True)) + r")(?![A-Za-z])", re.I)

    import difflib
    long_tokens = sorted(t for t in tokens if len(t) >= 5)
    vocab_cache = {}

    def near_name(word: str) -> bool:
        """True for a misspelt variant of a known name token (e.g. a doubled letter)."""
        w = word.lower()
        if w in KEEP_TOKENS or len(w) < 5:
            return False
        if w not in vocab_cache:
            vocab_cache[w] = bool(difflib.get_close_matches(w, long_tokens, n=1, cutoff=0.88))
        return vocab_cache[w]

    def scrub(text: str) -> str:
        if not text:
            return text
        text = full_re.sub(lambda m: lower_map.get(m.group(1).lower(), "Student"), text)
        text = tok_re.sub("Student", text)
        text = re.sub(r"(?<![A-Za-z])[A-Z][a-z]{4,}(?![A-Za-z])", lambda m: "Student" if near_name(m.group(0)) else m.group(0), text)
        text = EMAIL.sub("name@example.invalid", text)
        text = PHONE.sub("0000000000", text)
        return text

    return scrub, tok_re


def scrub_json(obj, scrub):
    if isinstance(obj, dict):
        return {k: scrub_json(v, scrub) for k, v in obj.items()}
    if isinstance(obj, list):
        return [scrub_json(v, scrub) for v in obj]
    if isinstance(obj, str):
        return scrub(obj)
    return obj


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--data-dir", required=True)
    ap.add_argument("--coach-map", required=True, help="JSON {source coach name: fictional name}, kept outside the repo")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    out = os.path.abspath(a.out)
    if "legacy" in [p.lower() for p in out.replace("\\", "/").split("/")]:
        sys.exit("Refusing to write inside legacy/.")
    os.makedirs(out, exist_ok=True)

    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if os.path.abspath(a.coach_map).lower().startswith(repo_root.lower() + os.sep):
        sys.exit("Keep the coach map outside the repository (it holds real names).")
    coach_map = load_coach_map(a.db, a.coach_map)
    rename_coaches, coach_re = build_coach_renamer(coach_map)
    KEEP_TOKENS.update(coach_map)
    KEEP_TOKENS.update(v.lower() for v in coach_map.values())
    mapping = collect_names(a.db, a.data_dir)
    scrub_students, tok_re = build_scrubber(mapping)

    def scrub(text):
        return rename_coaches(scrub_students(text))

    ref = json.load(open(os.path.join(a.data_dir, FILES[0]), encoding="utf-8"))
    json.dump(scrub_json(ref, scrub), open(os.path.join(out, FILES[0]), "w", encoding="utf-8"), ensure_ascii=False)

    with open(os.path.join(a.data_dir, FILES[1]), encoding="utf-8") as f:
        rows = list(csv.reader(f, delimiter="\t"))
    buf = io.StringIO()
    w = csv.writer(buf, delimiter="\t", lineterminator="\n")
    for i, r in enumerate(rows):
        w.writerow([re.sub(r"(?i)^\w+ rating$", "Rating", c) for c in r] if i == 0 else [scrub(c) for c in r])
    open(os.path.join(out, FILES[1]), "w", encoding="utf-8", newline="").write(buf.getvalue())

    import openpyxl
    wb = openpyxl.load_workbook(os.path.join(a.data_dir, FILES[2]))
    # Free-text review sheets can mention people who are in no list (parents, siblings): drop them.
    for title in list(wb.sheetnames):
        if title.strip().lower() in FREE_TEXT_SHEETS:
            del wb[title]
    for ws in wb:
        for row in ws.iter_rows():
            for cell in row:
                if isinstance(cell.value, str):
                    cell.value = scrub(cell.value)
    wb.properties.creator = "Clevermate fixtures"
    wb.properties.lastModifiedBy = "Clevermate fixtures"
    wb.save(os.path.join(out, FILES[2]))

    # september_raw.txt: a WhatsApp-style list ("- Name" under date / coach / time). The engine matches
    # those names to the reference JSON after lower-casing and removing dots/spaces, so map them the same way.
    def norm(n):
        return re.sub(r"[\.\s]+", "", n.strip().lower())
    norm_map = {norm(k): v for k, v in mapping.items()}
    unknown = {}
    out_lines = []
    for line in open(os.path.join(a.data_dir, FILES[3]), encoding="utf-8"):
        m = re.match(r"^(\s*-\s*)(.+?)(\s*)$", line.rstrip(NL))
        if m:
            name = m.group(2)
            pseudo = norm_map.get(norm(name))
            if not pseudo:
                pseudo = unknown.setdefault(norm(name), f"Unlisted {len(unknown) + 1}")
            out_lines.append(m.group(1) + pseudo + NL)
        else:
            out_lines.append(scrub(line.rstrip(NL)) + NL)
    open(os.path.join(out, FILES[3]), "w", encoding="utf-8").write("".join(out_lines))

    # Verification: no source name token may survive anywhere in the output.
    leaks = []
    for name in FILES:
        p = os.path.join(out, name)
        if name.endswith(".xlsx"):
            wb2 = openpyxl.load_workbook(p)
            text = " ".join(str(c.value) for ws in wb2 for row in ws.iter_rows() for c in row if isinstance(c.value, str))
        else:
            text = open(p, encoding="utf-8").read()
        found = {m.group(1).lower() for m in tok_re.finditer(text)} | {m.group(1).lower() for m in coach_re.finditer(text)}
        if found:
            leaks.append((name, len(found)))
    print(f"names mapped: {len(mapping)}; files written to {out}")
    if leaks:
        print("LEAKS:", leaks)
        sys.exit(1)
    print("verification: no source name tokens remain")


if __name__ == "__main__":
    main()
