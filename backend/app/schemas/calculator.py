# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — CALCULATOR SCHEMAS
# Pydantic v2 request / response shapes for all calculators.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations
from pydantic import AliasChoices, BaseModel, Field, field_validator
from typing import Annotated, Literal, Optional


# ── Shared appliance item (used in solar + full-report) ──────
class ApplianceItem(BaseModel):
    daily_kwh: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False,
                                       description="Estimated daily units for the whole scheduled group, including usage frequency.")
    name:      str
    category:  str   = Field(default="other", validation_alias=AliasChoices("category", "cat"))
    qty:       int   = Field(ge=1)
    watt:      float = Field(gt=0)
    hours_day: float = Field(ge=0, le=24, validation_alias=AliasChoices("hours_day", "hours"))
    days_week: float = Field(default=7, ge=0, le=7, validation_alias=AliasChoices("days_week", "days"))


# ════════════════════════════════════════════════════════════
# BILL CALCULATOR
# ════════════════════════════════════════════════════════════
class BillAmountInput(BaseModel):
    amount_pkr: float = Field(gt=0, le=1_000_000)
    provider: str
    billing_month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")


class BillAmountEstimate(BaseModel):
    low_kwh: int
    high_kwh: int


class BillInput(BaseModel):
    units: Optional[float] = Field(
        default=None,
        ge=0,
        description="Monthly electricity units consumed (kWh); required (> 0) for A-1(a) and legacy modes, optional (= peak + offpeak) for ToU A-1(b)",
    )
    actual_bill_pkr: Optional[float] = Field(
        default=None,
        gt=0,
        description="Optional actual billed amount from your DISCO bill (PKR) for comparison against the computed tariff amount",
    )
    include_tv_fee: bool = Field(default=True,  description="Add TV license fee in legacy mode (abolished in CY 2026 official LESCO schedule)")
    fca_per_unit:   Optional[float] = Field(default=None, description="Fuel Cost Adjustment Rs/unit (used in legacy block estimate mode)")
    # Official tariff context fields (optional; when omitted, legacy_block_estimate is preserved for backward compatibility)
    tariff_profile: Optional[str] = Field(
        default=None,
        description="Tariff schedule profile: 'lesco_a1a_sro279_2026', 'lesco_a1b_tou_sro279_2026', or 'legacy_block_estimate'",
    )
    provider: Optional[str] = Field(
        default=None,
        description="Electricity utility code (e.g., 'LESCO')",
    )
    tariff_category: Optional[str] = Field(
        default=None,
        description="Residential tariff category code ('A-1a' Non-ToU < 5 kW or 'A-1b' Time-of-Use >= 5 kW)",
    )
    billing_month: Optional[str] = Field(
        default=None,
        description="Billing month in YYYY-MM format (verified coverage: '2026-09' to '2026-11')",
    )
    sanctioned_load_kw: Optional[float] = Field(
        default=None,
        description="Utility sanctioned load in kW (< 5 kW for Non-ToU A-1a; >= 5 kW for ToU A-1b; distinct from solar inverter capacity)",
    )
    protection_status: Optional[str] = Field(
        default=None,
        description="6-month consumption protection status for A-1(a): 'unknown', 'unprotected', 'protected', or 'lifeline'",
    )
    # Time-of-Use A-1(b) inputs (explicit manual entry only; never inferred from monthly totals)
    peak_units: Optional[float] = Field(
        default=None,
        ge=0,
        description="Peak period electricity units consumed (kWh) for LESCO ToU A-1(b)",
    )
    offpeak_units: Optional[float] = Field(
        default=None,
        ge=0,
        description="Off-peak period electricity units consumed (kWh) for LESCO ToU A-1(b)",
    )
    mdi_kw: Optional[float] = Field(
        default=None,
        ge=0,
        description="Measured Maximum Demand Indicator (kW) for LESCO ToU A-1(b); billing demand = max(50% sanctioned load, MDI)",
    )
    filer_status: Optional[str] = Field(
        default=None,
        description="FBR ATL tax filing status for Section 235 Advance Income Tax: 'filer' or 'non_filer'",
    )

    @field_validator("units", "peak_units", "offpeak_units")
    @classmethod
    def round_units(cls, v: Optional[float]) -> Optional[float]:
        return None if v is None else round(v, 2)


class SlabInfo(BaseModel):
    slab_id:       str
    label:         str
    rate_per_kwh:  float


class ActualBillComparison(BaseModel):
    actual_bill_pkr:           float
    actual_bill_formatted:     str
    actual_effective_rate:     float
    actual_rate_formatted:     str
    variance_pkr:              float   # actual - computed estimate
    variance_formatted:        str
    variance_pct:              float


class BillLineItem(BaseModel):
    key:         str
    label:       str
    basis:       str
    amount:      float
    is_subtotal: bool = False


class ResidentialBaseInput(BaseModel):
    provider: Literal["IESCO", "K-Electric"]
    billing_month: str
    sanctioned_load_kw: float = Field(gt=0, allow_inf_nan=False)
    units: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    protection_status: Literal["unknown", "protected", "unprotected", "lifeline"] = "unknown"
    peak_units: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    offpeak_units: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    mdi_kw: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)


class ResidentialBaseResult(BaseModel):
    provider: str
    billing_month: str
    line_items: list[BillLineItem]
    base_subtotal_pkr: float
    source_url: str


class TariffMetadata(BaseModel):
    tariff_profile:             str = "legacy_block_estimate"
    coverage_status:            str = "indicative_legacy_estimate"
    tariff_version_code:        Optional[str] = None
    tariff_source_origin:       str = "bundled_official"   # bundled_official | operator_supplied | legacy_baseline
    activated_by:               Optional[str] = None
    activated_at:               Optional[str] = None
    provider_scope:             str
    tariff_category:            str
    effective_period:           str
    effective_interval:         Optional[str] = None
    notification_ref:           Optional[str] = None
    regulator_vs_notified_note: Optional[str] = None
    source:                     str
    source_urls:                list[str] = []
    is_estimate:                bool = True
    assumptions:                list[str] = []
    missing_adjustments:        list[str] = []


