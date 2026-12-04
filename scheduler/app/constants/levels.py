from typing import Tuple, Optional
import re

OFFICIAL_LEVELS = [
    "Basic 1",
    "Basic 2",
    "Beginner 1",
    "Beginner 2",
    "Early Intermediate 1",
    "Early Intermediate 2",
    "Intermediate 1",
    "Intermediate 2"
]

# Level number used for step distance (1 = Basic 1 ... 8 = Intermediate 2); same as config.LEVEL_NUMBERS
LEVEL_NUMBERS = {lvl: idx for idx, lvl in enumerate(OFFICIAL_LEVELS, 1)}

def _match_level_text(core_clean: str) -> Optional[str]:
    """Matches a lowercase batch core (prefix already handled) to an official level."""
    if re.search(r'^basic\s*1\b', core_clean) or core_clean == 'basic1':
        return "Basic 1"
    if re.search(r'^basic\s*2', core_clean):
        return "Basic 2"
    if re.search(r'^beginner\s*1', core_clean):
        return "Beginner 1"
    if re.search(r'^beginner\s*2', core_clean):
        return "Beginner 2"
    if re.search(r'^early\s*int[e]?rmediate\s*1', core_clean):
        return "Early Intermediate 1"
    if re.search(r'^early\s*int[e]?rmediate\s*2', core_clean):
        return "Early Intermediate 2"
    if re.search(r'^int[e]?rmediate\s*1', core_clean):
        return "Intermediate 1"
    if re.search(r'^int[e]?rmediate\s*2', core_clean):
        return "Intermediate 2"
    return None

# Levels an admin confirmed by hand where the batch name alone is ambiguous (reference academy data: "I Intermediate"
# without a number). Clevermate students carry a numeric level, so nothing here applies to them.
CONFIRMED_LEVELS = {"MKS00050": "Intermediate 1"}

def normalize_batch_to_level(batch_str: str, student_id: Optional[str] = None) -> Tuple[str, bool, Optional[str]]:
    """
    Derives the official level strictly from the student's actual batch.
    Ignores G / I / L prefixes, case, extra whitespace, and minor suffixes like A, B, C, D, s.
    Returns (official_level, is_unresolved, reason).
    """
    if not batch_str or not str(batch_str).strip():
        if student_id in CONFIRMED_LEVELS:
            return (CONFIRMED_LEVELS[student_id], False, None)
        return ("Beginner 1", True, "Batch name is empty or missing")

    b = str(batch_str).strip()
    # Check if already in strict subdivision format e.g. GBN1-01, LB2-01, IEM2-01
    m_sub = re.match(r'^[GLIgli]([A-Za-z0-9]+)-\d+$', b)
    if m_sub:
        code_upper = m_sub.group(1).upper()
        code_to_lvl = {
            "B1": "Basic 1", "B2": "Basic 2",
            "BN1": "Beginner 1", "BN2": "Beginner 2",
            "EM1": "Early Intermediate 1", "EM2": "Early Intermediate 2",
            "IM1": "Intermediate 1", "IM2": "Intermediate 2"
        }
        if code_upper in code_to_lvl:
            return (code_to_lvl[code_upper], False, None)

    if student_id in CONFIRMED_LEVELS:
        return (CONFIRMED_LEVELS[student_id], False, None)

    # Try the batch with a leading G / I / L prefix removed first ("G Beginner 1", "L-Basic 2").
    # If that finds nothing, try the raw text, so "Intermediate 1" keeps its leading I.
    stripped = re.sub(r'^[GILgil][\s\-_]*', '', b).strip()
    candidates = [stripped] if stripped == b else [stripped, b]
    for candidate in candidates:
        core_clean = re.sub(r'\s+', ' ', candidate).lower()
        if core_clean == "intermediate":
            # A bare "Intermediate" batch ('I Intermediate') is Intermediate 1, confirmed by the admin
            return ("Intermediate 1", False, None)
        level = _match_level_text(core_clean)
        if level:
            return (level, False, None)

    return ("Beginner 1", True, f"Batch '{batch_str}' does not match any official 8 levels")
