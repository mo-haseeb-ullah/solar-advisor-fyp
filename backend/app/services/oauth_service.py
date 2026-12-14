# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — OAUTH SECURITY SERVICE
# Short-lived, browser-bound, provider-bound OAuth state,
# single-use opaque handoff codes (keeping JWTs out of URLs),
# and explicit proof-of-ownership account linking challenges.
#
# Note: Process-local in-memory stores (same single-worker
# staging constraint as otp_store.py and password reset rate
# limits). Only HMAC-SHA256 digests are retained in memory.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

from dataclasses import dataclass
import secrets
import time
from urllib.parse import urlencode

from app.config import settings
from app.core.security import hash_secret_token, verify_secret_token


OAUTH_STATE_COOKIE_NAME = "sa_oauth_state"
SUPPORTED_PROVIDERS = frozenset({"google", "github"})
_ALLOWED_FRONTEND_PAGES = frozenset({"dashboard.html", "login.html"})
_MAX_STORE_ENTRIES = 2048


@dataclass(frozen=True)
class _StateRecord:
    provider: str
    cookie_digest: str
    expires_at: float


@dataclass(frozen=True)
class _HandoffRecord:
    user_id: int
    provider: str
    expires_at: float


@dataclass(frozen=True)
class _PendingLinkRecord:
    provider: str
    oauth_id: str
    email: str
    expires_at: float


_state_store: dict[str, _StateRecord] = {}
_handoff_store: dict[str, _HandoffRecord] = {}
_pending_link_store: dict[str, _PendingLinkRecord] = {}


def _now(now: float | None = None) -> float:
    return time.time() if now is None else float(now)


def _prune_store(store: dict, ts: float) -> None:
    expired = [k for k, v in store.items() if ts > v.expires_at]
    for k in expired:
        store.pop(k, None)
    # Cap memory growth under unexpected traffic bursts
    while len(store) >= _MAX_STORE_ENTRIES:
        oldest_key = next(iter(store))
        store.pop(oldest_key, None)


def clear_all_oauth_stores() -> None:
    """Clear process-local OAuth stores (used by tests)."""
    _state_store.clear()
    _handoff_store.clear()
    _pending_link_store.clear()


def build_frontend_redirect(page: str, params: dict[str, str] | None = None) -> str:
    """
    Build a redirect URL strictly restricted to allowlisted frontend pages on
    FRONTEND_ORIGIN. Never accepts arbitrary external or user-supplied URLs.
    """
    if page not in _ALLOWED_FRONTEND_PAGES:
        raise ValueError(f"Disallowed OAuth redirect page: {page}")
    base = f"{settings.FRONTEND_ORIGIN.rstrip('/')}/{page}"
    if not params:
        return base
    return f"{base}?{urlencode(params)}"


def issue_oauth_state(
    provider: str,
    *,
    ttl_seconds: int | None = None,
    now: float | None = None,
) -> tuple[str, str]:
    """
    Create a short-lived, provider-bound, browser-bound OAuth state pair.
    Returns (state_query_param, httponly_cookie_value).
    """
    if provider not in SUPPORTED_PROVIDERS:
        raise ValueError(f"Unsupported OAuth provider: {provider}")
    ts = _now(now)
    ttl = int(ttl_seconds if ttl_seconds is not None else settings.OAUTH_STATE_TTL_SECONDS)
    _prune_store(_state_store, ts)

    state = secrets.token_urlsafe(32)
    cookie_value = secrets.token_urlsafe(32)
    state_key = hash_secret_token(state, purpose="oauth_state_key")
    cookie_digest = hash_secret_token(cookie_value, purpose=f"oauth_cookie:{provider}")
    _state_store[state_key] = _StateRecord(
        provider=provider,
        cookie_digest=cookie_digest,
        expires_at=ts + ttl,
    )
    return state, cookie_value


