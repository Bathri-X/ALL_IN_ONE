"""
Security regression tests: service-token auth, failed-attempt limits, cross-site request blocking, headers,
path traversal, upload checks and generic error pages. None of these requests reach a route that changes data.
(Clevermate: the engine is private; only the web server calls it, with SCHEDULER_TOKEN.)
"""
import base64

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.security import LOGIN_LIMITER, LOGIN_MAX_FAILURES, MAX_UPLOAD_BYTES

TOKEN = "test-service-token-0123456789abcdef"


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def client():
    LOGIN_LIMITER.reset()
    yield TestClient(app, raise_server_exceptions=False)
    LOGIN_LIMITER.reset()


@pytest.fixture
def with_password(monkeypatch):
    monkeypatch.setenv("SCHEDULER_TOKEN", TOKEN)


# --- Login is required on anything reachable from other machines -----------------------------------------------

def test_local_use_without_password_still_works(client, monkeypatch):
    monkeypatch.delenv("SCHEDULER_TOKEN", raising=False)
    assert client.get("/api/master/stats").status_code == 200


@pytest.mark.parametrize("proxy_header", [
    {"X-Forwarded-For": "203.0.113.9"},
    {"CF-Connecting-IP": "203.0.113.9"},
    {"X-Forwarded-For": "127.0.0.1", "CF-Ray": "abc"},
])
def test_no_password_behind_proxy_or_tunnel_is_refused(client, monkeypatch, proxy_header):
    monkeypatch.delenv("SCHEDULER_TOKEN", raising=False)
    r = client.get("/api/master/students", headers=proxy_header)
    assert r.status_code == 503
    assert "SCHEDULER_TOKEN" in r.text


def test_private_routes_need_login(client, with_password):
    for path in ("/", "/api/master/students", "/api/audit-logs", "/docs", "/openapi.json"):
        r = client.get(path)
        assert r.status_code == 401, path
        assert "Bearer" in r.headers["www-authenticate"]
    # Changes are refused before the route runs
    assert client.delete("/api/master/all").status_code == 401
    assert client.post("/api/master/clear-all").status_code == 401


def test_wrong_and_right_password(client, with_password):
    assert client.get("/api/master/stats", headers=bearer("wrong")).status_code == 401
    assert client.get("/api/master/stats", headers={"Authorization": f"Basic {TOKEN}"}).status_code == 401
    assert client.get("/api/master/stats", headers={"Authorization": "Bearer"}).status_code == 401
    assert client.get("/api/master/stats", headers=bearer(TOKEN)).status_code == 200


def test_old_password_login_is_gone(client, monkeypatch, with_password):
    monkeypatch.setenv("APP_PASSWORD", "old-password-should-not-work")
    basic = {"Authorization": "Basic " + base64.b64encode(b"admin:old-password-should-not-work").decode()}
    assert client.get("/api/master/stats", headers=basic).status_code == 401


def test_short_token_is_refused(client, monkeypatch):
    monkeypatch.setenv("SCHEDULER_TOKEN", "short")
    assert client.get("/api/master/stats", headers=bearer("short")).status_code == 503


def test_health_check_stays_open(client, with_password):
    assert client.get("/api/health").status_code == 200


def test_repeated_failed_logins_get_429(client, with_password):
    for _ in range(LOGIN_MAX_FAILURES):
        assert client.get("/api/master/stats", headers=bearer("guess")).status_code == 401
    r = client.get("/api/master/stats", headers=bearer("guess"))
    assert r.status_code == 429
    assert int(r.headers["retry-after"]) > 0
    # Even the right password waits until the window passes
    assert client.get("/api/master/stats", headers=bearer(TOKEN)).status_code == 429
    # A different address is not affected
    other = {**bearer(TOKEN), "X-Forwarded-For": "198.51.100.7"}
    assert client.get("/api/master/stats", headers=other).status_code == 200


def test_failed_logins_are_logged_without_the_password(client, with_password):
    import logging
    from app.security import log as security_log

    records = []
    handler = logging.Handler()
    handler.emit = lambda record: records.append(record.getMessage())
    security_log.addHandler(handler)
    try:
        client.get("/api/master/stats", headers=bearer("SuperSecretGuess123"))
    finally:
        security_log.removeHandler(handler)
    text = "\n".join(records)
    assert "failed token" in text
    assert "SuperSecretGuess123" not in text