class BillBreakdown(BaseModel):
    units:                float
    slab:                 SlabInfo
    energy_charge:        float   # variable energy charge
    fixed_charge:         float = 0.0
    fc_surcharge:         float = 0.0
    qta_amount:           float = 0.0
    fuel_cost_adjustment: float   # legacy FCA (0.0 in single-month official LESCO schedule where lagged FPA applies)
    subtotal:             float   # pre-tax charges subtotal
    gst:                  float   # GST (18% rounded to Rupee in official LESCO schedule; 17% in legacy baseline)
    electricity_duty:     float   # 1.5% Punjab ED
    nj_surcharge:         float   # 0.43% in legacy baseline (0.0 in official CY 2026 schedule)
    meter_rent:           float   # flat Rs 40 in legacy baseline (0.0 unless applicable in official schedule)
    tv_fee:               float   # flat Rs 35 in legacy baseline (0.0 in CY 2026 official schedule)
    advance_income_tax:   float = 0.0  # Section 235 Non-Filer AIT (7.5% when >= Rs. 25,000 in LESCO ToU A-1(b))
    total_bill:           float   # computed grand total / verified subtotal
    effective_rate:       float   # total / units (Rs per kWh all-in; 0.0 when 0 kWh imported)
    # Optional ToU A-1(b) breakdown fields (None/0.0 in A-1(a) & legacy modes)
    peak_units:               Optional[float] = None
    offpeak_units:            Optional[float] = None
    peak_energy_charge:       float = 0.0
    offpeak_energy_charge:    float = 0.0
    sanctioned_load_kw:       Optional[float] = None
    mdi_kw:                   Optional[float] = None
    billing_demand_kw:        Optional[float] = None
    filer_status:             Optional[str]   = None
    # Formatted strings for display
    total_bill_formatted:     str
    effective_rate_formatted: str
    line_items:               list[BillLineItem]            = []
    # Optional actual-bill comparison & honest tariff disclosure
    actual_comparison:    Optional[ActualBillComparison] = None
    tariff_meta:          Optional[TariffMetadata]       = None


# ════════════════════════════════════════════════════════════
# SOLAR SYSTEM CALCULATOR (FR_10 + FR_03)
# ════════════════════════════════════════════════════════════
class BillHistoryEntry(BaseModel):
    """Single dated monthly consumption record passed from Bill Analyzer to Solar Sizing."""

    month:     str   = Field(description="Billing month in YYYY-MM format (e.g., '2026-07')")
    units_kwh: float = Field(ge=0, description="Observed electricity units consumed in that month (kWh; 0 allowed for recorded zero-use months)")

    @field_validator("units_kwh")
    @classmethod
    def round_history_units(cls, v: float) -> float:
        return round(float(v), 2)


class BillHistorySummary(BaseModel):
    """Month-aware summary of observed bill history and annual vs peak-month sizing targets."""

    observed_months_count:        int
    is_full_consecutive_year:     bool
    coverage_label:               str
    observed_mean_monthly_kwh:    float
    measured_annual_total_kwh:    Optional[float] = None   # Only populated for a full 12 consecutive months
    annualized_estimate_kwh:      float
    annual_basis_label:           str
    highest_month_ym:             str
    highest_month_name:           str
    highest_month_units_kwh:      float
    highest_month_poa_kwh_m2_day: float
    highest_month_days:           int
    zero_months_count:            int = 0
    missing_summer_months:        list[str] = []
    missing_summer_warning:       Optional[str] = None
    annual_plan_required_dc_kwp:  float
    annual_plan_panel_count:      int
    peak_plan_required_dc_kwp:    float
    peak_plan_panel_count:        int
    active_sizing_target:         str = "annual_average"


class SolarInput(BaseModel):
    city:               str   = Field(default="Karachi")
    appliances:         list[ApplianceItem] = Field(default=[])
    manual_monthly_kwh: Optional[float] = Field(default=None, ge=0,
        description="Override appliance-derived consumption (kWh/month); must be > 0 when provided")
    bill_history:       Optional[list[BillHistoryEntry]] = Field(
        default=None,
        description="Optional dated monthly bill history (1 to 12 unique YYYY-MM entries; 0 kWh allowed for recorded zero months)",
    )
    sizing_target:      str   = Field(
        default="annual_average",
        description="Sizing target when bill_history is supplied: 'annual_average' (default) or 'peak_month' (sizes to highest observed month using that month's NASA POWER POA)",
    )
    use_demo_fallback:  bool  = Field(default=False,
        description="Explicitly opt into sample 22 kWh/day demo household when no load is supplied")
    performance_ratio:  Optional[float] = Field(
        default=None, ge=0.50, le=0.95,
        description="Configurable planning Performance Ratio (PR); default 0.76 grounded in PVGIS v5.3 Pakistan benchmarks",
    )
    efficiency:         Optional[float] = Field(
        default=None, ge=0.50, le=1.0,
        description="Legacy alias for performance_ratio when performance_ratio is not supplied",
    )
    safety_margin:      float = Field(
        default=1.0, ge=1.0, le=2.0,
        description="Optional future-growth planning margin (1.0 = exact annual offset, 1.15 = +15%, 1.25 = +25%)",
    )
    panel_watt:         int   = Field(default=585, ge=100, le=800,
        description="Module STC wattage (default 585W LONGi Hi-MO 6 reference)")
    cost_per_kw:        float = Field(default=185000.0)
    # Optional FR_04 roof feasibility planning inputs (evaluated when area or length/width is supplied)
    roof_area_sqft:     Optional[float] = Field(default=None, description="Gross available roof area (sq.ft)")
    roof_length_ft:     Optional[float] = Field(default=None, description="Roof length (ft) — paired with roof_width_ft")
    roof_width_ft:      Optional[float] = Field(default=None, description="Roof width (ft) — paired with roof_length_ft")
    roof_type:          str   = Field(default="flat", description="Clear space: unspecified, terrace_rows, raised_canopy or flush_slope. Legacy gross area: flat or shed.")
    roof_orientation:   str   = Field(default="south", description="Roof direction: south | southeast | southwest | flat | east | west | north")
    roof_shading:       str   = Field(default="none", description="Shading level: none | partial | moderate | heavy")
    usable_area_ratio:  Optional[float] = Field(default=None, description="Optional custom GCR override (0.30–0.90)")
    panel_length_mm:    Optional[float] = Field(default=None, description="Optional explicit module length (mm)")
    panel_width_mm:     Optional[float] = Field(default=None, description="Optional explicit module width (mm)")


