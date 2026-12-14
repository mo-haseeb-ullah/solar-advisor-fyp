# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — ACCOUNT RECOVERY / PASSWORD RESET SERVICE
# Implements expiring, single-use, purpose-isolated password
# reset with HMAC-SHA256 digests, rate & attempt controls,
# generic unknown-account responses, delivery failure handling,
# and post-reset session invalidation (token_version bump).
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

from collections import deque
from datetime import datetime, timedelta, timezone
import secrets
import time

from sqlalchemy.orm import Session

from app.config import settings
from app.core.security import (
    hash_password,
    hash_secret_token,
    verify_secret_token,
)
from app.models.password_reset import PasswordResetToken
from app.services.email_service import (
    is_mail_delivery_configured,
    send_password_reset_email,
)
from app.services.user_service import get_user_by_email, get_user_by_id

PURPOSE_RESET_CODE = "password_reset_code"
PURPOSE_RESET_TOKEN = "password_reset_token"

GENERIC_REQUEST_MESSAGE = (
    "If an account exists for that email address, a 6-digit password reset code "
    "has been sent. Check your inbox."
)

# Sliding-window request rate limiter: { normalized_email: deque[monotonic_ts] }
_request_timestamps: dict[str, deque[float]] = {}


class PasswordResetError(Exception):
    """Base error for password reset flows."""


class PasswordResetRateLimitError(PasswordResetError):
    """Raised when too many reset requests are made within the rate window."""


class PasswordResetDeliveryError(PasswordResetError):
    """Raised when mail delivery is unconfigured or fails."""


class PasswordResetInvalidError(PasswordResetError):
    """Raised when a reset code or token is invalid, expired, replayed, or locked."""


def _utcnow_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def reset_rate_limit_state() -> None:
    """Clear in-memory rate-limit counters (useful for isolated unit tests)."""
    _request_timestamps.clear()


def _check_and_record_request_rate(normalized_email: str) -> None:
    """Enforce per-email sliding-window rate limit on reset requests."""
    now_mono = time.monotonic()
    window = max(1, int(settings.PASSWORD_RESET_RATE_LIMIT_WINDOW_SECONDS))
    max_requests = max(1, int(settings.PASSWORD_RESET_RATE_LIMIT_MAX))

    bucket = _request_timestamps.setdefault(normalized_email, deque())
    cutoff = now_mono - window
    while bucket and bucket[0] <= cutoff:
        bucket.popleft()

    if len(bucket) >= max_requests:
        raise PasswordResetRateLimitError(
            "Too many password reset requests. Please wait a few minutes before trying again."
        )
    bucket.append(now_mono)


def _revoke_active_resets_for_user(db: Session, user_id: int, now: datetime) -> None:
    """Invalidate any prior unused, unrevoked reset records for a user."""
    active_rows = (
        db.query(PasswordResetToken)
        .filter(
            PasswordResetToken.user_id == user_id,
            PasswordResetToken.used_at.is_(None),
            PasswordResetToken.revoked_at.is_(None),
        )
        .all()
    )
    for row in active_rows:
        row.revoked_at = now


def request_password_reset(db: Session, email: str) -> dict:
    """
    Step 1: Request a 6-digit password reset code.
    - Rate limited per normalized email.
    - Checks mail delivery configuration upfront (generic 503 if unconfigured).
    - Returns identical generic 200 response for unknown or inactive accounts.
    - Stores only HMAC-SHA256 digest of the generated code.
    - Revokes the record and raises PasswordResetDeliveryError on SMTP failure.
    """
    normalized_email = (email or "").strip().lower()
    _check_and_record_request_rate(normalized_email)

    if not is_mail_delivery_configured():
        raise PasswordResetDeliveryError(
            "Password reset email delivery is currently unavailable on this server. "
            "Please configure SMTP settings or try again later."
        )

    code_ttl_minutes = max(1, int(settings.PASSWORD_RESET_CODE_TTL_MINUTES))
    generic_payload = {
        "message": GENERIC_REQUEST_MESSAGE,
        "expires_in_seconds": code_ttl_minutes * 60,
    }

    user = get_user_by_email(db, normalized_email)
    if not user or not user.is_active:
        return generic_payload

    now = _utcnow_naive()
    _revoke_active_resets_for_user(db, user.id, now)

    raw_code = f"{secrets.randbelow(1_000_000):06d}"
    record = PasswordResetToken(
        user_id=user.id,
        email=user.email.lower(),
        purpose="password_reset",
        code_hash=hash_secret_token(raw_code, purpose=PURPOSE_RESET_CODE),
        attempts=0,
        expires_at=now + timedelta(minutes=code_ttl_minutes),
        created_at=now,
    )
    db.add(record)
    db.commit()
    db.refresh(record)

    delivered = send_password_reset_email(
        to_email=user.email,
        code=raw_code,
        name=user.name,
        expires_minutes=code_ttl_minutes,
    )
    if not delivered:
        record.revoked_at = _utcnow_naive()
        db.commit()
        raise PasswordResetDeliveryError(
            "Unable to deliver the password reset email right now. Please try again later."
        )

    return generic_payload


