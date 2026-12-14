# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — SOLAR SYSTEM CALCULATOR (FR_10 + FR_03)
#
# Pure physics-backed solar sizing engine separated from the
# NASA POWER data provider (app/services/nasa_power_service.py).
#
# Core monthly & annual physics (365-day consistent basis):
#   monthly_yield[m] = POA_opt[m] * days[m] * installed_dc_kwp * PR
#   annual_yield     = sum(monthly_yield[m] for m in 0..11)
#   annual_load      = daily_kwh * 365
#   monthly_load[m]  = daily_kwh * days[m]   (constant-load baseline)
#
# Whole-panel sizing:
#   required_dc_kwp  = (annual_load * safety_margin) / (sum(POA_opt[m] * days[m]) * PR)
#   panel_count      = ceil((required_dc_kwp * 1000) / panel_watt)
#   installed_dc_kwp = (panel_count * panel_watt) / 1000
#
# Strict separation:
#   - required_dc_kwp        (DC kWp needed for target)
#   - installed_dc_kwp       (whole-panel DC kWp)
#   - nominal_inverter_ac_kw (nominal AC inverter class, NOT a verified electrical pairing)
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Optional

from app.schemas.calculator import (
    ApplianceItem,
    BillHistoryEntry,
    BillHistorySummary,
    IrradianceMetadata,
    MonthlyYieldPoint,
    PanelOptionComparison,
    PanelSizeChoice,
    SolarResult,
    SolarTierOption,
)
from app.services.bill_calculator import calculate_bill
from app.services.co2_calculator import calculate_co2
from app.services.market_catalogue import has_current_panel_price, market_records
from app.services.nasa_power_service import (
    DAYS_PER_MONTH,
    MONTH_NAMES,
    IrradianceProfile,
    get_city_irradiance,
)
from app.services.roof_calculator import MODULE_SPECS, ROOF_TYPE_GCR, calculate_roof_feasibility, resolve_module_spec

# Load static city table only for legacy get_city_psh() compatibility
_CITIES_PATH = Path(__file__).parent.parent / "data" / "cities.json"
_CITIES: dict[str, dict] = {
    c["name"]: c for c in json.loads(_CITIES_PATH.read_text(encoding="utf-8"))
}

# Standard residential system tiers offered in Pakistan (kW AC nominal)
AVAILABLE_SYSTEM_TIERS_KW: tuple[float, ...] = (3.0, 5.0, 8.0, 10.0, 15.0)
NOMINAL_INVERTER_CLASSES_KW: tuple[float, ...] = (3.0, 5.0, 6.0, 8.0, 10.0, 15.0)

# Configurable default Performance Ratio (PR) grounded in PVGIS v5.3 Pakistan benchmarks:
# Karachi 29° S: l_total = -23.89% -> PR = 76.11%
# Lahore  34° S: l_total = -25.34% -> PR = 74.66%
DEFAULT_PERFORMANCE_RATIO: float = 0.76
DEFAULT_SAFETY_MARGIN: float = 1.0
DEFAULT_PANEL_WATT: int = 585
MAX_NOMINAL_DC_AC_RATIO: float = 1.25

# Seasonal load multipliers — Jan to Dec (preserved for netmeter_service.py)
SEASONAL = [0.75, 0.78, 0.88, 0.95, 1.15, 1.25, 1.30, 1.20, 1.05, 0.90, 0.72, 0.68]

# Solar generation seasonal profile (preserved for netmeter_service.py)
SOLAR_PROFILE = [0.80, 0.87, 0.96, 1.04, 1.14, 1.18, 1.12, 1.06, 0.99, 0.90, 0.80, 0.74]

# Area-only footprint per panel (sq.ft) — full FR_04 roof shading/orientation out of scope
SQFT_PER_PANEL: dict[int, int] = {400: 18, 500: 21, 550: 23, 585: 28, 640: 30}

COST_PER_KW = 185_000.0  # Rs per installed kW (repo baseline; FR_05 overhaul out of scope)
DEMO_DAILY_KWH = 22.0


def get_city_psh(city: str) -> float:
    """Legacy helper returning static Peak Sun Hours for the given city (default 5.0 if unknown)."""
    return float(_CITIES.get(city, {}).get("psh", 5.0))


def appliances_to_kwh(appliances: list[ApplianceItem]) -> tuple[float, float]:
    """
    Convert appliance list to daily and 30-day monthly kWh consumption (legacy helper preserved).
    """
    daily = sum(
        a.daily_kwh if a.daily_kwh is not None else (a.qty * a.watt * a.hours_day) / 1000.0
        for a in appliances
    )
    monthly = sum(
        (a.daily_kwh if a.daily_kwh is not None else a.qty * a.watt * a.hours_day / 1000.0 * a.days_week / 7.0) * 30.0
        for a in appliances
    )
    return round(daily, 3), round(monthly, 2)


def _appliances_to_annual_daily(appliances: list[ApplianceItem]) -> tuple[float, float, float]:
    """
    Derive consistent 365-day daily average, average calendar month, and annual kWh from appliances.
    """
    daily_avg = sum(
        a.daily_kwh if a.daily_kwh is not None else a.qty * a.watt * a.hours_day / 1000.0 * a.days_week / 7.0
        for a in appliances
    )
    annual_kwh = daily_avg * 365.0
    avg_month_kwh = annual_kwh / 12.0
    return round(daily_avg, 3), round(avg_month_kwh, 2), round(annual_kwh, 2)


