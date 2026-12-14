# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — IN-MEMORY OTP STORE
# Generates and verifies one-time passwords.
# OTPs expire after OTP_TTL_SECONDS (default 5 min).
# No database table needed — stored in process memory.
# ═══════════════════════════════════════════════════════════
import random
import time

OTP_TTL_SECONDS = 300   # 5 minutes

# { email_lower: {"otp": "123456", "expires_at": float} }
_store: dict[str, dict] = {}


def generate_and_save(email: str) -> str:
    """Generate a 6-digit OTP, store it, and return it."""
    otp = f"{random.randint(100_000, 999_999)}"
    _store[email.lower()] = {
        "otp":        otp,
        "expires_at": time.monotonic() + OTP_TTL_SECONDS,
    }
    return otp


def verify(email: str, otp: str) -> bool:
    """
    Return True if the OTP is correct and not expired.
    Consuming the OTP (removes it so it can't be reused).
    """
    entry = _store.get(email.lower())
    if not entry:
        return False
    if time.monotonic() > entry["expires_at"]:
        _store.pop(email.lower(), None)
        return False
    if entry["otp"] != otp.strip():
        return False
    # Consume — one-time use
    _store.pop(email.lower(), None)
    return True


def revoke(email: str) -> None:
    """Remove any pending OTP for the given email (e.g. when mail delivery fails)."""
    _store.pop(email.lower(), None)