def verify_password_reset_code(db: Session, email: str, code: str) -> dict:
    """
    Step 2: Verify the 6-digit reset code and exchange it for a short-lived,
    single-use reset token (returned in JSON body, never in URLs).
    - Enforces expiry, single-use code semantics, and max failed attempts.
    """
    normalized_email = (email or "").strip().lower()
    normalized_code = (code or "").strip()
    now = _utcnow_naive()

    record = (
        db.query(PasswordResetToken)
        .filter(
            PasswordResetToken.email == normalized_email,
            PasswordResetToken.purpose == "password_reset",
            PasswordResetToken.used_at.is_(None),
            PasswordResetToken.revoked_at.is_(None),
        )
        .order_by(PasswordResetToken.id.desc())
        .first()
    )

    if record is None or record.verified_at is not None:
        raise PasswordResetInvalidError("Invalid or expired reset code.")

    if record.expires_at < now:
        record.revoked_at = now
        db.commit()
        raise PasswordResetInvalidError("Reset code has expired. Please request a new code.")

    max_attempts = max(1, int(settings.PASSWORD_RESET_MAX_ATTEMPTS))
    if record.attempts >= max_attempts:
        record.revoked_at = now
        db.commit()
        raise PasswordResetInvalidError(
            "Too many failed attempts. Please request a new reset code."
        )

    if not verify_secret_token(normalized_code, record.code_hash, purpose=PURPOSE_RESET_CODE):
        record.attempts += 1
        if record.attempts >= max_attempts:
            record.revoked_at = now
            db.commit()
            raise PasswordResetInvalidError(
                "Too many failed attempts. Please request a new reset code."
            )
        db.commit()
        raise PasswordResetInvalidError("Invalid or expired reset code.")

    # Code verified — mark single-use code consumed and mint a high-entropy reset token
    token_ttl_minutes = max(1, int(settings.PASSWORD_RESET_TOKEN_TTL_MINUTES))
    raw_reset_token = secrets.token_urlsafe(32)
    record.verified_at = now
    record.reset_token_hash = hash_secret_token(raw_reset_token, purpose=PURPOSE_RESET_TOKEN)
    record.expires_at = now + timedelta(minutes=token_ttl_minutes)
    db.commit()

    return {
        "message": "Reset code verified. You can now set a new password.",
        "reset_token": raw_reset_token,
        "expires_in_seconds": token_ttl_minutes * 60,
    }


def confirm_password_reset(db: Session, reset_token: str, new_password: str) -> dict:
    """
    Step 3: Consume the verified single-use reset token, set the new password
    using the shared bcrypt utility, and increment token_version to invalidate
    all previously issued sessions for this user.
    """
    raw_token = (reset_token or "").strip()
    if not raw_token:
        raise PasswordResetInvalidError("Invalid or expired reset session. Please start over.")

    token_digest = hash_secret_token(raw_token, purpose=PURPOSE_RESET_TOKEN)
    now = _utcnow_naive()

    record = (
        db.query(PasswordResetToken)
        .filter(
            PasswordResetToken.reset_token_hash == token_digest,
            PasswordResetToken.purpose == "password_reset",
        )
        .first()
    )

    if (
        record is None
        or record.verified_at is None
        or record.used_at is not None
        or record.revoked_at is not None
        or record.expires_at < now
    ):
        if record is not None and record.expires_at < now and record.revoked_at is None:
            record.revoked_at = now
            db.commit()
        raise PasswordResetInvalidError("Invalid or expired reset session. Please start over.")

    user = get_user_by_id(db, record.user_id)
    if user is None or not user.is_active:
        record.revoked_at = now
        db.commit()
        raise PasswordResetInvalidError("Invalid or expired reset session. Please start over.")

    user.password_hash = hash_password(new_password)
    user.email_verified = True
    user.token_version = int(getattr(user, "token_version", 0) or 0) + 1

    record.used_at = now
    _revoke_active_resets_for_user(db, user.id, now)
    db.commit()

    return {
        "message": "Password updated successfully. Previous sessions have been signed out; please sign in with your new password."
    }