class IrradianceMetadata(BaseModel):
    retrieval_status:     str   # nasa_power_live | nasa_power_cached | nasa_snapshot_fallback
    dataset:              str
    api_version:          str
    climatology_range:    str
    parameter:            str   # SI_TILTED_AVG_OPTIMAL
    units:                str   # kWh/m^2/day
    latitude:             float
    longitude:            float
    optimal_tilt_deg:     float
    optimal_orientation:  str
    poa_optimal_annual:   float
    ghi_annual:           float
    t2m_annual_c:         Optional[float] = None
    snapshot_date:        Optional[str] = None
    fallback_reason:      Optional[str] = None
    reference_plane_note: str


class MonthlyYieldPoint(BaseModel):
    month:            str
    days:             int
    poa_kwh_m2_day:   float
    yield_kwh:        float
    load_kwh:         float
    shortfall_kwh:    float
    surplus_kwh:      float
    load_is_observed: Optional[bool] = None
    observed_period:  Optional[str]  = None


class PanelOptionComparison(BaseModel):
    panel_count:                 int
    panel_watt:                  int
    installed_dc_kwp:            float
    nominal_inverter_ac_kw:      float
    dc_ac_ratio:                 float
    annual_yield_kwh:            float
    annual_coverage_pct:         float
    lowest_month_name:           str
    lowest_month_yield_kwh:      float
    lowest_month_load_kwh:       float
    lowest_month_shortfall_kwh:  float
    shortfall_months_count:      int
    total_monthly_shortfall_kwh: float
    meets_annual_target:         bool
    is_recommended_count:        bool
    viability_label:             str
    inverter_pairing_note:       str
    roof_sqft:                   int


class SolarTierOption(BaseModel):
    tier_kw:            float
    panel_count:        int
    panel_array_kw:     float   # Actual DC PV array capacity (panel_count * panel_watt / 1000)
    inverter_kw:        float   # Nominal AC inverter rating for this tier
    daily_generation:   float
    monthly_generation: float
    annual_generation:  float = 0.0
    coverage_pct:       float
    meets_required:     bool
    shortfall_kw:       float
    roof_sqft:          int
    system_cost:        float
    monthly_saving:     float
    annual_saving:      float
    payback_years:      float


class PanelSizeChoice(BaseModel):
    reference_model: str
    length_mm: float
    width_mm: float
    watt: int
    count: int
    array_kwp: float
    gross_area_sqft: float
    fits: Optional[bool] = None


class ReferencePanelPrice(BaseModel):
    id: str
    name: str
    unit_price: Optional[float] = None
    price_date: str
    evidence: str


class SolarResult(BaseModel):
    reference_panel_price: Optional[ReferencePanelPrice] = None
    # Load (consistent 365-day annual & monthly basis)
    daily_kwh:                   float
    monthly_kwh:                 float
    annual_load_kwh:             float
    load_source:                 str   = "appliances"   # appliances | manual_monthly_kwh | demo_fallback
    is_demo_fallback:            bool  = False
    # Location, NASA POWER irradiance & planning assumptions
    city:                        str
    psh:                         float  # Annual optimal-tilt POA average (kWh/m^2/day)
    psh_source:                  str    # nasa_power_live | nasa_power_cached | nasa_snapshot_fallback
    irradiance_meta:             IrradianceMetadata
    performance_ratio:           float = 0.76
    pr_justification:            str   = ""
    efficiency:                  float = 0.76  # Mirrors performance_ratio for legacy consumers
    safety_margin:               float = 1.0
    panel_watt:                  int   = 585
    # Strict separation: Required DC kWp vs Actual Installed Panel DC kWp vs Nominal AC Inverter kW
    required_dc_kwp:             float
    installed_dc_kwp:            float
    nominal_inverter_ac_kw:      float
    dc_ac_ratio:                 float
    inverter_pairing_note:       str
    required_kw:                 float   # Legacy alias for round(required_dc_kwp, 2)
    system_kw:                   float   # Continuous 0.5 kW step meeting required_dc_kwp (legacy callers)
    recommended_tier_kw:         Optional[float] = None
    available_tiers_kw:          list[float] = [3.0, 5.0, 8.0, 10.0, 15.0]
    meets_required_capacity:     bool  = True
    shortfall_kw:                float = 0.0
    panel_count:                 int
    panel_array_kw:              float   # Mirrors installed_dc_kwp (DC kWp)
    feasible_inverter_ac_kw: Optional[float] = None
    recommended_inverter_kw:     float   # Mirrors nominal_inverter_ac_kw (kW AC)
    roof_sqft:                   int
    # Monthly & Annual Yield + Lowest-Month Shortfall under the same load assumption
    annual_yield_kwh:            float
    annual_coverage_pct:         float
    lowest_month_name:           str
    lowest_month_yield_kwh:      float
    lowest_month_load_kwh:       float
    lowest_month_shortfall_kwh:  float
    shortfall_months_count:      int
    total_monthly_shortfall_kwh: float
    monthly_breakdown:           list[MonthlyYieldPoint] = []
    panel_size_choices: list[PanelSizeChoice] = Field(default_factory=list)
    panel_options:               list[PanelOptionComparison] = []
    # Financial (repo baseline preserved; FR_05 financial overhaul out of scope)
    system_cost:                 float
    monthly_saving:              float
    annual_saving:               float
    payback_years:               float
    roi_10yr:                    float
    roi_25yr:                    float
    # Coverage
    daily_generation:            float
    coverage_pct:                float
    # Bill comparison
    monthly_bill_before:         float
    monthly_bill_after:          float
    bill_reduction_pct:          float
    # Shared tier breakdown & explicit assumptions
    tier_options:                list[SolarTierOption] = []
    sizing_assumptions:          list[str] = []
    # Optional month-aware bill history sizing metadata
    sizing_target:               str = "annual_average"
    bill_history_summary:        Optional[BillHistorySummary] = None
    # FR_04 roof feasibility & FR_08 unified backend CO2 impact
    roof_feasibility:            Optional[RoofFeasibilityResult] = None
    co2_impact:                  Optional[CO2Result] = None


# ════════════════════════════════════════════════════════════
# ROOF FEASIBILITY PLANNING (FR_04)
# ════════════════════════════════════════════════════════════
class RoofScoreBreakdown(BaseModel):
    area_fit_points:    float
    area_fit_max:       float = 50.0
    orientation_points: float
    orientation_max:    float = 25.0
    shading_points:     float
    shading_max:        float = 25.0
    rule_summary:       str


