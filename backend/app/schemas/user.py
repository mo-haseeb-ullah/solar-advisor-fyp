# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — USER-RELATED SCHEMAS (Pydantic v2)
# Appliances + Reports owned by an authenticated user.
# ═══════════════════════════════════════════════════════════
from datetime import datetime
from typing import Any
from pydantic import BaseModel, Field


# ── Appliances ────────────────────────────────────────────────
class ApplianceCreate(BaseModel):
    name:       str   = Field(..., examples=["AC"])
    category:   str   = Field("cooling", examples=["cooling"])
    qty:        int   = Field(1,   ge=1)
    watt:       float = Field(..., gt=0, examples=[1750])
    hours_day:  float = Field(..., gt=0, le=24, examples=[8])
    days_week:  float = Field(7.0, gt=0, le=7)


class ApplianceOut(ApplianceCreate):
    id:         int
    created_at: datetime

    model_config = {"from_attributes": True}


# ── Reports ───────────────────────────────────────────────────
class SaveReportRequest(BaseModel):
    title:          str   = "Solar Report"
    city:           str
    system_kw:      float
    monthly_kwh:    float
    system_cost:    float
    monthly_saving: float
    payback_years:  float
    annual_co2_kg:  float
    panel_brand:    str   = ""
    inverter_brand: str   = ""
    report_json:    dict[str, Any]       # full calculation snapshot


class ReportOut(BaseModel):
    id:             int
    title:          str
    city:           str
    system_kw:      float
    monthly_kwh:    float
    system_cost:    float
    monthly_saving: float
    payback_years:  float
    annual_co2_kg:  float
    panel_brand:    str
    inverter_brand: str
    created_at:     datetime

    model_config = {"from_attributes": True}