def _select_recommended_tier(
    raw_required_dc_kwp: float,
    tiers: tuple[float, ...] = AVAILABLE_SYSTEM_TIERS_KW,
) -> tuple[Optional[float], bool, float]:
    """
    Choose the smallest offered tier >= raw_required_dc_kwp (with 1e-9 float tolerance).
    If no offered tier meets raw_required_dc_kwp, return (None, False, shortfall_kw).
    """
    eps = 1e-9
    for tier in tiers:
        if tier + eps >= raw_required_dc_kwp:
            return float(tier), True, 0.0
    shortfall = round(max(0.0, raw_required_dc_kwp - tiers[-1]), 2)
    return None, False, shortfall


def _select_nominal_inverter_ac_kw(installed_dc_kwp: float) -> tuple[float, float, str]:
    """
    Select a nominal AC inverter class keeping DC/AC ratio <= 1.25 where possible.
    Explicitly disclaims electrical string/MPPT verification.
    """
    chosen_ac: Optional[float] = None
    for inv_kw in NOMINAL_INVERTER_CLASSES_KW:
        if installed_dc_kwp / inv_kw <= MAX_NOMINAL_DC_AC_RATIO + 1e-9:
            chosen_ac = float(inv_kw)
            break
    if chosen_ac is None:
        chosen_ac = float(math.ceil(installed_dc_kwp / MAX_NOMINAL_DC_AC_RATIO))

    dc_ac_ratio = round(installed_dc_kwp / chosen_ac, 2) if chosen_ac > 0 else 0.0
    note = (
        f"Nominal {chosen_ac:g} kW AC inverter class only (DC/AC ratio {dc_ac_ratio:.2f}). "
        "Not a verified electrical pairing — confirm module cold-temp Voc, Vmp MPPT window, "
        "and Isc limits against the specific inverter datasheet before purchase."
    )
    return chosen_ac, dc_ac_ratio, note


