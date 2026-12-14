from datetime import datetime
from sqlalchemy import String, JSON, ForeignKey, DateTime, func, Integer
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base


class CalculationLog(Base):
    __tablename__ = "calculation_logs"

    id:          Mapped[int]      = mapped_column(primary_key=True, index=True)
    user_id:     Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    calc_type:   Mapped[str]      = mapped_column(String(60))   # bill | solar | co2 | netmeter
    input_json:  Mapped[dict]     = mapped_column(JSON)
    result_json: Mapped[dict]     = mapped_column(JSON)
    created_at:  Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    user = relationship("User", back_populates="calc_logs")
