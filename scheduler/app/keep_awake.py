"""
Keeps the hosted app awake. Render's free plan puts a web service to sleep after 15 minutes without visits, and
the first visit after that waits a minute or more. When the app runs on Render (Render sets RENDER_EXTERNAL_URL),
a background thread opens the public /api/health page every 10 minutes, which counts as a visit.

- Runs only on Render (or wherever KEEP_AWAKE_URL is set); never on the local launcher.
- KEEP_AWAKE=0 turns it off. KEEP_AWAKE_MINUTES changes the interval (default 10, must stay under 15).
- /api/health needs no login and returns no data, so the ping carries no password and reads nothing private.
- It stops when the service is shut down or suspended, because the thread lives inside the app.
"""
import logging
import os
import threading
import urllib.request

log = logging.getLogger("clevermate.keep_awake")
_started = False


def _target_url() -> str:
    base = os.environ.get("KEEP_AWAKE_URL") or os.environ.get("RENDER_EXTERNAL_URL") or ""
    return f"{base.rstrip('/')}/api/health" if base else ""


def _loop(url: str, every_seconds: int, stop: threading.Event) -> None:
    while not stop.wait(every_seconds):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "clevermate-keep-awake"}), timeout=30) as r:
                r.read(256)
        except Exception as e:  # a failed ping is only logged; the next one tries again
            log.warning("keep-awake ping failed: %s", e)


def start_keep_awake() -> bool:
    """Starts the ping thread once. Returns True when it is running."""
    global _started
    if _started or os.environ.get("KEEP_AWAKE", "1") == "0":
        return _started
    url = _target_url()
    if not url:
        return False
    try:
        minutes = max(1, min(14, int(os.environ.get("KEEP_AWAKE_MINUTES", "10"))))
    except ValueError:
        minutes = 10
    threading.Thread(target=_loop, args=(url, minutes * 60, threading.Event()), name="keep-awake", daemon=True).start()
    _started = True
    log.warning("keep-awake on: %s every %d min", url, minutes)
    return True
