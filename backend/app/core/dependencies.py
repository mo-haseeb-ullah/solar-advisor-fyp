# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — FASTAPI DEPENDENCIES
# Reusable Depends() helpers used across multiple routers.
# Kept in one place to avoid circular imports.
# ═══════════════════════════════════════════════════════════
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

from app.database import get_db
from app.core.security import decode_access_token, TokenError

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")


def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    """
    FastAPI dependency — returns the authenticated User ORM object.
    Raises HTTP 401 if token is missing, expired, or invalid.
    """
    # Import here to avoid circular import at module load time
    from app.services.user_service import get_user_by_id

    _401 = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = decode_access_token(token)
        user_id: str | None = payload.get("sub")
        if user_id is None:
            raise _401
        parsed_user_id = int(user_id)
    except (TokenError, ValueError, TypeError):
        raise _401

    user = get_user_by_id(db, parsed_user_id)
    if user is None or not user.is_active:
        raise _401

    # Session invalidation check (backward compatible with legacy tokens lacking `tv`):
    # - Legacy tokens (tv is None) remain valid only while user.token_version == 0.
    # - After a password reset increments token_version, all prior tokens are rejected.
    user_tv = int(getattr(user, "token_version", 0) or 0)
    token_tv = payload.get("tv")
    if token_tv is None:
        if user_tv != 0:
            raise _401
    else:
        try:
            if int(token_tv) != user_tv:
                raise _401
        except (ValueError, TypeError):
            raise _401

    return user


def require_admin(
    current_user=Depends(get_current_user),
):
    """
    FastAPI dependency — enforces server-side admin role authorization.
    - Unauthenticated callers receive HTTP 401 from get_current_user().
    - Authenticated non-admin callers receive HTTP 403 Forbidden.
    Role is always checked against the persisted database User row, never
    trusted from client headers or JWT claims.
    """
    role = (getattr(current_user, "role", None) or "ordinary").strip().lower()
    if role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin privileges required.",
        )
    return current_user
