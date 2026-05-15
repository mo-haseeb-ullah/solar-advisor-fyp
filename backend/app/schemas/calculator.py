# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — CALCULATOR SCHEMAS
# Pydantic v2 request / response shapes for all calculators.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations
from pydantic import BaseModel, Field, field_validator
from typing import Optional


# ── Shared appliance item (used in solar + full-report) ──────
class ApplianceItem(BaseModel):
    name:      str
    category:  str   = "other"
    qty:       int   = Field(ge=1)
    watt:      float = Field(gt=0)
    hours_day: float = Field(ge=0, le=24)
    days_week: float = Field(ge=0, le=7)


# ════════════════════════════════════════════════════════════
# BILL CALCULATOR
# ════════════════════════════════════════════════════════════
class BillInput(BaseModel):
    units: float = Field(gt=0, description="Monthly electricity units consumed (kWh)")
    include_tv_fee: bool = Field(default=True,  description="Add TV license fee (Rs 35/month)")
    fca_per_unit:   float = Field(default=3.23, description="Fuel Cost Adjustment Rs/unit — changes monthly")

    @field_validator("units")
    @classmethod
    def round_units(cls, v: float) -> float:
        return round(v, 2)


class SlabInfo(BaseModel):
    slab_id:       str
    label:         str
    rate_per_kwh:  float


class BillBreakdown(BaseModel):
    units:                float
    slab:                 SlabInfo
    energy_charge:        float   # units × slab rate
    fuel_cost_adjustment: float   # units × FCA
    subtotal:             float   # energy + FCA
    gst:                  float   # 17% of subtotal
    electricity_duty:     float   # 1.5% of energy charge only
    nj_surcharge:         float   # 0.43% of energy charge
    meter_rent:           float   # flat Rs 40
    tv_fee:               float   # flat Rs 35
    total_bill:           float   # grand total
    effective_rate:       float   # total / units (Rs per kWh all-in)
    # Formatted strings for display
    total_bill_formatted: str
    effective_rate_formatted: str


# ════════════════════════════════════════════════════════════
# SOLAR SYSTEM CALCULATOR
# ════════════════════════════════════════════════════════════
class SolarInput(BaseModel):
    city:             str   = Field(default="Karachi")
    appliances:       list[ApplianceItem] = Field(default=[])
    manual_monthly_kwh: Optional[float] = Field(default=None, ge=0,
        description="Override appliance-derived consumption (kWh/month)")
    efficiency:       float = Field(default=0.85, ge=0.5, le=1.0)
    safety_margin:    float = Field(default=1.25, ge=1.0, le=2.0)
    panel_watt:       int   = Field(default=500,  ge=100, le=800)
    cost_per_kw:      float = Field(default=185000.0)


class SolarResult(BaseModel):
    # Load
    daily_kwh:        float
    monthly_kwh:      float
    # System
    city:             str
    psh:              float
    system_kw:        float
    panel_count:      int
    roof_sqft:        int
    # Financial
    system_cost:      float
    monthly_saving:   float
    annual_saving:    float
    payback_years:    float
    roi_10yr:         float
    roi_25yr:         float
    # Coverage
    daily_generation: float
    coverage_pct:     float
    # Bill comparison
    monthly_bill_before: float
    monthly_bill_after:  float
    bill_reduction_pct:  float


# ════════════════════════════════════════════════════════════
# CO2 / ENVIRONMENTAL IMPACT
# ════════════════════════════════════════════════════════════
class CO2Input(BaseModel):
    monthly_kwh: float = Field(gt=0)


class CO2Result(BaseModel):
    annual_kwh:          float
    kg_co2_per_year:     float
    tonnes_co2_per_year: float
    trees_equivalent:    int
    cars_off_road:       float
    # Context strings
    kg_formatted:        str
    trees_label:         str
    cars_label:          str


# ════════════════════════════════════════════════════════════
# NET METERING
# ════════════════════════════════════════════════════════════
class NetMeterInput(BaseModel):
    system_kw:     float = Field(gt=0)
    city:          str   = Field(default="Karachi")
    monthly_kwh:   float = Field(gt=0, description="Average household monthly consumption")
    buyback_rate:  float = Field(default=19.32,  description="NEPRA buy-back Rs/kWh")
    efficiency:    float = Field(default=0.85)


class MonthlyNetMeter(BaseModel):
    month:       str
    generated:   float
    consumed:    float
    exported:    float
    deficit:     float
    income_rs:   float
    is_surplus:  bool


class NetMeterResult(BaseModel):
    monthly:              list[MonthlyNetMeter]
    annual_export_kwh:    float
    annual_income_rs:     float
    annual_saving_rs:     float
    total_annual_benefit: float
    system_cost:          float
    simple_payback_years: float
    buyback_rate:         float


# ════════════════════════════════════════════════════════════
# FULL REPORT (all calculators in one call)
# ════════════════════════════════════════════════════════════
class FullReportInput(BaseModel):
    city:          str
    appliances:    list[ApplianceItem] = []
    monthly_kwh:   Optional[float] = None
    system_kw:     Optional[float] = None
    efficiency:    float = 0.85
    safety_margin: float = 1.25
    panel_watt:    int   = 500
    cost_per_kw:   float = 185000.0
    panel_brand:   str   = ""
    inverter_brand:str   = ""
    fca_per_unit:  float = 3.23


class FullReportResult(BaseModel):
    solar:      SolarResult
    bill_before: BillBreakdown
    bill_after:  BillBreakdown
    co2:        CO2Result
    netmeter:   NetMeterResult