class RoofFeasibilityResult(BaseModel):
    gross_area_sqft:                      float
    area_input_mode:                      str   # total_area | length_x_width
    roof_length_ft:                       Optional[float] = None
    roof_width_ft:                        Optional[float] = None
    roof_type:                            str
    usable_area_ratio:                    float
    usable_area_sqft:                     float
    spacing_assumption:                   str
    panel_watt:                           int
    module_reference:                     str
    module_length_mm:                     float
    module_width_mm:                      float
    module_area_m2:                       float
    module_area_sqft:                     float
    gross_sqft_per_panel:                 float
    required_panels:                      int
    required_gross_area_sqft:             float
    fit_range_min:                        Optional[int] = None
    fit_range_max:                        Optional[int] = None
    max_panels_fit:                       int
    max_dc_kwp:                           float
    feasible_panels:                      int
    feasible_dc_kwp:                      float
    panel_deficit:                        int
    is_roof_constrained:                  bool
    orientation:                          str
    orientation_factor:                   float
    orientation_label:                    str
    shading:                              str
    shading_factor:                       float
    shading_label:                        str
    roof_derating_factor:                 float
    effective_pr:                         float
    reference_feasible_annual_yield_kwh:  float
    feasible_annual_yield_kwh:            float
    feasible_annual_coverage_pct:         float
    feasible_annual_shortfall_kwh:        float
    feasible_lowest_month_name:           str
    feasible_lowest_month_yield_kwh:      float
    feasible_lowest_month_load_kwh:       float
    feasible_lowest_month_shortfall_kwh:  float
    feasible_shortfall_months_count:      int
    feasible_total_monthly_shortfall_kwh: float
    feasible_monthly_breakdown:           list[MonthlyYieldPoint] = []
    planning_score:                       int
    score_breakdown:                      RoofScoreBreakdown
    feasibility_status:                   str
    fit_summary:                          str
    derating_note:                        str
    planning_disclaimer:                  str
    limitations:                          list[str] = []


class RoofInput(BaseModel):
    city:               str   = Field(default="Karachi")
    appliances:         list[ApplianceItem] = Field(default=[])
    manual_monthly_kwh: Optional[float] = Field(default=None, ge=0)
    use_demo_fallback:  bool  = Field(default=False)
    performance_ratio:  Optional[float] = Field(default=None, ge=0.50, le=0.95)
    safety_margin:      float = Field(default=1.0, ge=1.0, le=2.0)
    panel_watt:         int   = Field(default=585, ge=100, le=800)
    roof_area_sqft:     Optional[float] = Field(default=None)
    roof_length_ft:     Optional[float] = Field(default=None)
    roof_width_ft:      Optional[float] = Field(default=None)
    roof_type:          str   = Field(default="flat")
    orientation:        str   = Field(default="south")
    shading:            str   = Field(default="none")
    usable_area_ratio:  Optional[float] = Field(default=None)
    panel_length_mm:    Optional[float] = Field(default=None)
    panel_width_mm:     Optional[float] = Field(default=None)


# ════════════════════════════════════════════════════════════
# CO2 / ENVIRONMENTAL IMPACT (FR_08)
# ════════════════════════════════════════════════════════════
class CO2Input(BaseModel):
    monthly_kwh:           Optional[float] = Field(default=None, gt=0,
        description="Legacy monthly kWh input (multiplied by 12 when annual_generation_kwh is omitted)")
    annual_generation_kwh: Optional[float] = Field(default=None, ge=0,
        description="Preferred annual solar generation (kWh/yr); uses feasible roof-constrained generation when applicable")
    annual_load_kwh:       Optional[float] = Field(default=None, ge=0,
        description="Optional household annual consumption (kWh/yr) to cap conservative on-site grid displacement")
    is_roof_constrained:   bool            = Field(default=False,
        description="True when annual_generation_kwh reflects a roof-constrained feasible panel count")


class CO2Result(BaseModel):
    annual_kwh:                         float
    kg_co2_per_year:                    float
    tonnes_co2_per_year:                float
    trees_equivalent:                   int
    cars_off_road:                      float
    # Context strings
    kg_formatted:                       str
    trees_label:                        str
    cars_label:                         str
    # Verified source, scope & displaced-energy disclosure
    emission_factor_kg_per_kwh:         float = 0.336
    emission_scope:                     str   = "generation_average"
    source_citation:                    str   = ""
    source_year:                        int   = 2024
    scope_limitation_note:              str   = ""
    gross_generation_kwh:               float = 0.0
    displaced_grid_kwh:                 float = 0.0
    exported_surplus_kwh:               float = 0.0
    upper_bound_if_exports_displace_kg: float = 0.0
    displaced_energy_assumption:        str   = ""
    equivalency_disclaimer:             str   = ""
    is_roof_constrained:                bool  = False


class RoofEndpointResult(BaseModel):
    city:            str
    required_dc_kwp: float
    required_panels: int
    annual_load_kwh: float
    roof:            RoofFeasibilityResult
    co2_impact:      CO2Result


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
    fca_per_unit:  Optional[float] = None


class FullReportResult(BaseModel):
    solar:      SolarResult
    bill_before: BillBreakdown
    bill_after:  BillBreakdown
    co2:        CO2Result
    netmeter:   NetMeterResult


# ════════════════════════════════════════════════════════════
# FR_05 / UC-07 — COST, SAVINGS, PAYBACK & LIFECYCLE ECONOMICS
# ════════════════════════════════════════════════════════════
class MarketBatteryBank(BaseModel):
    user_unit_price_pkr: Optional[float] = Field(default=None, gt=0, allow_inf_nan=False)
    user_install_cost_pkr: float = Field(default=0, ge=0, allow_inf_nan=False)
    battery_id: str = Field(min_length=1, max_length=120)
    units: int = Field(ge=1, le=10000)


