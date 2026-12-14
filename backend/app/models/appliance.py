from datetime import datetime
from sqlalchemy import String, Integer, Float, ForeignKey, DateTime, JSON, func
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base


class Appliance(Base):
    __tablename__ = "appliances"

    id:         Mapped[int]   = mapped_column(primary_key=True, index=True)
    user_id:    Mapped[int]   = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    name:       Mapped[str]   = mapped_column(String(120), nullable=False)
    category:   Mapped[str]   = mapped_column(String(60),  default="other")
    qty:        Mapped[int]   = mapped_column(Integer,     default=1)
    watt:       Mapped[float] = mapped_column(Float,       nullable=False)
    hours_day:  Mapped[float] = mapped_column(Float,       nullable=False)   # hours used per day
    days_week:  Mapped[float] = mapped_column(Float,       default=7)        # days used per week
    usage_profile: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    user = relationship("User", back_populates="appliances")
