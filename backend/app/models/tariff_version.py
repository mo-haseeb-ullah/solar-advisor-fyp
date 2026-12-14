# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — EFFECTIVE-DATED TARIFF VERSION MODEL
# Stores operator-supplied LESCO A-1(a) tariff versions and
# activation history without mutating the bundled official
# tariff_slabs.json baseline.
# ═══════════════════════════════════════════════════════════
from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, Integer, JSON, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class TariffVersion(Base):
    __tablename__ = "tariff_versions"

    id:                       Mapped[int]                = mapped_column(primary_key=True, index=True)
    profile_id:               Mapped[str]                = mapped_column(String(64),  nullable=False, index=True, default="lesco_a1a_sro279_2026")
    version_code:             Mapped[str]                = mapped_column(String(64),  unique=True, nullable=False, index=True)
    provider:                 Mapped[str]                = mapped_column(String(32),  nullable=False, default="LESCO")
    tariff_category:          Mapped[str]                = mapped_column(String(32),  nullable=False, default="A-1(a)")
    effective_from_month:     Mapped[str]                = mapped_column(String(7),   nullable=False, index=True)   # YYYY-MM
    effective_to_month:       Mapped[str]                = mapped_column(String(7),   nullable=False, index=True)   # YYYY-MM
    effective_from:           Mapped[str]                = mapped_column(String(10),  nullable=False)               # YYYY-MM-01
    effective_to:             Mapped[str]                = mapped_column(String(10),  nullable=False)               # YYYY-MM-DD
    status:                   Mapped[str]                = mapped_column(String(20),  nullable=False, default="active", index=True)  # active | superseded
    source_origin:            Mapped[str]                = mapped_column(String(32),  nullable=False, default="operator_supplied")
    source_reference:         Mapped[str]                = mapped_column(String(300), nullable=False)
    source_notes:             Mapped[Optional[str]]      = mapped_column(Text,        nullable=True)
    source_urls_json:         Mapped[list]               = mapped_column(JSON,        nullable=False, default=list)
    change_summary:           Mapped[Optional[str]]      = mapped_column(String(300), nullable=True)
    schedule_json:            Mapped[dict]               = mapped_column(JSON,        nullable=False)
    payload_hash:             Mapped[str]                = mapped_column(String(64),  nullable=False, index=True)
    activated_by_user_id:     Mapped[Optional[int]]      = mapped_column(ForeignKey("users.id"), nullable=True)
    activated_by_email:       Mapped[str]                = mapped_column(String(255), nullable=False)
    activated_at:             Mapped[datetime]           = mapped_column(DateTime,    nullable=False, server_default=func.now())
    superseded_at:            Mapped[Optional[datetime]] = mapped_column(DateTime,    nullable=True)
    superseded_by_version_id: Mapped[Optional[int]]      = mapped_column(Integer,     nullable=True)
