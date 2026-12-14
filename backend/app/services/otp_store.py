"""Single-worker, in-memory email verification codes."""
import secrets
import time
from threading import Lock

OTP_TTL_SECONDS = 300
MAX_ATTEMPTS = 5
_store: dict[str, dict] = {}
_lock = Lock()


def generate_and_save(email: str) -> str:
    otp = str(100_000 + secrets.randbelow(900_000))
    with _lock:
        now = time.monotonic()
        for key in [k for k, v in _store.items() if v["expires_at"] <= now]:
            del _store[key]
        _store[email.lower()] = {
            "otp": otp, "expires_at": now + OTP_TTL_SECONDS,
            "remaining": MAX_ATTEMPTS,
        }
    return otp


def verify(email: str, otp: str) -> bool:
    key = email.lower()
    with _lock:
        entry = _store.get(key)
        if not entry:
            return False
        if time.monotonic() >= entry["expires_at"]:
            del _store[key]
            return False
        if not secrets.compare_digest(entry["otp"].encode(), otp.strip().encode()):
            entry["remaining"] -= 1
            if entry["remaining"] <= 0:
                del _store[key]
            return False
        del _store[key]
        return True


def revoke(email: str) -> None:
    with _lock:
        _store.pop(email.lower(), None)