class InstallationSettings(BaseModel):
    market_panel_id: Optional[str] = Field(default=None, max_length=120)
    market_battery: Optional[MarketBatteryBank] = None
    component_prices_pkr: dict[
        Literal["panels", "inverter", "mounting", "bos", "earthing", "labor"],
        Annotated[float, Field(ge=0, allow_inf_nan=False)],
    ] = Field(default_factory=dict, description="Quoted line totals in rupees. Zero means included elsewhere.")
    # CapEx mode & itemized selections
    capex_mode:               str   = Field(default="itemized", description="'itemized' or 'user_supplied'")
    panel_tier:               str   = Field(default="standard", description="economy | standard | high-eff | premium")
    inverter_tier:            str   = Field(default="growatt",  description="local | growatt | huawei | hybrid")
    mounting_type:            str   = Field(default="anodized", description="basic | anodized | premium")
    include_net_metering_fee: bool  = Field(default=False)
    meter_connection_cost_pkr: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    custom_capex_pkr:         Optional[float] = Field(default=None, ge=0)
    custom_capex_note:        Optional[str]   = Field(default=None)
    # Optional EMI financing parameters
    down_payment_pct:   float = Field(default=20.0, ge=0.0, le=90.0)
    loan_rate_pct:      float = Field(default=22.0, ge=0.0, le=60.0)
    loan_tenure_months: int   = Field(default=36, ge=1, le=120)


class InstallationPriceInput(InstallationSettings):
    panel_count: int = Field(ge=0)
    panel_watt: int = Field(ge=100, le=800)


class CostEstimateInput(InstallationSettings):
    bill_history: Optional[list[BillHistoryEntry]] = Field(default=None, max_length=12)
    sizing_target: Literal["annual_average", "peak_month"] = "annual_average"
    # Site & household load (reuses FR_10 + FR_03 + FR_04)
    city:               str   = Field(default="Lahore")
    appliances:         list[ApplianceItem] = Field(default=[])
    manual_monthly_kwh: Optional[float] = Field(default=None, ge=0)
    use_demo_fallback:  bool  = Field(default=False)
    performance_ratio:  Optional[float] = Field(default=None, ge=0.50, le=0.95)
    safety_margin:      float = Field(default=1.0, ge=1.0, le=2.0)
    panel_watt:         int   = Field(default=585, ge=100, le=800)
    override_panel_count: Optional[int] = Field(default=None, ge=0, le=200)
    # Optional FR_04 roof feasibility inputs
    roof_area_sqft:     Optional[float] = Field(default=None)
    roof_length_ft:     Optional[float] = Field(default=None)
    roof_width_ft:      Optional[float] = Field(default=None)
    roof_type:          str   = Field(default="flat")
    roof_orientation:   str   = Field(default="south")
    roof_shading:       str   = Field(default="none")
    usable_area_ratio:  Optional[float] = Field(default=None)
    panel_length_mm:    Optional[float] = Field(default=None)
    panel_width_mm:     Optional[float] = Field(default=None)
    # Official tariff & billing context (no silent legacy fallback)
    provider:           str   = Field(default="LESCO")
    tariff_category:    str   = Field(default="A-1a")
    billing_month:      str   = Field(default="2026-11")
    sanctioned_load_kw: float = Field(default=2.0, gt=0)
    protection_status:  str   = Field(default="unknown")
    # Self-use & export scenario
    self_use_fraction:        float = Field(default=0.50, ge=0.0, le=1.0)
    self_use_denominator:     str   = Field(default="generation", description="'generation' or 'consumption'")
    export_regime:            str   = Field(default="no_export_credit", description="no_export_credit, net_billing_2026, or user_entered_export_rate")
    export_rate_pkr_per_kwh:  Optional[float] = Field(default=None, ge=0.0)
    export_regime_note:       Optional[str]   = Field(default=None)
    # Lifecycle assumptions
    analysis_years:                 int   = Field(default=25, ge=1, le=30)
    degradation_rate_pct_per_year:  float = Field(default=0.5, ge=0.0, le=5.0)
    annual_om_pkr:                  Optional[float] = Field(default=None, ge=0.0)
    inverter_replacement_year:      int   = Field(default=12, ge=0, le=30)
    inverter_replacement_cost_pkr:  Optional[float] = Field(default=None, ge=0.0)
    tariff_escalation_pct_per_year: float = Field(default=0.0, ge=-10.0, le=20.0)


class CapExLineItem(BaseModel):
    key:             str
    label:           str
    quantity_label:  str
    unit_price_label: str
    amount_pkr:      float
    category:        str  # panels | inverter | mounting_bos | install_misc | user_quote


class ProviderCoverageEntry(BaseModel):
    provider:         str
    name:             str
    enabled:          bool
    verified_scope:   str
    source_urls:      list[str] = []
    evidence_summary: str


class CostTariffContext(BaseModel):
    provider:                    str
    provider_name:               str
    tariff_category:             str
    billing_month:               str
    sanctioned_load_kw:          float
    protection_status_requested: str
    protection_status_applied:   str
    tariff_version_code:         Optional[str] = None
    tariff_source_origin:        str = "bundled_official"
    activated_by:                Optional[str] = None
    activated_at:                Optional[str] = None
    official_source_dates:       list[str] = []
    effective_dates:             str
    verified_coverage:           str
    annual_projection_note:      str
    source_urls:                 list[str] = []
    provider_support_matrix:     list[ProviderCoverageEntry] = []


class MonthlyCostPoint(BaseModel):
    month:                   str
    days:                    int
    consumption_kwh:         float
    generation_kwh:          float
    self_use_kwh:            float
    import_kwh:              float
    export_kwh:              float
    bill_before_pkr:         float
    fixed_charge_before_pkr: float
    slab_before:             str
    bill_after_pkr:          float
    fixed_charge_after_pkr:  float
    slab_after:              str
    avoided_bill_pkr:        float
    export_credit_pkr:       float
    total_utility_savings_pkr: float


class LifecycleYearPoint(BaseModel):
    year:                 int
    degradation_factor:   float
    tariff_factor:        float
    generation_kwh:       float
    avoided_bill_pkr:     float
    export_credit_pkr:    float
    om_cost_pkr:          float
    replacement_cost_pkr: float
    net_cashflow_pkr:     float
    cumulative_net_pkr:   float


class EMISummary(BaseModel):
    down_payment_pct:   float
    down_payment_pkr:   float
    loan_amount_pkr:    float
    annual_rate_pct:    float
    tenure_months:      int
    monthly_emi_pkr:    float
    total_interest_pkr: float
    total_payable_pkr:  float


class InstallationPriceResult(BaseModel):
    nominal_inverter_ac_kw: float
    total_capex_pkr: float
    capex_items: list[CapExLineItem]
    price_benchmark_date: str
    emi_summary: EMISummary