def consume_oauth_state(
    provider: str,
    state: str | None,
    cookie_value: str | None,
    *,
    now: float | None = None,
) -> bool:
    """
    Atomically consume and validate OAuth state + browser cookie binding.
    Single-use: the state entry is removed on first check regardless of outcome.
    """
    if provider not in SUPPORTED_PROVIDERS or not state or not cookie_value:
        if state:
            _state_store.pop(hash_secret_token(state, purpose="oauth_state_key"), None)
        return False

    ts = _now(now)
    state_key = hash_secret_token(state, purpose="oauth_state_key")
    record = _state_store.pop(state_key, None)
    if record is None:
        return False
    if ts > record.expires_at:
        return False
    if record.provider != provider:
        return False
    return verify_secret_token(
        cookie_value,
        record.cookie_digest,
        purpose=f"oauth_cookie:{provider}",
    )


def issue_handoff_code(
    user_id: int,
    provider: str,
    *,
    ttl_seconds: int | None = None,
    now: float | None = None,
) -> str:
    """
    Issue a short-lived, single-use opaque code exchanged via POST /auth/oauth/exchange
    so session JWTs are never placed in redirect URLs.
    """
    if provider not in SUPPORTED_PROVIDERS:
        raise ValueError(f"Unsupported OAuth provider: {provider}")
    ts = _now(now)
    ttl = int(ttl_seconds if ttl_seconds is not None else settings.OAUTH_HANDOFF_TTL_SECONDS)
    _prune_store(_handoff_store, ts)

    code = secrets.token_urlsafe(32)
    digest = hash_secret_token(code, purpose="oauth_handoff")
    _handoff_store[digest] = _HandoffRecord(
        user_id=int(user_id),
        provider=provider,
        expires_at=ts + ttl,
    )
    return code


def consume_handoff_code(
    code: str | None,
    *,
    now: float | None = None,
) -> tuple[int, str] | None:
    """Atomically consume a single-use OAuth handoff code. Returns (user_id, provider) or None."""
    if not code:
        return None
    ts = _now(now)
    digest = hash_secret_token(code, purpose="oauth_handoff")
    record = _handoff_store.pop(digest, None)
    if record is None or ts > record.expires_at:
        return None
    return record.user_id, record.provider


def issue_pending_link_code(
    provider: str,
    oauth_id: str,
    email: str,
    *,
    ttl_seconds: int | None = None,
    now: float | None = None,
) -> str:
    """
    Issue a short-lived, single-use challenge representing a verified provider
    identity that matched an existing email account and requires explicit proof
    of ownership before linking.
    """
    if provider not in SUPPORTED_PROVIDERS:
        raise ValueError(f"Unsupported OAuth provider: {provider}")
    ts = _now(now)
    ttl = int(ttl_seconds if ttl_seconds is not None else settings.OAUTH_LINK_TTL_SECONDS)
    _prune_store(_pending_link_store, ts)

    link_code = secrets.token_urlsafe(32)
    digest = hash_secret_token(link_code, purpose="oauth_link")
    _pending_link_store[digest] = _PendingLinkRecord(
        provider=provider,
        oauth_id=str(oauth_id),
        email=email.strip().lower(),
        expires_at=ts + ttl,
    )
    return link_code


def consume_pending_link_code(
    link_code: str | None,
    *,
    expected_email: str,
    now: float | None = None,
) -> tuple[str, str] | None:
    """
    Validate and consume a pending OAuth link challenge for expected_email.
    Returns (provider, oauth_id) on match, else None.
    """
    if not link_code or not expected_email:
        return None
    ts = _now(now)
    digest = hash_secret_token(link_code, purpose="oauth_link")
    record = _pending_link_store.get(digest)
    if record is None:
        return None
    if ts > record.expires_at:
        _pending_link_store.pop(digest, None)
        return None
    if record.email != expected_email.strip().lower():
        return None
    _pending_link_store.pop(digest, None)
    return record.provider, record.oauth_id