# --- Cross-site request forgery ----------------------------------------------------------------------------------

def test_cross_site_change_is_blocked(client, with_password):
    auth = bearer(TOKEN)
    r = client.post("/api/master/clear-all", headers={**auth, "Origin": "https://evil.example"})
    assert r.status_code == 403
    r = client.delete("/api/master/all", headers={**auth, "Origin": "null"})
    assert r.status_code == 403
    r = client.post("/api/master/clear-all", headers={**auth, "Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403


def test_same_origin_change_is_allowed(client, with_password):
    # An empty body is rejected by validation (422), proving the request got past the cross-site check
    auth = bearer(TOKEN)
    for origin in ("http://testserver", "http://localhost:5173"):
        r = client.post("/api/schedule/exception/validate", json={}, headers={**auth, "Origin": origin})
        assert r.status_code != 403, origin


def test_cors_does_not_allow_other_sites(client):
    r = client.options("/api/master/students", headers={
        "Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert r.headers.get("access-control-allow-origin") not in ("*", "https://evil.example")
    r = client.get("/api/health", headers={"Origin": "https://evil.example"})
    assert r.headers.get("access-control-allow-origin") is None


# --- Headers, exposed files, errors -----------------------------------------------------------------------------

def test_security_headers(client):
    r = client.get("/api/health", headers={"X-Forwarded-Proto": "https"})
    h = r.headers
    assert h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY"
    assert "frame-ancestors 'none'" in h["content-security-policy"]
    assert h["referrer-policy"] == "strict-origin-when-cross-origin"
    assert h["strict-transport-security"].startswith("max-age=")
    assert h["cache-control"] == "no-store"


@pytest.mark.parametrize("path", [
    "/..%2f..%2fbackend%2frequirements.txt",
    "/%2e%2e/%2e%2e/backend/requirements.txt",
    "/..%5c..%5cbackend%5crequirements.txt",
    "/..%2f..%2fbackend%2fdata%2fchess_scheduler.db",
    "/.env",
    "/.git/config",
])
def test_no_files_outside_the_frontend_are_served(client, path):
    r = client.get(path)
    assert b"fastapi" not in r.content
    assert b"SQLite format" not in r.content
    assert b"[core]" not in r.content


@pytest.mark.parametrize("path", ["/.env", "/.git/config", "/.git/HEAD", "/sub/.env"])
def test_hidden_files_return_404(client, path):
    assert client.get(path).status_code == 404


def test_unexpected_errors_show_a_reference_not_a_traceback(client):
    from fastapi import APIRouter
    router = APIRouter()

    @router.post("/api/__security_test_boom")
    def boom():
        raise RuntimeError("secret internal detail /path/to/file.py")

    app.include_router(router)
    try:
        r = client.post("/api/__security_test_boom")
        assert r.status_code == 500
        assert "Reference:" in r.json()["detail"]
        assert "secret internal detail" not in r.text
        assert "Traceback" not in r.text
    finally:
        app.router.routes[:] = [rt for rt in app.router.routes if getattr(rt, "path", "") != "/api/__security_test_boom"]


# --- Uploads ----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("endpoint,extra", [("/api/upload", {}), ("/api/baseline/upload", {"month": "2099-01"})])
def test_upload_rejects_disguised_files(client, endpoint, extra):
    files = {"file": ("evil.xlsx", b"<html><script>alert(1)</script></html>", "application/vnd.ms-excel")}
    r = client.post(endpoint, files=files, data=extra)
    assert r.status_code == 400
    assert "not a real Excel" in r.json()["detail"]
    r = client.post(endpoint, files={"file": ("evil.php", b"<?php ?>", "text/plain")}, data=extra)
    assert r.status_code == 400


def test_upload_rejects_oversized_files(client):
    big = b"PK\x03\x04" + b"0" * MAX_UPLOAD_BYTES
    r = client.post("/api/upload", files={"file": ("big.xlsx", big, "application/octet-stream")})
    assert r.status_code == 413
