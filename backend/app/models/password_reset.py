from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def _utcnow_naive() -> datetime:
    """UTC timestamp stored as naive datetime for SQLite & PostgreSQL parity."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class PasswordResetToken(Base):
    """
    Stores hashed, expiring, single-use password reset challenges.
    Isolated from registration OTPs; never stores raw reset codes or tokens.
    """

    __tablename__ = "password_reset_tokens"

    id:               Mapped[int]                = mapped_column(primary_key=True, index=True)
    user_id:          Mapped[int]                = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    email:            Mapped[str]                = mapped_column(String(255), nullable=False, index=True)
    purpose:          Mapped[str]                = mapped_column(String(40), nullable=False, default="password_reset")
    code_hash:        Mapped[str]                = mapped_column(String(64), nullable=False)
    reset_token_hash: Mapped[Optional[str]]      = mapped_column(String(64), nullable=True, index=True)
    attempts:         Mapped[int]                = mapped_column(Integer, nullable=False, default=0)
    expires_at:       Mapped[datetime]           = mapped_column(DateTime, nullable=False)
    verified_at:      Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    used_at:          Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    revoked_at:       Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at:       Mapped[datetime]           = mapped_column(DateTime, nullable=False, default=_utcnow_naive)

    user = relationship("User", back_populates="password_resets")
