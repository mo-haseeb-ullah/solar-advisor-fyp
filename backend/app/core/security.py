# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — SECURITY UTILITIES
# Password hashing with bcrypt + JWT token creation/decoding
# + HMAC-SHA256 digests for expiring single-use reset secrets.
# ═══════════════════════════════════════════════════════════
from datetime import datetime, timedelta, timezone
import hashlib
import hmac

import bcrypt
import jwt
from jwt.exceptions import InvalidTokenError          # PyJWT >= 2.x

from app.config import settings

# ── Password hashing (bcrypt directly — passlib not compatible with bcrypt 4.x)
def hash_password(plain: str) -> str:
    """Return bcrypt hash of a plain-text password."""
    return bcrypt.hashpw(plain.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(plain: str, hashed: str) -> bool:
    """Return True if plain matches hashed."""
    return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))


# ── Purpose-scoped secret digests (e.g. password reset codes & tokens) ──
def hash_secret_token(raw_value: str, *, purpose: str) -> str:
    """
    Compute a purpose-scoped HMAC-SHA256 hex digest using SECRET_KEY.
    Keeps secrets from different flows cryptographically isolated and
    avoids storing plaintext reset codes or tokens in the database.
    """
    msg = f"solar-advisor:{purpose}:{raw_value}".encode("utf-8")
    return hmac.new(settings.SECRET_KEY.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def verify_secret_token(raw_value: str, expected_digest: str, *, purpose: str) -> bool:
    """Constant-time verification of a purpose-scoped secret digest."""
    if not raw_value or not expected_digest:
        return False
    computed = hash_secret_token(raw_value, purpose=purpose)
    return hmac.compare_digest(computed, expected_digest)


# ── JWT tokens ────────────────────────────────────────────────
def create_access_token(
    data: dict,
    expires_delta: timedelta | None = None,
) -> str:
    """
    Encode a JWT access token.
    data should contain at least {"sub": str(user_id)}.
    """
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + (
        expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    to_encode["exp"] = expire
    return jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def create_user_access_token(user, expires_delta: timedelta | None = None) -> str:
    """Mint a JWT bound to the user's current token_version for session invalidation."""
    token_version = int(getattr(user, "token_version", 0) or 0)
    return create_access_token(
        {"sub": str(user.id), "tv": token_version},
        expires_delta=expires_delta,
    )


def decode_access_token(token: str) -> dict:
    """
    Decode and verify a JWT access token.
    Raises jwt.exceptions.InvalidTokenError on failure.
    """
    return jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])


# Re-export so callers can catch the right exception
TokenError = InvalidTokenError