class CostEstimateResult(BaseModel):
    # Site, sizing & roof-feasible generation basis
    city:                    str
    load_source:             str
    is_demo_fallback:        bool
    irradiance_meta:         IrradianceMetadata
    panel_watt:              int
    required_panels:         int
    feasible_panels:         int
    installed_dc_kwp:        float
    nominal_inverter_ac_kw:  float
    is_roof_constrained:     bool
    effective_pr:            float
    roof_feasibility:        Optional[RoofFeasibilityResult] = None
    co2_impact:              CO2Result
    # CapEx breakdown
    capex_mode:              str
    price_benchmark_date:    str
    price_benchmark_note:    str
    panel_tier:              str
    panel_tier_label:        str
    inverter_tier:           str
    inverter_tier_label:     str
    mounting_type:           str
    mounting_label:          str
    include_net_metering_fee: bool
    capex_items:             list[CapExLineItem] = []
    total_capex_pkr:         float
    cost_per_kwp_pkr:        float
    cost_per_watt_pkr:       float
    # Tariff & provider coverage
    tariff_context:          CostTariffContext
    # Self-use & export scenario
    self_use_fraction:                      float
    self_use_denominator:                   str
    self_use_formula:                       str
    realized_self_use_of_generation_pct:    float
    realized_self_use_of_consumption_pct:   float
    export_regime:                          str
    export_rate_pkr_per_kwh:                float
    export_policy_disclosure:               str
    # Monthly breakdown (12 months with strict energy conservation)
    monthly:                 list[MonthlyCostPoint] = []
    # Year-1 annual totals
    annual_consumption_kwh:          float
    annual_generation_kwh:           float
    annual_self_use_kwh:             float
    annual_import_kwh:               float
    annual_export_kwh:               float
    annual_bill_before_pkr:          float
    annual_bill_after_pkr:           float
    annual_fixed_charges_before_pkr: float
    annual_fixed_charges_after_pkr:  float
    annual_avoided_bill_pkr:         float
    annual_export_credit_pkr:        float
    annual_gross_savings_pkr:        float
    annual_om_pkr:                   float
    annual_net_savings_year1_pkr:    float
    monthly_avg_net_savings_year1_pkr: float
    bill_reduction_pct:              float
    # Payback & lifecycle net savings
    simple_payback_years:             Optional[float] = None
    payback_status:                   str   # finite | exceeds_analysis_horizon | no_payback | no_system_cost
    payback_label:                    str
    analysis_years:                   int
    degradation_rate_pct_per_year:    float
    tariff_escalation_pct_per_year:   float
    inverter_replacement_year:        int
    inverter_replacement_cost_pkr:    float
    gross_degraded_savings_10yr_pkr:  float
    net_savings_10yr_pkr:             float
    gross_degraded_savings_lifecycle_pkr: float
    total_om_lifecycle_pkr:           float
    total_replacements_lifecycle_pkr: float
    net_savings_lifecycle_pkr:        float
    cumulative_payback_year:          Optional[int] = None
    lifecycle_cashflow:               list[LifecycleYearPoint] = []
    emi_summary:                      EMISummary
    assumptions:                      list[str] = []
    disclaimers:                      list[str] = []


# ════════════════════════════════════════════════════════════
# FR_06 — BATTERY BACKUP PLANNER
# ════════════════════════════════════════════════════════════
class CriticalApplianceInput(BaseModel):
    name:         str
    category:     str   = Field(default="other", validation_alias=AliasChoices("category", "cat"))
    qty:          int   = Field(ge=1)
    watt:         float = Field(gt=0, description="Rated active running power per unit (W)")
    duty_factor:  float = Field(default=1.0, gt=0.0, le=1.0,
        description="Explicit outage duty/diversity factor (0 < duty_factor <= 1.0)")
    selected:     bool  = Field(default=True,
        description="Whether this appliance is included in the critical backup circuit")
    surge_w:      Optional[float] = Field(default=None, ge=0.0,
        description="Optional startup active surge power per unit (W); kept separate from VA")
    surge_va:     Optional[float] = Field(default=None, ge=0.0,
        description="Optional startup apparent surge power per unit (VA); kept separate from W")
    surge_source: Optional[str]   = Field(default=None,
        description="Provenance of surge value: user_entered | indicative_preset | unknown")


class BatteryBackupInput(BaseModel):
    market_battery_id: Optional[str] = Field(default=None, max_length=120)
    appliances:             list[CriticalApplianceInput] = Field(default=[])
    backup_hours:           float = Field(gt=0.0, le=72.0,
        description="Requested outage backup duration in hours (must be > 0 and <= 72)")
    use_demo_fallback:      bool  = Field(default=False,
        description="Explicit opt-in to representative 410 W essential demo load when no appliances are supplied")
    selected_scenario_id:   Optional[str]   = Field(default=None,
        description="Optional preferred battery option: lfp_48v | tubular_48v | tubular_24v | agm_gel_48v")
    system_bus_voltage_v:   Optional[int]   = Field(default=None,
        description="Optional DC bus voltage (12, 24, or 48 V)")
    inverter_continuous_kw: Optional[float] = Field(default=None, gt=0.0, le=100.0,
        description="Optional hybrid/UPS inverter continuous active rating (kW)")
    inverter_surge_w:       Optional[float] = Field(default=None, gt=0.0, le=200000.0,
        description="Optional inverter startup surge rating in active Watts (W)")
    inverter_surge_va:      Optional[float] = Field(default=None, gt=0.0, le=200000.0,
        description="Optional inverter startup surge rating in apparent Volt-Amperes (VA)")
    explicit_peak_surge_w:  Optional[float] = Field(default=None, gt=0.0,
        description="Optional aggregate simultaneous startup surge override (W)")
    explicit_peak_surge_va: Optional[float] = Field(default=None, gt=0.0,
        description="Optional aggregate simultaneous startup surge override (VA)")
    pricing_mode:           str             = Field(default="indicative_range",
        description="'indicative_range' (dated Q4 2026 Pakistan range) or 'user_quote'")
    user_unit_price_pkr:    Optional[float] = Field(default=None, gt=0.0,
        description="User-supplied price per battery unit (PKR) when pricing_mode='user_quote'")
    user_install_cost_pkr:  Optional[float] = Field(default=0.0, ge=0.0,
        description="User-supplied installation/cabling/breaker cost (PKR) when pricing_mode='user_quote'")
    user_quote_note:        Optional[str]   = Field(default=None)


