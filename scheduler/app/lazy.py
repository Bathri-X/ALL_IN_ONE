"""
Heavy libraries load on first use instead of at start-up (optimisation pass, 2026-11-23).

Render's free instance has a fraction of a CPU: importing pandas (with numpy) at start-up was most of the engine's
start time (~9 of ~12 s measured on a laptop), so every wake-up from sleep waited on a library that only the Excel
upload / export uses. `pd = LazyModule("pandas")` behaves like the module for attribute use (pd.read_excel, pd.isna)
and imports it the first time one is used.
"""
import importlib
import threading


class LazyModule:
    __slots__ = ("_name", "_mod", "_lock")

    def __init__(self, name: str):
        object.__setattr__(self, "_name", name)
        object.__setattr__(self, "_mod", None)
        object.__setattr__(self, "_lock", threading.Lock())

    def _load(self):
        if self._mod is None:
            with self._lock:
                if self._mod is None:
                    object.__setattr__(self, "_mod", importlib.import_module(self._name))
        return self._mod

    def __getattr__(self, attr):
        return getattr(self._load(), attr)

    def __repr__(self) -> str:
        return f"<lazy module {self._name}{' (loaded)' if self._mod is not None else ''}>"
