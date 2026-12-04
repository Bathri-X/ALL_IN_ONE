"""
Security layer for the Clevermate scheduling engine: service-token authentication, failed-attempt limits,
cross-site request blocking, security headers, upload checks and generic error pages.

The engine is a PRIVATE service. Browsers never call it: the Clevermate web server checks the user's role and
then calls the engine with the shared service token (Authorization: Bearer <SCHEDULER_TOKEN>). The old
APP_PASSWORD browser login was removed.

Settings (environment variables):
  SCHEDULER_TOKEN  Required on any server reachable from other machines (20+ random characters). Without it the
                   engine only answers requests made directly on this computer (local development / tests);
                   everything else gets 503.
  ALLOWED_ORIGINS  Extra comma-separated origins allowed to send changes (only relevant for local tools).
"""
import base64
import hmac
import ipaddress
import logging
import os
import sys
import threading
import time
import uuid
from collections import defaultdict, deque
from urllib.parse import urlsplit

from fastapi import HTTPException, UploadFile
from starlette.requests import Request
from starlette.responses import JSONResponse, PlainTextResponse

log = logging.getLogger("clevermate.security")
if not log.handlers:
    _handler = logging.StreamHandler(sys.stderr)
    _handler.setFormatter(logging.Formatter("%(asctime)s SECURITY %(levelname)s %(message)s"))
    log.addHandler(_handler)
    log.setLevel(logging.INFO)
    log.propagate = False

OPEN_PATHS = {"/api/health", "/health"}
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
DEV_ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173"}

LOGIN_MAX_FAILURES = 10          # failed logins allowed per client address ...
LOGIN_WINDOW_SECONDS = 15 * 60   # ... within this window, then 429 until the window passes
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_BODY_BYTES = 12 * 1024 * 1024
MIN_PASSWORD_LENGTH = 12