class CriticalApplianceBreakdown(BaseModel):
    name:              str
    category:          str
    qty:               int
    watt:              float
    duty_factor:       float
    rated_connected_w: float
    continuous_w:      float
    energy_kwh:        float
    surge_w_per_unit:  Optional[float] = None
    surge_va_per_unit: Optional[float] = None
    surge_source:      str = "unknown"


class PowerAndSurgeAssessment(BaseModel):
    rated_connected_w:          float
    continuous_load_w:          float
    continuous_load_kw:         float
    peak_surge_w:               Optional[float] = None
    peak_surge_va:              Optional[float] = None
    surge_data_coverage:        str   # complete | partial | unknown | explicit_override
    appliances_missing_surge:   list[str] = []
    inverter_continuous_kw:     Optional[float] = None
    inverter_surge_w:           Optional[float] = None
    inverter_surge_va:          Optional[float] = None
    continuous_utilization_pct: Optional[float] = None
    continuous_adequacy_status: str   # modeled_adequate | modeled_insufficient | not_evaluated_missing_inverter_rating
    continuous_adequacy_note:   str
    surge_adequacy_status:      str   # modeled_adequate | modeled_adequate_partial_data | modeled_insufficient | not_evaluated_unknown_data | not_evaluated_unit_mismatch
    surge_adequacy_note:        str
    unit_separation_note:       str


class BatteryCostBreakdown(BaseModel):
    pricing_mode:               str   # indicative_range | user_quote
    benchmark_date:             str
    unit_price_low_pkr:         float
    unit_price_mid_pkr:         float
    unit_price_high_pkr:        float
    battery_cost_low_pkr:       float
    battery_cost_mid_pkr:       float
    battery_cost_high_pkr:      float
    install_allowance_low_pkr:  float
    install_allowance_mid_pkr:  float
    install_allowance_high_pkr: float
    total_cost_low_pkr:         float
    total_cost_mid_pkr:         float
    total_cost_high_pkr:        float
    cost_per_usable_kwh_mid_pkr: float
    pricing_note:               str


class BatteryBankOption(BaseModel):
    id:                        str
    name:                      str
    short_name:                str
    chemistry:                 str
    model_label:               str
    reference_class:           str
    description:               str
    color:                     str
    tags:                      list[str] = []
    bus_voltage_v:             int
    unit_voltage_v:            float
    unit_ah:                   float
    series_units_per_string:   int
    parallel_strings:          int
    total_units:               int
    string_topology_label:     str
    dod:                       float
    dod_note:                  str
    discharge_efficiency:      float
    efficiency_note:           str
    unit_nameplate_kwh:        float
    unit_usable_ac_kwh:        float
    required_dc_nameplate_kwh: float
    total_nameplate_kwh:       float
    total_usable_ac_kwh:       float
    modeled_runtime_hours:     float
    meets_duration_target:     bool
    cycle_life_range:          str
    indicative_lifespan:       str
    weight_per_unit_kg:        float
    total_weight_kg:           float
    bms_included:              bool
    cost:                      BatteryCostBreakdown
    warnings:                  list[str] = []


class BatteryBackupResult(BaseModel):
    market_comparison: Optional[dict] = None
    market_starting_options: list[dict] = Field(default_factory=list)
    load_source:              str
    is_demo_fallback:         bool
    backup_hours:             float
    selected_appliance_count: int
    appliances:               list[CriticalApplianceBreakdown] = []
    rated_connected_w:        float
    continuous_load_w:        float
    continuous_load_kw:       float
    required_ac_energy_kwh:   float
    power_and_surge:          PowerAndSurgeAssessment
    recommended_scenario_id:  str
    recommended_reason:       str
    selected_scenario_id:     str
    options:                  list[BatteryBankOption] = []
    pricing_mode:             str
    price_benchmark_date:     str
    price_benchmark_sources:  list[str] = []
    assumptions:              list[str] = []
    disclaimers:              list[str] = []


# ════════════════════════════════════════════════════════════
# FR_07 — STANDALONE SOLAR SYSTEM COMPARISON
# ════════════════════════════════════════════════════════════
class ComparisonOptionInput(BaseModel):
    panel_watt: Optional[int] = Field(default=None, ge=100, le=800)
    label:                    Optional[str]   = Field(default=None, max_length=80)
    target_ac_kw:             Optional[float] = Field(
        default=None, gt=0.0, le=50.0,
        description="Conceptual nominal AC class (kW AC) converted to whole panels; optional if panel_count is set",
    )
    panel_count:              Optional[int]   = Field(
        default=None, ge=1, le=200,
        description="Explicit whole panel count (takes precedence over target_ac_kw if provided)",
    )
    panel_tier:               Optional[str]   = None
    inverter_tier:            Optional[str]   = None
    mounting_type:            Optional[str]   = None
    include_net_metering_fee: Optional[bool]  = None
    meter_connection_cost_pkr: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    capex_mode:               Optional[str]   = None
    custom_capex_pkr:         Optional[float] = Field(default=None, ge=0.0)
    custom_capex_note:        Optional[str]   = None


