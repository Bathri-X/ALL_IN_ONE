"""Academy display name used in generated messages, exports and calendars (set ACADEMY_NAME on the server)."""
import os

ACADEMY_NAME = (os.environ.get("ACADEMY_NAME") or "Clevermate").strip() or "Clevermate"