def _parse_and_analyze_bill_history(
    bill_history: list[BillHistoryEntry],
    profile: IrradianceProfile,
    performance_ratio: float,
    safety_margin: float,
    panel_watt: int,
    sizing_target: str,
) -> tuple[
    float,                      # daily_kwh
    float,                      # monthly_kwh (mean of observed)
    float,                      # annual_load_kwh
    list[float],                # monthly_loads (12 calendar months Jan..Dec)
    list[bool],                 # monthly_load_observed (12 flags)
    list[Optional[str]],        # monthly_observed_periods (12 YYYY-MM or None)
    BillHistorySummary,
    float,                      # active raw_required_dc_kwp
]:
    """
    Validate and analyze 1..12 dated monthly bill history entries.
    - Rejects invalid YYYY-MM, duplicate months, >12 entries, negative units, or all-zero totals.
    - Preserves actual 0 kWh months as observed (distinct from missing months; never zero-fills gaps).
    - Reports measured annual total ONLY for a full 12 consecutive months.
    - Computes both Annual/Average plan and Highest-Observed-Month plan using city NASA POWER POA
      for that specific peak month (never peak_month * 12).
    """
    if len(bill_history) > 12:
        raise ValueError("Bill history supports at most 12 monthly records.")

    parsed: list[tuple[int, int, str, float]] = []
    seen_ym: set[str] = set()
    for item in bill_history:
        ym_raw = str(item.month or "").strip()
        m = re.match(r"^(\d{4})-(\d{2})$", ym_raw)
        if not m:
            raise ValueError(f"Invalid billing month '{item.month}'. Expected YYYY-MM format (e.g., '2026-07').")
        year, mon = int(m.group(1)), int(m.group(2))
        if not (2000 <= year <= 2100 and 1 <= mon <= 12):
            raise ValueError(f"Billing month '{item.month}' is out of valid range.")
        ym = f"{year:04d}-{mon:02d}"
        if ym in seen_ym:
            raise ValueError(f"Duplicate billing month '{ym}' in bill history. Each month may appear only once.")
        seen_ym.add(ym)

        units = float(item.units_kwh)
        if not math.isfinite(units) or units < 0 or units > 100_000.0:
            raise ValueError(f"Invalid units ({item.units_kwh}) for month '{ym}'. Enter 0 or a positive kWh value.")
        parsed.append((year, mon, ym, round(units, 2)))

    if not parsed:
        raise ValueError("Bill history must contain at least one monthly record.")

    parsed.sort(key=lambda t: (t[0], t[1]))
    observed_count = len(parsed)
    observed_total = sum(t[3] for t in parsed)
    if observed_total <= 0:
        raise ValueError(
            "Observed bill history totals 0 kWh across all recorded months. "
            "Add at least one positive usage month or use the Appliance Manager to size a new system."
        )

    is_full_consecutive = (
        observed_count == 12
        and all(
            ((parsed[i][0] * 12 + parsed[i][1]) - (parsed[i - 1][0] * 12 + parsed[i - 1][1])) == 1
            for i in range(1, 12)
        )
    )

    observed_mean = observed_total / observed_count
    zero_count = sum(1 for t in parsed if t[3] == 0.0)

    # Map latest observation per calendar month (1..12) for the Jan..Dec profile
    cal_observed: dict[int, tuple[str, float]] = {}
    for _, mon, ym, units in parsed:
        cal_observed[mon] = (ym, units)

    monthly_loads: list[float] = []
    monthly_observed: list[bool] = []
    monthly_periods: list[Optional[str]] = []
    for cal_m in range(1, 13):
        if cal_m in cal_observed:
            ym, units = cal_observed[cal_m]
            monthly_loads.append(units)
            monthly_observed.append(True)
            monthly_periods.append(ym)
        else:
            monthly_loads.append(round(observed_mean, 2))
            monthly_observed.append(False)
            monthly_periods.append(None)

    if is_full_consecutive:
        measured_annual = round(observed_total, 2)
        annual_load_kwh = measured_annual
        annual_basis_label = "Measured 12-month consecutive annual total"
        coverage_label = f"12 of 12 consecutive months ({parsed[0][2]} to {parsed[-1][2]})"
    else:
        measured_annual = None
        annual_load_kwh = round(observed_mean * 12.0, 2)
        annual_basis_label = f"Annualized preliminary estimate ({observed_count} observed month{'s' if observed_count != 1 else ''})"
        coverage_label = f"{observed_count} of 12 months recorded ({parsed[0][2]}" + (
            f" to {parsed[-1][2]}" if observed_count > 1 else ""
        ) + ")"

    monthly_kwh = round(observed_mean, 2)
    daily_kwh = round(annual_load_kwh / 365.0, 3)

    # Highest recorded month (break ties by most recent month)
    highest = max(parsed, key=lambda t: (t[3], t[0], t[1]))
    peak_cal_idx = highest[1] - 1
    peak_month_name = MONTH_NAMES[peak_cal_idx]
    peak_month_poa = float(profile.poa_optimal_monthly[peak_cal_idx])
    peak_month_days = int(DAYS_PER_MONTH[peak_cal_idx])

    # Missing Pakistan summer cooling months (May–Aug)
    summer_months = (5, 6, 7, 8)
    missing_summer = [MONTH_NAMES[m - 1] for m in summer_months if m not in cal_observed]
    missing_summer_warning: Optional[str] = None
    if not is_full_consecutive and missing_summer:
        missing_summer_warning = (
            f"Missing peak summer cooling month(s): {', '.join(missing_summer)}. "
            "Annualized load and peak demand may be higher during summer AC months — "
            "add summer bills if available, or use the Appliance Manager for a new AC (avoid double-counting existing appliances)."
        )

    # Annual/Average plan vs Highest-Observed-Month plan (using peak month's NASA POWER POA, NOT peak*12)
    annual_poa = profile.annual_poa_kwh_m2
    annual_plan_raw_dc = (annual_load_kwh * safety_margin) / (annual_poa * performance_ratio)
    peak_plan_raw_dc = (highest[3] * safety_margin) / (peak_month_poa * peak_month_days * performance_ratio)

    annual_plan_panels = math.ceil((annual_plan_raw_dc * 1000.0) / panel_watt)
    peak_plan_panels = math.ceil((peak_plan_raw_dc * 1000.0) / panel_watt)

    active_raw_dc = peak_plan_raw_dc if sizing_target == "peak_month" else annual_plan_raw_dc

    summary = BillHistorySummary(
        observed_months_count=observed_count,
        is_full_consecutive_year=is_full_consecutive,
        coverage_label=coverage_label,
        observed_mean_monthly_kwh=round(observed_mean, 2),
        measured_annual_total_kwh=measured_annual,
        annualized_estimate_kwh=annual_load_kwh,
        annual_basis_label=annual_basis_label,
        highest_month_ym=highest[2],
        highest_month_name=peak_month_name,
        highest_month_units_kwh=highest[3],
        highest_month_poa_kwh_m2_day=round(peak_month_poa, 4),
        highest_month_days=peak_month_days,
        zero_months_count=zero_count,
        missing_summer_months=missing_summer,
        missing_summer_warning=missing_summer_warning,
        annual_plan_required_dc_kwp=round(annual_plan_raw_dc, 3),
        annual_plan_panel_count=annual_plan_panels,
        peak_plan_required_dc_kwp=round(peak_plan_raw_dc, 3),
        peak_plan_panel_count=peak_plan_panels,
        active_sizing_target=sizing_target,
    )

    return (
        daily_kwh,
        monthly_kwh,
        annual_load_kwh,
        monthly_loads,
        monthly_observed,
        monthly_periods,
        summary,
        active_raw_dc,
    )


def _compute_monthly_yield_series(
    poa_monthly: tuple[float, ...],
    installed_dc_kwp: float,
    performance_ratio: float,
    daily_kwh: float,
    monthly_loads: Optional[list[float]] = None,
    monthly_load_observed: Optional[list[bool]] = None,
    monthly_observed_periods: Optional[list[Optional[str]]] = None,
) -> tuple[list[MonthlyYieldPoint], float, MonthlyYieldPoint, int, float]:
    """
    Compute 12-month yield vs load on the exact 365-day calendar.
      monthly_yield[m] = poa_monthly[m] * days[m] * installed_dc_kwp * performance_ratio
      monthly_load[m]  = monthly_loads[m] (when bill history is provided) OR daily_kwh * days[m]
    """
    points: list[MonthlyYieldPoint] = []
    annual_yield_raw = 0.0
    shortfall_months = 0
    total_shortfall_raw = 0.0

    for idx in range(12):
        days = DAYS_PER_MONTH[idx]
        poa = poa_monthly[idx]
        y_kwh = poa * days * installed_dc_kwp * performance_ratio
        l_kwh = float(monthly_loads[idx]) if monthly_loads is not None else (daily_kwh * days)
        shortfall = max(0.0, l_kwh - y_kwh)
        surplus = max(0.0, y_kwh - l_kwh)
        annual_yield_raw += y_kwh
        if shortfall > 0.05:
            shortfall_months += 1
            total_shortfall_raw += shortfall
        points.append(
            MonthlyYieldPoint(
                month=MONTH_NAMES[idx],
                days=days,
                poa_kwh_m2_day=round(poa, 4),
                yield_kwh=round(y_kwh, 1),
                load_kwh=round(l_kwh, 1),
                shortfall_kwh=round(shortfall, 1),
                surplus_kwh=round(surplus, 1),
                load_is_observed=monthly_load_observed[idx] if monthly_load_observed is not None else None,
                observed_period=monthly_observed_periods[idx] if monthly_observed_periods is not None else None,
            )
        )

    lowest_pt = min(points, key=lambda p: p.yield_kwh)
    return (
        points,
        round(annual_yield_raw, 1),
        lowest_pt,
        shortfall_months,
        round(total_shortfall_raw, 1),
    )


