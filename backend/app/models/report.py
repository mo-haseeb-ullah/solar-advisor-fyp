from datetime import datetime
from sqlalchemy import String, Float, Integer, JSON, ForeignKey, DateTime, func
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base


class Report(Base):
    __tablename__ = "reports"

    id:              Mapped[int]   = mapped_column(primary_key=True, index=True)
    user_id:         Mapped[int]   = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    title:           Mapped[str]   = mapped_column(String(200), default="Solar Report")
    city:            Mapped[str]   = mapped_column(String(80))
    system_kw:       Mapped[float] = mapped_column(Float)
    monthly_kwh:     Mapped[float] = mapped_column(Float)
    system_cost:     Mapped[float] = mapped_column(Float)
    monthly_saving:  Mapped[float] = mapped_column(Float)
    payback_years:   Mapped[float] = mapped_column(Float)
    annual_co2_kg:   Mapped[float] = mapped_column(Float)
    panel_brand:     Mapped[str]   = mapped_column(String(80),  default="")
    inverter_brand:  Mapped[str]   = mapped_column(String(80),  default="")
    report_json:     Mapped[dict]  = mapped_column(JSON)         # full calculation snapshot
    created_at:      Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    user = relationship("User", back_populates="reports")
