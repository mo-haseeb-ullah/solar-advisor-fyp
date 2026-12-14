# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — USER-RELATED SCHEMAS (Pydantic v2)
# Appliances + Reports owned by an authenticated user.
# ═══════════════════════════════════════════════════════════
from datetime import datetime
from typing import Any
from pydantic import BaseModel, Field, computed_field, field_validator, model_validator


# ── Appliances ────────────────────────────────────────────────
class ApplianceUsageProfile(BaseModel):
    family: str = Field(min_length=1, max_length=60)
    variant: str = Field(min_length=1, max_length=120)
    settings: dict[str, str | float] = Field(max_length=20)
    daily_low: float = Field(ge=0, allow_inf_nan=False)
    daily_high: float = Field(ge=0, allow_inf_nan=False)

    daily_plan: float | None = Field(default=None, ge=0, allow_inf_nan=False)

    @field_validator("daily_plan")
    @classmethod
    def _within_range(cls, value, info):
        if value is not None and not info.data.get("daily_low", 0) <= value <= info.data.get("daily_high", float("inf")):
            raise ValueError("Planning estimate must lie within its range")
        return value

    @field_validator("daily_high")
    @classmethod
    def _ordered_range(cls, value, info):
        if value < info.data.get("daily_low", 0):
            raise ValueError("Upper energy estimate must cover the lower estimate")
        return value


class ApplianceCreate(BaseModel):
    name:       str   = Field(..., min_length=1, max_length=120, examples=["AC"])
    category:   str   = Field("other", max_length=60, examples=["cooling"])
    qty:        int   = Field(1,   ge=1, le=1000)
    watt:       float = Field(..., ge=0, le=100000, examples=[1750])
    hours_day:  float = Field(..., ge=0, le=24, examples=[8], description='Zero when daily use is unset for a backup appliance.')
    days_week:  float = Field(7.0, gt=0, le=7)
    usage_profile: ApplianceUsageProfile | None = None

    @model_validator(mode="after")
    def _check_unknown_power(self):
        if self.watt == 0:
            profile = self.usage_profile
            if not (profile and profile.family == "Electric geyser" and
                    profile.settings.get("power") == "Unsure" and profile.daily_high == 0):
                raise ValueError("Enter a positive appliance wattage")
        return self

    @field_validator("name", mode="before")
    @classmethod
    def _clean_name(cls, v: Any) -> Any:
        if isinstance(v, str):
            v = v.strip()
        return v

    @field_validator("category", mode="before")
    @classmethod
    def _clean_category(cls, v: Any) -> str:
        if v is None:
            return "other"
        if isinstance(v, str):
            cleaned = v.strip().lower()
            return cleaned or "other"
        return str(v)


class ApplianceOut(ApplianceCreate):
    id:         int
    created_at: datetime

    @computed_field
    @property
    def daily_kwh(self) -> float | None:
        if self.usage_profile is None:
            return None
        if self.usage_profile.daily_plan is not None:
            return self.usage_profile.daily_plan
        return (self.usage_profile.daily_low + self.usage_profile.daily_high) / 2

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