def _panel_comparison_counts(recommended_panel_count: int) -> list[int]:
    """
    Build whole-panel comparison counts.
    Always includes [5, 6, 7, 9] for residential loads (recommended <= 12) so the
    5 / 6 / 7 / 9 x 585W comparison is directly inspectable, plus recommended_panel_count.
    """
    if recommended_panel_count <= 12:
        counts = {5, 6, 7, 9, max(1, recommended_panel_count)}
    else:
        counts = {
            max(1, recommended_panel_count - 2),
            max(1, recommended_panel_count - 1),
            recommended_panel_count,
            recommended_panel_count + 2,
        }
    return sorted(counts)


def _build_panel_option(
    panel_count: int,
    panel_watt: int,
    recommended_panel_count: int,
    sqft_per: float,
    poa_monthly: tuple[float, ...],
    performance_ratio: float,
    daily_kwh: float,
    annual_load_kwh: float,
    safety_margin: float,
    monthly_loads: Optional[list[float]] = None,
) -> PanelOptionComparison:
    installed_dc_kwp = round((panel_count * panel_watt) / 1000.0, 3)
    inv_ac_kw, dc_ac_ratio, pairing_note = _select_nominal_inverter_ac_kw(installed_dc_kwp)
    _, annual_yield, lowest_pt, shortfall_months, total_shortfall = _compute_monthly_yield_series(
        poa_monthly=poa_monthly,
        installed_dc_kwp=installed_dc_kwp,
        performance_ratio=performance_ratio,
        daily_kwh=daily_kwh,
        monthly_loads=monthly_loads,
    )
    annual_cov = round((annual_yield / annual_load_kwh) * 100.0, 1) if annual_load_kwh > 0 else 0.0
    target_annual_kwh = annual_load_kwh * safety_margin
    meets_target = annual_yield + 0.05 >= target_annual_kwh
    is_rec = panel_count == recommended_panel_count

    if is_rec:
        viability = "Viable target match (minimum whole panels meeting target)"
    elif meets_target and lowest_pt.shortfall_kwh <= 0.0:
        viability = "Viable higher-headroom option (zero monthly shortfall)"
    elif meets_target:
        viability = "Viable higher-headroom option (exceeds annual target)"
    else:
        viability = "Undersized for annual target (requires grid supplement)"

    return PanelOptionComparison(
        panel_count=panel_count,
        panel_watt=panel_watt,
        installed_dc_kwp=installed_dc_kwp,
        nominal_inverter_ac_kw=inv_ac_kw,
        dc_ac_ratio=dc_ac_ratio,
        annual_yield_kwh=annual_yield,
        annual_coverage_pct=annual_cov,
        lowest_month_name=lowest_pt.month,
        lowest_month_yield_kwh=lowest_pt.yield_kwh,
        lowest_month_load_kwh=lowest_pt.load_kwh,
        lowest_month_shortfall_kwh=lowest_pt.shortfall_kwh,
        shortfall_months_count=shortfall_months,
        total_monthly_shortfall_kwh=total_shortfall,
        meets_annual_target=meets_target,
        is_recommended_count=is_rec,
        viability_label=viability,
        inverter_pairing_note=pairing_note,
        roof_sqft=math.ceil(panel_count * sqft_per),
    )


def _build_tier_option(
    tier_kw: float,
    raw_required_dc_kwp: float,
    daily_kwh: float,
    monthly_kwh: float,
    poa_monthly: tuple[float, ...],
    performance_ratio: float,
    panel_watt: int,
    cost_per_kw: float,
    sqft_per: float,
    bill_before_total: float,
    effective_rate: float,
    fca_per_unit: Optional[float],
) -> SolarTierOption:
    panel_count = math.ceil((tier_kw * 1000.0) / panel_watt)
    panel_array_kw = round((panel_count * panel_watt) / 1000.0, 3)
    roof_sqft = math.ceil(panel_count * sqft_per)

    _, annual_gen, _, _, _ = _compute_monthly_yield_series(
        poa_monthly=poa_monthly,
        installed_dc_kwp=panel_array_kw,
        performance_ratio=performance_ratio,
        daily_kwh=daily_kwh,
    )
    daily_gen = annual_gen / 365.0
    monthly_gen = annual_gen / 12.0
    coverage_pct = min(round((daily_gen / daily_kwh) * 100.0, 1), 100.0) if daily_kwh > 0 else 0.0

    grid_draw_after = max(0.0, monthly_kwh - monthly_gen)
    bill_after = calculate_bill(max(grid_draw_after, 1.0), fca_per_unit)

    monthly_saving = round(bill_before_total - bill_after.total_bill, 2)
    solar_offset = min(daily_gen, daily_kwh) * (365.0 / 12.0) * effective_rate
    monthly_saving = round(max(monthly_saving, solar_offset * 0.95), 2)
    annual_saving = round(monthly_saving * 12.0, 2)

    system_cost = round(panel_array_kw * cost_per_kw, 2)
    payback_years = round(system_cost / annual_saving, 2) if annual_saving > 0 else 0.0

    meets = tier_kw + 1e-9 >= raw_required_dc_kwp
    shortfall = 0.0 if meets else round(raw_required_dc_kwp - tier_kw, 2)

    return SolarTierOption(
        tier_kw=float(tier_kw),
        panel_count=panel_count,
        panel_array_kw=panel_array_kw,
        inverter_kw=float(tier_kw),
        daily_generation=round(daily_gen, 2),
        monthly_generation=round(monthly_gen, 1),
        annual_generation=round(annual_gen, 1),
        coverage_pct=coverage_pct,
        meets_required=meets,
        shortfall_kw=shortfall,
        roof_sqft=roof_sqft,
        system_cost=system_cost,
        monthly_saving=monthly_saving,
        annual_saving=annual_saving,
        payback_years=payback_years,
    )