EXCEL_SIGNATURES = (b"PK\x03\x04", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")  # .xlsx (zip) and legacy .xls (OLE2)

CONTENT_SECURITY_POLICY = (
    "default-src 'self'; script-src 'self'; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; "
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
)
# Swagger UI (/docs, /redoc) loads its scripts from a CDN and runs inline code, so it gets no CSP
_DOCS_PATHS = ("/docs", "/redoc")

_PROXY_HEADERS = ("cf-connecting-ip", "cf-ray", "x-real-ip", "forwarded", "true-client-ip")


def allowed_origins() -> set:
    extra = {o.strip().rstrip("/") for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()}
    return DEV_ORIGINS | extra


def _is_internal_peer(host: str) -> bool:
    """True when the socket peer is a loopback/private address, i.e. a hosting proxy in front of us, not the internet."""
    if host in ("localhost", "testclient"):
        return True
    try:
        return not ipaddress.ip_address(host).is_global
    except ValueError:
        return False


def client_ip(request: Request) -> str:
    """
    The caller's address, used for the failed-attempt limiter and logs. Proxy headers are believed only when the
    connection itself comes from an internal address (the hosting platform's proxy); a caller who reaches the engine
    directly from the internet cannot dodge the limiter by sending a made-up X-Forwarded-For / CF-Connecting-IP.
    CF-Connecting-IP is read only when TRUST_CLOUDFLARE=1 (the engine sits behind Cloudflare).
    """
    peer = request.client.host if request.client else "unknown"
    if not _is_internal_peer(peer):
        return peer
    if os.environ.get("TRUST_CLOUDFLARE") == "1":
        cf = request.headers.get("cf-connecting-ip")
        if cf:
            return cf.strip()[:64]
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[-1].strip()[:64] or peer  # the right-most entry is the one our own proxy added
    return peer


def _is_loopback(host: str) -> bool:
    if host in ("localhost", "testclient"):  # 'testclient' is FastAPI's in-process test client, never a network peer
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def is_direct_local_request(request: Request) -> bool:
    """True only for a request made on this computer and not relayed by a proxy or tunnel (e.g. cloudflared)."""
    if not request.client or not _is_loopback(request.client.host):
        return False
    if any(h in request.headers for h in _PROXY_HEADERS):
        return False
    fwd = request.headers.get("x-forwarded-for")
    return not fwd or all(_is_loopback(p.strip()) for p in fwd.split(","))


class LoginLimiter:
    """Counts failed logins per address in a sliding window."""

    def __init__(self, max_failures: int = LOGIN_MAX_FAILURES, window: int = LOGIN_WINDOW_SECONDS):
        self.max_failures, self.window = max_failures, window
        self._fails = defaultdict(deque)
        self._lock = threading.Lock()

    def _prune(self, key: str, now: float) -> deque:
        q = self._fails[key]
        while q and now - q[0] > self.window:
            q.popleft()
        return q

    def retry_after(self, key: str) -> int:
        """Seconds until this address may try again, or 0 when it is not blocked."""
        now = time.monotonic()
        with self._lock:
            q = self._prune(key, now)
            if len(q) < self.max_failures:
                return 0
            return max(1, int(self.window - (now - q[0])))

    def record_failure(self, key: str) -> int:
        now = time.monotonic()
        with self._lock:
            if len(self._fails) > 10000:  # bound memory: drop addresses with no recent failures
                for k in [k for k, q in self._fails.items() if not q or now - q[-1] > self.window]:
                    del self._fails[k]
            q = self._prune(key, now)
            q.append(now)
            return len(q)

    def reset(self) -> None:
        with self._lock:
            self._fails.clear()


LOGIN_LIMITER = LoginLimiter()


MIN_TOKEN_LENGTH = 20


def _bearer(header: str):
    if not header.lower().startswith("bearer "):
        return None
    return header[7:].strip() or None


def _token_matches(given: str, expected: str) -> bool:
    return hmac.compare_digest(given.encode("utf-8"), expected.encode("utf-8"))


def _auth_required_response():
    return JSONResponse({"detail": "Service token required."}, status_code=401,
                        headers={"WWW-Authenticate": 'Bearer realm="Clevermate Scheduler"'})


async def auth_middleware(request: Request, call_next):
    path = request.scope.get("path", "")
    if request.method == "OPTIONS" or path in OPEN_PATHS:
        return await call_next(request)

    expected = os.environ.get("SCHEDULER_TOKEN", "")
    ip = client_ip(request)
    if not expected:
        if is_direct_local_request(request):
            return await call_next(request)
        log.error("refused %s %s from %s: SCHEDULER_TOKEN is not set on a server reachable from other machines",
                  request.method, path, ip)
        return PlainTextResponse("The scheduling engine is not configured: the administrator must set SCHEDULER_TOKEN.",
                                 status_code=503)
    if len(expected) < MIN_TOKEN_LENGTH:
        log.error("refused %s %s: SCHEDULER_TOKEN is shorter than %d characters", request.method, path, MIN_TOKEN_LENGTH)
        return PlainTextResponse("The scheduling engine token is too short.", status_code=503)

    wait = LOGIN_LIMITER.retry_after(ip)
    if wait:
        log.warning("token attempts blocked (too many failures) ip=%s path=%s retry_after=%ss", ip, path, wait)
        return PlainTextResponse("Too many failed attempts. Try again later.", status_code=429,
                                 headers={"Retry-After": str(wait)})

    given = _bearer(request.headers.get("authorization", ""))
    if given is None or not _token_matches(given, expected):
        if request.headers.get("authorization"):
            count = LOGIN_LIMITER.record_failure(ip)
            log.warning("failed token ip=%s path=%s failures_in_window=%d", ip, path, count)
        return _auth_required_response()

    if request.method not in SAFE_METHODS:
        length = request.headers.get("content-length")
        if length and length.isdigit() and int(length) > MAX_BODY_BYTES:
            return PlainTextResponse("Request too large.", status_code=413)

    # Who asked (set by the web server after its own role check); used only for logs.
    actor = (request.headers.get("x-clevermate-actor") or "-")[:64]
    response = await call_next(request)
    if request.method not in SAFE_METHODS:
        log.info("change %s %s by %s ip=%s status=%s", request.method, path, actor, ip, response.status_code)
    if response.status_code == 403:
        log.warning("forbidden %s %s ip=%s", request.method, path, ip)
    return response


async def same_origin_middleware(request: Request, call_next):
    """
    Blocks cross-site request forgery: another website cannot make a logged-in browser send changes here.
    Browsers always send Origin (or Sec-Fetch-Site) on cross-site POST/PUT/DELETE; tools like curl send neither.
    """
    if request.method in SAFE_METHODS:
        return await call_next(request)
    origin = (request.headers.get("origin") or "").rstrip("/")
    fetch_site = request.headers.get("sec-fetch-site", "")
    if origin:
        same_host = urlsplit(origin).netloc.lower() == (request.headers.get("host") or "").lower()
        ok = origin != "null" and (same_host or origin in allowed_origins())
    else:
        ok = fetch_site != "cross-site"
    if not ok:
        log.warning("blocked cross-site %s %s origin=%s sec-fetch-site=%s ip=%s",
                    request.method, request.scope.get("path", ""), origin or "-", fetch_site or "-", client_ip(request))
        return JSONResponse({"detail": "Cross-site request blocked."}, status_code=403)
    return await call_next(request)


async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    path = request.scope.get("path", "")
    h = response.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "DENY")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    h.setdefault("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
    if not path.startswith(_DOCS_PATHS):
        h.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
    if path.startswith("/api/"):
        h.setdefault("Cache-Control", "no-store")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    if proto == "https":
        h.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    return response


async def unhandled_error_handler(request: Request, exc: Exception):
    """Users get a short message with a reference; the full error goes only to the server log."""
    ref = uuid.uuid4().hex[:10]
    log.error("unhandled error ref=%s %s %s", ref, request.method, request.scope.get("path", ""), exc_info=exc)
    return JSONResponse({"detail": f"Something went wrong. Reference: {ref}"}, status_code=500)


async def read_excel_upload(file: UploadFile) -> bytes:
    """Reads an uploaded spreadsheet, refusing other file types (by content, not just name) and oversized files."""
    if not (file.filename or "").lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Only Excel files (.xlsx, .xls) are allowed.")
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"File is too large (limit {MAX_UPLOAD_BYTES // (1024 * 1024)} MB).")
    if not content.startswith(EXCEL_SIGNATURES):
        raise HTTPException(status_code=400, detail="File not imported. This file is not a real Excel workbook.")
    return content


def install_security(app) -> None:
    """Registers the middleware (last added runs first): headers -> cross-site check -> login."""
    if not os.environ.get("SCHEDULER_TOKEN", ""):
        log.warning("SCHEDULER_TOKEN is not set: only requests made directly on this computer will be answered")
    app.middleware("http")(auth_middleware)
    app.middleware("http")(same_origin_middleware)
    app.middleware("http")(security_headers_middleware)
    app.add_exception_handler(Exception, unhandled_error_handler)
