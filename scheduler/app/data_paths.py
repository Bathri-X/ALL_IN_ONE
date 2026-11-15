"""
Where the scheduler finds its optional academy data files (reference schedule JSON, absolute-schedule
TSV/Excel). In Clevermate these files are NOT part of the repository: production reads baselines from
Postgres (migrated from the legacy database), and the tests use the anonymised copies in
tests/fixtures/academy_sample (set via SCHEDULER_DATA_DIR in tests/conftest.py).
"""
import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))


def data_dir() -> str:
    return os.path.abspath(os.environ.get("SCHEDULER_DATA_DIR") or os.path.join(BASE_DIR, "data"))


def data_file(name: str) -> str:
    return os.path.join(data_dir(), name)