def calculate_solar(
    city:               str,
    appliances:         list[ApplianceItem],
    manual_monthly_kwh: float | None = None,
    bill_history:       Optional[list[BillHistoryEntry]] = None,
    sizing_target:      str = "annual_average",
    performance_ratio:  float | None = None,
    efficiency:         float | None = None,
    safety_margin:      float = DEFAULT_SAFETY_MARGIN,
    panel_watt:         int   = DEFAULT_PANEL_WATT,
    cost_per_kw:        float = COST_PER_KW,
    fca_per_unit:       Optional[float] = None,
    use_demo_fallback:  bool  = False,
    irradiance_profile: Optional[IrradianceProfile] = None,
    allow_live_nasa:    Optional[bool] = None,
    roof_area_sqft:     Optional[float] = None,
    roof_length_ft:     Optional[float] = None,
    roof_width_ft:      Optional[float] = None,
    roof_type:          str = "flat",
    roof_orientation:   str = "south",
    roof_shading:       str = "none",
    usable_area_ratio:  Optional[float] = None,
    panel_length_mm:    Optional[float] = None,
    panel_width_mm:     Optional[float] = None,
) -> SolarResult:
    """
    Authoritative physics-backed solar sizing engine (FR_10 + FR_03).

    Data retrieval is delegated to nasa_power_service.get_city_irradiance() unless
    an IrradianceProfile is injected directly (keeping pure sizing testable and decoupled).
    """
    profile = irradiance_profile or get_city_irradiance(city, allow_live=allow_live_nasa)

    norm_target = (sizing_target or "annual_average").strip().lower()
    if norm_target not in {"annual_average", "peak_month"}:
        raise ValueError(
            f"Unsupported sizing_target '{sizing_target}'. Expected 'annual_average' or 'peak_month'."
        )

    # Resolve configurable Performance Ratio (PR); default 0.76 grounded in PVGIS v5.3
    if performance_ratio is not None:
        pr = float(performance_ratio)
    elif efficiency is not None:
        pr = float(efficiency)
    else:
        pr = DEFAULT_PERFORMANCE_RATIO
    if not (0.50 <= pr <= 1.0):
        raise ValueError("performance_ratio must be between 0.50 and 1.00.")

    # ── Load derivation (consistent 365-day annual basis, no silent demo substitution) ──
    annual_poa = profile.annual_poa_kwh_m2  # sum(POA_opt[m] * days[m])
    monthly_loads: Optional[list[float]] = None
    monthly_load_observed: Optional[list[bool]] = None
    monthly_observed_periods: Optional[list[Optional[str]]] = None
    bill_history_summary: Optional[BillHistorySummary] = None
    raw_required_dc_kwp: Optional[float] = None

    if bill_history:
        (
            daily_kwh,
            monthly_kwh,
            annual_load_kwh,
            monthly_loads,
            monthly_load_observed,
            monthly_observed_periods,
            bill_history_summary,
            raw_required_dc_kwp,
        ) = _parse_and_analyze_bill_history(
            bill_history=bill_history,
            profile=profile,
            performance_ratio=pr,
            safety_margin=safety_margin,
            panel_watt=panel_watt,
            sizing_target=norm_target,
        )
        load_source = (
            "bill_history_full_year"
            if bill_history_summary.is_full_consecutive_year
            else "bill_history_partial"
        )
        is_demo_fallback = False
    elif manual_monthly_kwh is not None:
        if manual_monthly_kwh <= 0:
            raise ValueError("manual_monthly_kwh must be greater than 0 kWh/month.")
        monthly_kwh = round(float(manual_monthly_kwh), 2)
        annual_load_kwh = round(monthly_kwh * 12.0, 2)
        daily_kwh = round(annual_load_kwh / 365.0, 3)
        load_source = "manual_monthly_kwh"
        is_demo_fallback = False
    elif appliances:
        daily_kwh, monthly_kwh, annual_load_kwh = _appliances_to_annual_daily(appliances)
        if daily_kwh <= 0 or annual_load_kwh <= 0:
            raise ValueError("Supplied appliances produce 0 kWh load; enter positive wattage, hours/day, and days/week.")
        load_source = "appliances"
        is_demo_fallback = False
    elif use_demo_fallback:
        daily_kwh = DEMO_DAILY_KWH
        annual_load_kwh = round(DEMO_DAILY_KWH * 365.0, 2)
        monthly_kwh = round(annual_load_kwh / 12.0, 2)
        load_source = "demo_fallback"
        is_demo_fallback = True
    else:
        raise ValueError(
            "No household load supplied. Provide at least one appliance, a positive manual_monthly_kwh, "
            "or dated bill_history entries (or pass use_demo_fallback=true for an explicit sample preview)."
        )

    # ── Required DC kWp & whole-panel sizing ─────────────────────
    if raw_required_dc_kwp is None:
        raw_required_dc_kwp = (annual_load_kwh * safety_margin) / (annual_poa * pr)
    required_dc_kwp = round(raw_required_dc_kwp, 3)
    required_kw = round(raw_required_dc_kwp, 2)

    # Continuous 0.5-kW step preserved for legacy callers
    system_kw = math.ceil(raw_required_dc_kwp * 2.0) / 2.0

    # Whole-panel sizing with selected module wattage
    panel_count = math.ceil((raw_required_dc_kwp * 1000.0) / panel_watt)
    installed_dc_kwp = round((panel_count * panel_watt) / 1000.0, 3)
    nominal_inverter_ac_kw, dc_ac_ratio, inverter_pairing_note = _select_nominal_inverter_ac_kw(installed_dc_kwp)
    modules = MODULE_SPECS.copy()
    sqft_per = SQFT_PER_PANEL.get(panel_watt, 24)  # Preserve legacy tier estimates for preset modules.
    if panel_length_mm is not None or panel_width_mm is not None:
        modules[panel_watt] = resolve_module_spec(panel_watt, panel_length_mm, panel_width_mm)
        sqft_per = modules[panel_watt].area_sqft
    roof_sqft = math.ceil(panel_count * sqft_per)

    # Standard tier evaluation preserved alongside whole-panel sizing
    recommended_tier_kw, meets_required_capacity, shortfall_kw = _select_recommended_tier(
        raw_required_dc_kwp, AVAILABLE_SYSTEM_TIERS_KW
    )

    # ── Monthly & annual yield for the recommended whole-panel array ──
    monthly_breakdown, annual_yield_kwh, lowest_pt, shortfall_months, total_shortfall = (
        _compute_monthly_yield_series(
            poa_monthly=profile.poa_optimal_monthly,
            installed_dc_kwp=installed_dc_kwp,
            performance_ratio=pr,
            daily_kwh=daily_kwh,
            monthly_loads=monthly_loads,
            monthly_load_observed=monthly_load_observed,
            monthly_observed_periods=monthly_observed_periods,
        )
    )
    annual_coverage_pct = round((annual_yield_kwh / annual_load_kwh) * 100.0, 1) if annual_load_kwh > 0 else 0.0
    daily_gen = annual_yield_kwh / 365.0
    monthly_gen = annual_yield_kwh / 12.0
    coverage_pct = min(annual_coverage_pct, 100.0)

    # ── Whole-panel comparison (includes 5 / 6 / 7 / 9 panels for residential loads) ──
    panel_options = [
        _build_panel_option(
            panel_count=cnt,
            panel_watt=panel_watt,
            recommended_panel_count=panel_count,
            sqft_per=sqft_per,
            poa_monthly=profile.poa_optimal_monthly,
            performance_ratio=pr,
            daily_kwh=daily_kwh,
            annual_load_kwh=annual_load_kwh,
            safety_margin=safety_margin,
            monthly_loads=monthly_loads,
        )
        for cnt in _panel_comparison_counts(panel_count)
    ]

    # ── Baseline financials (repo baseline preserved; FR_05 overhaul out of scope) ──
    bill_before = calculate_bill(monthly_kwh, fca_per_unit)
    effective_rate = bill_before.effective_rate
    grid_draw_after = max(0.0, monthly_kwh - monthly_gen)
    bill_after = calculate_bill(max(grid_draw_after, 1.0), fca_per_unit)

    monthly_saving = round(bill_before.total_bill - bill_after.total_bill, 2)
    solar_offset = min(daily_gen, daily_kwh) * (365.0 / 12.0) * effective_rate
    monthly_saving = round(max(monthly_saving, solar_offset * 0.95), 2)
    annual_saving = round(monthly_saving * 12.0, 2)

    system_cost = round(installed_dc_kwp * cost_per_kw, 2)
    payback_years = round(system_cost / annual_saving, 2) if annual_saving > 0 else 0.0
    bill_reduction_pct = round(
        ((bill_before.total_bill - bill_after.total_bill) / bill_before.total_bill) * 100.0, 1
    ) if bill_before.total_bill else 0.0

    # ── Standard tiers evaluated with the same NASA POWER monthly POA series ──
    tier_options = [
        _build_tier_option(
            tier_kw=t,
            raw_required_dc_kwp=raw_required_dc_kwp,
            daily_kwh=daily_kwh,
            monthly_kwh=monthly_kwh,
            poa_monthly=profile.poa_optimal_monthly,
            performance_ratio=pr,
            panel_watt=panel_watt,
            cost_per_kw=cost_per_kw,
            sqft_per=sqft_per,
            bill_before_total=bill_before.total_bill,
            effective_rate=effective_rate,
            fca_per_unit=fca_per_unit,
        )
        for t in AVAILABLE_SYSTEM_TIERS_KW
    ]

    pr_justification = (
        f"Planning Performance Ratio PR = {pr:.2f} (default 0.76 grounded in PVGIS v5.3 Pakistan benchmarks: "
        "Karachi 76.1% / Lahore 74.7% accounting for ~14% BOS/soiling/wiring + ~9–11% thermal losses; configurable 0.50–0.95)."
    )

    irradiance_meta = IrradianceMetadata(
        retrieval_status=profile.retrieval_status,
        dataset=profile.dataset,
        api_version=profile.api_version,
        climatology_range=profile.climatology_range,
        parameter=profile.parameter,
        units=profile.units,
        latitude=profile.latitude,
        longitude=profile.longitude,
        optimal_tilt_deg=profile.optimal_tilt_deg,
        optimal_orientation=profile.optimal_orientation,
        poa_optimal_annual=profile.poa_optimal_annual,
        ghi_annual=profile.ghi_annual,
        t2m_annual_c=profile.t2m_annual_c,
        snapshot_date=profile.snapshot_date,
        fallback_reason=profile.fallback_reason,
        reference_plane_note=(
            f"Optimal-tilt reference plane: {profile.parameter} ({profile.units}), annual fixed-tilt reference "
            f"{profile.poa_optimal_annual:.2f} at {profile.optimal_tilt_deg:.1f}° {profile.optimal_orientation} "
            f"(monthly series uses NASA monthly-optimal tilt, weighted mean {annual_poa / 365.0:.2f}). "
            "Unshaded optimal tilt assumed; flat, non-South, or shaded roofs yield less."
        ),
    )

    status_label = {
        "nasa_power_live": "Live NASA POWER API",
        "nasa_power_cached": "Cached NASA POWER API (30-day bounded cache)",
        "nasa_snapshot_fallback": f"Sourced local NASA POWER snapshot fallback ({profile.snapshot_date or 'local'})",
    }.get(profile.retrieval_status, profile.retrieval_status)

    sizing_assumptions = [
        f"Irradiance source: {status_label} for {profile.city} ({profile.latitude:.4f}°N, {profile.longitude:.4f}°E) — {profile.parameter} = {profile.poa_optimal_annual:.2f} {profile.units} at {profile.optimal_tilt_deg:.1f}° {profile.optimal_orientation} optimal tilt.",
        pr_justification,
        f"Consistent 365-day math: annual load = {daily_kwh:.2f} kWh/day × 365 = {annual_load_kwh:,.1f} kWh/yr; monthly yield = POA_opt[m] × days[m] × {installed_dc_kwp:.3f} kWp × {pr:.2f} PR = {annual_yield_kwh:,.1f} kWh/yr ({annual_coverage_pct:.1f}% annual coverage).",
        f"Whole-panel sizing: required {required_dc_kwp:.3f} kWp DC (margin ×{safety_margin:.2f}) → {panel_count} × {panel_watt}W = {installed_dc_kwp:.3f} kWp installed DC; nominal AC inverter class = {nominal_inverter_ac_kw:g} kW AC (DC/AC {dc_ac_ratio:.2f}; not an electrically verified string pairing).",
        f"Lowest production month ({lowest_pt.month}): {lowest_pt.yield_kwh:.1f} kWh yield vs {lowest_pt.load_kwh:.1f} kWh constant-load baseline (shortfall {lowest_pt.shortfall_kwh:.1f} kWh; {shortfall_months} month(s) with shortfall, total {total_shortfall:.1f} kWh/yr).",
    ]
    if bill_history_summary is not None:
        if bill_history_summary.is_full_consecutive_year:
            sizing_assumptions.insert(
                0,
                f"Bill history ({bill_history_summary.coverage_label}): Measured 12-month annual total = {bill_history_summary.measured_annual_total_kwh:,.1f} kWh/yr (mean {bill_history_summary.observed_mean_monthly_kwh:.1f} kWh/mo; highest month {bill_history_summary.highest_month_ym} = {bill_history_summary.highest_month_units_kwh:g} kWh).",
            )
        else:
            sizing_assumptions.insert(
                0,
                f"Bill history ({bill_history_summary.coverage_label}): Annualized preliminary estimate = {bill_history_summary.annualized_estimate_kwh:,.1f} kWh/yr from observed mean {bill_history_summary.observed_mean_monthly_kwh:.1f} kWh/mo; unobserved months are projected at the observed mean (never zero-filled).",
            )
        if norm_target == "peak_month":
            sizing_assumptions.insert(
                1,
                f"Peak-month energy target active: sized to generate {bill_history_summary.highest_month_units_kwh:g} kWh during {bill_history_summary.highest_month_name} ({bill_history_summary.highest_month_ym}) using {profile.city} NASA POWER {bill_history_summary.highest_month_poa_kwh_m2_day:.2f} kWh/m²/day × {bill_history_summary.highest_month_days} days × PR {pr:.2f} -> {bill_history_summary.peak_plan_required_dc_kwp:.3f} kWp DC (not peak × 12).",
            )
        if bill_history_summary.missing_summer_warning:
            sizing_assumptions.append(bill_history_summary.missing_summer_warning)
    if profile.fallback_reason:
        sizing_assumptions.insert(1, f"Fallback notice: {profile.fallback_reason}")
    if is_demo_fallback:
        sizing_assumptions.insert(
            0,
            f"Explicit demo preview active: sample household load ({DEMO_DAILY_KWH:.1f} kWh/day, {annual_load_kwh:,.0f} kWh/yr) because no appliances or manual kWh were supplied.",
        )

    # ── Optional FR_04 roof feasibility evaluation (shared yield model) ──
    roof_feasibility = None
    if roof_area_sqft is not None or roof_length_ft is not None or roof_width_ft is not None:
        roof_feasibility = calculate_roof_feasibility(
            required_panels=panel_count,
            required_dc_kwp=required_dc_kwp,
            panel_watt=panel_watt,
            poa_monthly=profile.poa_optimal_monthly,
            performance_ratio=pr,
            daily_kwh=daily_kwh,
            annual_load_kwh=annual_load_kwh,
            roof_area_sqft=roof_area_sqft,
            roof_length_ft=roof_length_ft,
            roof_width_ft=roof_width_ft,
            roof_type=roof_type,
            orientation=roof_orientation,
            shading=roof_shading,
            usable_area_ratio=usable_area_ratio,
            panel_length_mm=panel_length_mm,
            panel_width_mm=panel_width_mm,
            monthly_loads=monthly_loads,
            monthly_load_observed=monthly_load_observed,
            monthly_observed_periods=monthly_observed_periods,
        )

    # ── FR_08 single backend CO2 calculation (uses feasible generation when roof inputs apply) ──
    co2_gen_kwh = (
        roof_feasibility.feasible_annual_yield_kwh
        if roof_feasibility is not None
        else annual_yield_kwh
    )
    co2_impact = calculate_co2(
        annual_generation_kwh=co2_gen_kwh,
        annual_load_kwh=annual_load_kwh,
        is_roof_constrained=bool(roof_feasibility and roof_feasibility.is_roof_constrained),
    )

    # Use the unrounded energy target for every reference module. Without a
    # measured roof, use the general clear-space estimate and leave fit unknown.
    spacing = roof_feasibility.usable_area_ratio if roof_feasibility else ROOF_TYPE_GCR["unspecified"][0]
    choices = []
    for watts, module in modules.items():
        count = math.ceil(raw_required_dc_kwp * 1000 / watts)
        area = count * module.area_sqft / spacing
        choices.append(PanelSizeChoice(watt=watts, count=count, array_kwp=count * watts / 1000,
                                       reference_model=module.reference_model, length_mm=module.length_mm, width_mm=module.width_mm,
                                       gross_area_sqft=round(area, 1),
                                       fits=(area <= roof_feasibility.gross_area_sqft + 1e-9)
                                       if roof_feasibility else None))

    price = None
    selected_module = modules.get(panel_watt)
    if selected_module and selected_module.catalogue_id:
        row = next((r for r in market_records("panels") if r["panel_id"] == selected_module.catalogue_id), None)
        if row:
            price = dict(id=row["panel_id"], name=selected_module.reference_model,
                         unit_price=float(row["price_pkr_per_panel"]) if has_current_panel_price(row) else None, price_date=row["price_date"],
                         evidence=row["evidence_status"])

    return SolarResult(
        reference_panel_price=price,
        panel_size_choices=choices,
        daily_kwh=round(daily_kwh, 2),
        monthly_kwh=monthly_kwh,
        annual_load_kwh=annual_load_kwh,
        load_source=load_source,
        is_demo_fallback=is_demo_fallback,
        city=profile.city,
        psh=round(profile.poa_optimal_annual, 2),
        psh_source=profile.retrieval_status,
        irradiance_meta=irradiance_meta,
        performance_ratio=pr,
        pr_justification=pr_justification,
        efficiency=pr,
        safety_margin=safety_margin,
        panel_watt=panel_watt,
        required_dc_kwp=required_dc_kwp,
        installed_dc_kwp=installed_dc_kwp,
        nominal_inverter_ac_kw=nominal_inverter_ac_kw,
        dc_ac_ratio=dc_ac_ratio,
        inverter_pairing_note=inverter_pairing_note,
        required_kw=required_kw,
        system_kw=system_kw,
        recommended_tier_kw=recommended_tier_kw,
        available_tiers_kw=list(AVAILABLE_SYSTEM_TIERS_KW),
        meets_required_capacity=meets_required_capacity,
        shortfall_kw=shortfall_kw,
        panel_count=panel_count,
        panel_array_kw=installed_dc_kwp,
        feasible_inverter_ac_kw=(
            _select_nominal_inverter_ac_kw(roof_feasibility.feasible_dc_kwp)[0]
            if roof_feasibility and roof_feasibility.feasible_panels else None
        ),
        recommended_inverter_kw=nominal_inverter_ac_kw,
        roof_sqft=roof_sqft,
        annual_yield_kwh=annual_yield_kwh,
        annual_coverage_pct=annual_coverage_pct,
        lowest_month_name=lowest_pt.month,
        lowest_month_yield_kwh=lowest_pt.yield_kwh,
        lowest_month_load_kwh=lowest_pt.load_kwh,
        lowest_month_shortfall_kwh=lowest_pt.shortfall_kwh,
        shortfall_months_count=shortfall_months,
        total_monthly_shortfall_kwh=total_shortfall,
        monthly_breakdown=monthly_breakdown,
        panel_options=panel_options,
        system_cost=system_cost,
        monthly_saving=monthly_saving,
        annual_saving=annual_saving,
        payback_years=payback_years,
        roi_10yr=round(annual_saving * 10.0, 2),
        roi_25yr=round(annual_saving * 25.0, 2),
        daily_generation=round(daily_gen, 2),
        coverage_pct=coverage_pct,
        monthly_bill_before=bill_before.total_bill,
        monthly_bill_after=bill_after.total_bill,
        bill_reduction_pct=bill_reduction_pct,
        tier_options=tier_options,
        sizing_assumptions=sizing_assumptions,
        sizing_target=norm_target,
        bill_history_summary=bill_history_summary,
        roof_feasibility=roof_feasibility,
        co2_impact=co2_impact,
    )
