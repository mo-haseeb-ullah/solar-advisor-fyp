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
    except TokenError:
        raise _401

    user = get_user_by_id(db, int(user_id))
    if user is None or not user.is_active:
        raise _401
    return user
