# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — SOLAR SYSTEM CALCULATOR (Step 3)
#
# Sizing formula:
#   required_kw = (daily_load × safety_margin) / (PSH × efficiency)
#
# Generation:
#   daily_gen    = system_kw × PSH × efficiency
#   monthly_gen  = daily_gen × 30
#
# Savings:
#   monthly_saving = min(daily_gen, daily_load) × 30 × effective_rate
#
# Payback:
#   payback_years = system_cost / (monthly_saving × 12)
# ═══════════════════════════════════════════════════════════
from __future__ import annotations
import json, math
from pathlib import Path
from app.schemas.calculator import ApplianceItem, SolarResult
from app.services.bill_calculator import calculate_bill

# Load city PSH data once at import time
_CITIES_PATH = Path(__file__).parent.parent / "data" / "cities.json"
_CITIES: dict[str, dict] = {
    c["name"]: c for c in json.loads(_CITIES_PATH.read_text())
}

# Seasonal load multipliers — Jan to Dec
# Reflects higher summer AC load and lower winter consumption in Pakistan
SEASONAL = [0.75, 0.78, 0.88, 0.95, 1.15, 1.25, 1.30, 1.20, 1.05, 0.90, 0.72, 0.68]

# Solar generation seasonal profile (irradiance varies across the year)
# Peaks May-Jun, lowest Dec-Jan
SOLAR_PROFILE = [0.80, 0.87, 0.96, 1.04, 1.14, 1.18, 1.12, 1.06, 0.99, 0.90, 0.80, 0.74]

# Square footage needed per panel watt (for roof feasibility)
SQFT_PER_PANEL = {500: 21, 400: 18, 550: 23}

COST_PER_KW = 185_000.0  # Rs per installed kW (Pakistani market 2024-25)


def get_city_psh(city: str) -> float:
    """Return Peak Sun Hours for the given city. Default 5.0 if unknown."""
    return _CITIES.get(city, {}).get("psh", 5.0)


def appliances_to_kwh(appliances: list[ApplianceItem]) -> tuple[float, float]:
    """
    Convert appliance list to daily and monthly kWh consumption.

    Returns:
        (daily_kwh, monthly_kwh)
    """
    daily = sum(
        (a.qty * a.watt * a.hours_day) / 1000
        for a in appliances
    )
    monthly = sum(
        (a.qty * a.watt * a.hours_day / 1000) * (a.days_week / 7) * 30
        for a in appliances
    )
    return round(daily, 3), round(monthly, 2)


def calculate_solar(
    city:             str,
    appliances:       list[ApplianceItem],
    manual_monthly_kwh: float | None = None,
    efficiency:       float = 0.85,
    safety_margin:    float = 1.25,
    panel_watt:       int   = 500,
    cost_per_kw:      float = COST_PER_KW,
    fca_per_unit:     float = 3.23,
) -> SolarResult:
    """
    Full solar system sizing and financial analysis.

    Args:
        city:               City name (matched against cities.json).
        appliances:         User's appliance list.
        manual_monthly_kwh: Override if provided; ignores appliances.
        efficiency:         System efficiency (0.80–0.90 typical).
        safety_margin:      Oversize factor (1.25 = 25% buffer).
        panel_watt:         Individual panel rated watts.
        cost_per_kw:        Installation cost per kW (Rs).
        fca_per_unit:       Fuel Cost Adjustment for bill comparison.

    Returns:
        SolarResult with all sizing and financial metrics.
    """
    psh = get_city_psh(city)

    # ── Load ────────────────────────────────────────────────────
    if manual_monthly_kwh:
        monthly_kwh = round(manual_monthly_kwh, 2)
        daily_kwh   = round(monthly_kwh / 30, 3)
    elif appliances:
        daily_kwh, monthly_kwh = appliances_to_kwh(appliances)
    else:
        # Demo fallback for a typical Pakistani 3-bedroom home
        daily_kwh   = 22.0
        monthly_kwh = 660.0

    # ── System sizing ────────────────────────────────────────────
    # Required kW = (daily load × margin) / (PSH × efficiency)
    required_kw  = (daily_kwh * safety_margin) / (psh * efficiency)
    # Round UP to nearest 0.5 kW (standard package sizes)
    system_kw    = math.ceil(required_kw * 2) / 2

    panel_count  = math.ceil((system_kw * 1000) / panel_watt)
    sqft_per     = SQFT_PER_PANEL.get(panel_watt, 20)
    roof_sqft    = panel_count * sqft_per

    # ── Generation ───────────────────────────────────────────────
    daily_gen    = system_kw * psh * efficiency          # kWh/day
    monthly_gen  = daily_gen * 30                         # kWh/month

    # ── Financial: bill before vs after solar ───────────────────
    bill_before  = calculate_bill(monthly_kwh,                    fca_per_unit)
    effective_rate = bill_before.effective_rate                   # Rs/kWh all-in

    # After solar: remaining grid draw = max(0, monthly_kwh - monthly_gen)
    grid_draw_after = max(0.0, monthly_kwh - monthly_gen)
    bill_after      = calculate_bill(max(grid_draw_after, 1.0),  fca_per_unit)

    # Monthly saving = what you used to pay minus what you pay now
    monthly_saving = round(bill_before.total_bill - bill_after.total_bill, 2)
    # Also add direct offset saving (solar covers your consumption)
    solar_offset   = min(daily_gen, daily_kwh) * 30 * effective_rate
    # Use the larger of the two (realistic estimate)
    monthly_saving = round(max(monthly_saving, solar_offset * 0.95), 2)

    annual_saving  = round(monthly_saving * 12, 2)

    # ── System cost ──────────────────────────────────────────────
    system_cost   = round(system_kw * cost_per_kw, 2)
    payback_years = round(system_cost / annual_saving, 2) if annual_saving > 0 else 0.0

    # Coverage
    coverage_pct  = min(round((daily_gen / daily_kwh) * 100, 1), 100.0) if daily_kwh else 0.0

    # Bill reduction
    bill_reduction_pct = round(
        ((bill_before.total_bill - bill_after.total_bill) / bill_before.total_bill) * 100, 1
    ) if bill_before.total_bill else 0.0

    return SolarResult(
        daily_kwh           = round(daily_kwh, 2),
        monthly_kwh         = monthly_kwh,
        city                = city,
        psh                 = psh,
        system_kw           = system_kw,
        panel_count         = panel_count,
        roof_sqft           = roof_sqft,
        system_cost         = system_cost,
        monthly_saving      = monthly_saving,
        annual_saving       = annual_saving,
        payback_years       = payback_years,
        roi_10yr            = round(annual_saving * 10, 2),
        roi_25yr            = round(annual_saving * 25, 2),
        daily_generation    = round(daily_gen, 2),
        coverage_pct        = coverage_pct,
        monthly_bill_before = bill_before.total_bill,
        monthly_bill_after  = bill_after.total_bill,
        bill_reduction_pct  = bill_reduction_pct,
    )
