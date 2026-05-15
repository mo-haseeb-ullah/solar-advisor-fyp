from datetime import datetime
from typing import Optional
from sqlalchemy import String, Boolean, DateTime, func
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base


class User(Base):
    __tablename__ = "users"

    id:             Mapped[int]           = mapped_column(primary_key=True, index=True)
    email:          Mapped[str]           = mapped_column(String(255), unique=True, nullable=False, index=True)
    password_hash:  Mapped[Optional[str]] = mapped_column(String(255), nullable=True)   # NULL for OAuth users
    name:           Mapped[str]           = mapped_column(String(120), nullable=False)
    city:           Mapped[str]           = mapped_column(String(80),  default="Karachi")
    is_active:      Mapped[bool]          = mapped_column(Boolean, default=True)
    email_verified: Mapped[bool]          = mapped_column(Boolean, default=False)
    oauth_provider: Mapped[Optional[str]] = mapped_column(String(30),  nullable=True)   # "google" | "github"
    oauth_id:       Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    created_at:     Mapped[datetime]      = mapped_column(DateTime, server_default=func.now())

    # Relationships
    appliances = relationship("Appliance",       back_populates="user", cascade="all, delete-orphan")
    reports    = relationship("Report",          back_populates="user", cascade="all, delete-orphan")
    calc_logs  = relationship("CalculationLog",  back_populates="user", cascade="all, delete-orphan")