class SystemComparisonInput(BaseModel):
    market_panel_id: Optional[str] = Field(default=None, max_length=120)
    bill_history: Optional[list[BillHistoryEntry]] = Field(default=None, max_length=12)
    sizing_target: Literal["annual_average", "peak_month"] = "annual_average"
    # Shared site & household assumptions (identical across all compared configurations)
    city:               str   = Field(default="Lahore")
    monthly_kwh:        float = Field(gt=0.0, le=20000.0,
        description="Shared household monthly electricity consumption (kWh/month)")
    panel_watt:         int   = Field(default=585, ge=100, le=800)
    performance_ratio:  Optional[float] = Field(default=None, ge=0.50, le=0.95)
    safety_margin:      float = Field(default=1.0, ge=1.0, le=2.0)
    # Optional FR_04 roof feasibility constraints (never inferred when omitted)
    roof_area_sqft:     Optional[float] = Field(default=None)
    roof_length_ft:     Optional[float] = Field(default=None)
    roof_width_ft:      Optional[float] = Field(default=None)
    roof_type:          str   = Field(default="flat")
    roof_orientation:   str   = Field(default="south")
    roof_shading:       str   = Field(default="none")
    usable_area_ratio:  Optional[float] = Field(default=None)
    panel_length_mm:    Optional[float] = Field(default=None)
    panel_width_mm:     Optional[float] = Field(default=None)
    # Shared official tariff & billing context
    provider:           str   = Field(default="LESCO")
    tariff_category:    str   = Field(default="A-1a")
    billing_month:      str   = Field(default="2026-11")
    sanctioned_load_kw: float = Field(default=2.0, gt=0.0)
    protection_status:  str   = Field(default="unknown")
    # Shared equipment, CapEx, self-use, export & lifecycle defaults
    capex_mode:                     str   = Field(default="itemized")
    panel_tier:                     str   = Field(default="standard")
    inverter_tier:                  str   = Field(default="growatt")
    mounting_type:                  str   = Field(default="anodized")
    include_net_metering_fee:       bool  = Field(default=False)
    meter_connection_cost_pkr: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    self_use_fraction:              float = Field(default=0.50, ge=0.0, le=1.0)
    self_use_denominator:           str   = Field(default="generation")
    export_regime:                  str   = Field(default="no_export_credit")
    export_rate_pkr_per_kwh:        Optional[float] = Field(default=None, ge=0.0)
    export_regime_note:             Optional[str]   = None
    analysis_years:                 int   = Field(default=25, ge=1, le=30)
    degradation_rate_pct_per_year:  float = Field(default=0.5, ge=0.0, le=5.0)
    annual_om_pkr:                  Optional[float] = Field(default=None, ge=0.0)
    inverter_replacement_year:      int   = Field(default=12, ge=0, le=30)
    inverter_replacement_cost_pkr:  Optional[float] = Field(default=None, ge=0.0)
    tariff_escalation_pct_per_year: float = Field(default=0.0, ge=-10.0, le=20.0)
    # 2 to 3 distinct candidate configurations
    options: list[ComparisonOptionInput] = Field(..., min_length=2, max_length=3)


class ComparisonOptionResult(BaseModel):
    option_id:              str
    label:                  str
    sizing_basis:           str   # target_ac_kw | explicit_panels
    requested_target_ac_kw: Optional[float] = None
    requested_panels:       int
    feasible_panels:        int
    panel_watt:             int
    installed_dc_kwp:       float
    nominal_inverter_ac_kw: float
    dc_ac_ratio:            float
    ac_feasibility_note:    str
    roof_fit_status:        str   # not_evaluated | fits_planning_area | exceeds_roof_limit_capped | zero_panels_fit
    roof_fit_note:          str
    exceeds_roof_limit:     bool  = False
    # Equipment & indicative CapEx
    capex_mode:               str
    panel_tier:               str
    panel_tier_label:         str
    inverter_tier:            str
    inverter_tier_label:      str
    mounting_type:            str
    mounting_label:           str
    include_net_metering_fee: bool
    capex_items: list[CapExLineItem] = Field(default_factory=list)
    total_capex_pkr:          float
    cost_per_kwp_pkr:         float
    cost_per_watt_pkr:        float
    # Production & energy conservation (valid even when tariff is unavailable)
    annual_generation_kwh:                float
    monthly_avg_generation_kwh:           float
    annual_coverage_pct:                  float
    annual_self_use_kwh:                  float
    annual_import_kwh:                    float
    annual_export_kwh:                    float
    realized_self_use_of_generation_pct:  float
    realized_self_use_of_consumption_pct: float
    lowest_month_name:                    str
    lowest_month_yield_kwh:               float
    lowest_month_shortfall_kwh:           float
    co2_impact:                           CO2Result
    # Tariff-dependent financial & lifecycle metrics (explicitly None when tariff unavailable)
    cost_metrics_available:               bool
    cost_unavailable_reason:              Optional[str]   = None
    annual_bill_before_pkr:               Optional[float] = None
    annual_bill_after_pkr:                Optional[float] = None
    bill_reduction_pct:                   Optional[float] = None
    annual_avoided_bill_pkr:              Optional[float] = None
    annual_export_credit_pkr:             Optional[float] = None
    annual_om_pkr:                        Optional[float] = None
    annual_net_savings_year1_pkr:         Optional[float] = None
    monthly_avg_net_savings_year1_pkr:    Optional[float] = None
    simple_payback_years:                 Optional[float] = None
    payback_status:                       str   # finite | exceeds_analysis_horizon | no_payback | no_system_cost | tariff_unavailable
    payback_label:                        str
    cumulative_payback_year:              Optional[int]   = None
    net_savings_10yr_pkr:                 Optional[float] = None
    roi_10yr_pct:                         Optional[float] = None
    gross_degraded_savings_lifecycle_pkr: Optional[float] = None
    total_om_lifecycle_pkr:               Optional[float] = None
    total_replacements_lifecycle_pkr:     Optional[float] = None
    net_savings_lifecycle_pkr:            Optional[float] = None
    lifecycle_roi_pct:                    Optional[float] = None
    lifecycle_cashflow:                   list[LifecycleYearPoint] = []


class SystemComparisonResult(BaseModel):
    city:                        str
    monthly_kwh:                 float
    annual_load_kwh:             float
    daily_kwh:                   float
    panel_watt:                  int
    performance_ratio:           float
    effective_pr:                float
    irradiance_meta:             IrradianceMetadata
    recommended_panels:          int
    required_dc_kwp:             float
    roof_evaluated:              bool
    roof_feasibility:            Optional[RoofFeasibilityResult] = None
    # Shared tariff & economic context
    provider:                    str
    tariff_category:             str
    billing_month:               str
    sanctioned_load_kw:          float
    protection_status:           str
    tariff_available:            bool
    tariff_unavailable_reason:   Optional[str] = None
    tariff_context:              Optional[CostTariffContext] = None
    provider_support_matrix:     list[ProviderCoverageEntry] = []
    self_use_fraction:           float
    self_use_denominator:        str
    export_regime:               str
    export_rate_pkr_per_kwh:     float
    analysis_years:              int
    roi_horizon_years:           int
    roi_formula_note:            str
    price_benchmark_date:        str
    # Compared options & summary pointers
    options:                       list[ComparisonOptionResult] = []
    best_lifecycle_net_option_id:  Optional[str] = None
    fastest_payback_option_id:     Optional[str] = None
    highest_production_option_id:  Optional[str] = None
    assumptions:                   list[str] = []
    disclaimers:                   list[str] = []


SolarResult.model_rebuild()
