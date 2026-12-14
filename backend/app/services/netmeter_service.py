# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — NET METERING SERVICE (Step 5)
#
# NEPRA Net Metering Regulations 2015 (amended 2022)
# Buy-back rate: Rs 19.32/kWh (all DISCOs, FY 2024-25)
#
# How it works:
#   For each month:
#     generated  = system_kw × PSH × efficiency × days × solar_profile[m]
#     consumed   = monthly_kwh × seasonal_load[m]
#     surplus    = max(0, generated - consumed)  → exported to grid
#     deficit    = max(0, consumed - generated)  → drawn from grid
#     income     = surplus × buyback_rate
#     self_saving= min(generated, consumed) × grid_rate (avoided WAPDA bill)
#
#   total_annual_benefit = annual_income + annual_saving
#   payback = system_cost / total_annual_benefit
# ═══════════════════════════════════════════════════════════
from __future__ import annotations
import json
from pathlib import Path
from app.schemas.calculator import NetMeterInput, NetMeterResult, MonthlyNetMeter
from app.services.bill_calculator import calculate_bill, SLABS

# Pakistan month names
MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"]

# Days per month (non-leap year)
DAYS_PER_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

# Seasonal load multipliers — AC peaks in Jun-Aug, drops Dec-Jan
SEASONAL_LOAD = [0.75, 0.78, 0.88, 0.95, 1.15, 1.25, 1.30, 1.20, 1.05, 0.90, 0.72, 0.68]

# Solar irradiance seasonal profile for Pakistan (Jan-Dec)
SOLAR_PROFILE = [0.80, 0.87, 0.96, 1.04, 1.14, 1.18, 1.12, 1.06, 0.99, 0.90, 0.80, 0.74]

_CITIES_PATH = Path(__file__).parent.parent / "data" / "cities.json"
_CITIES: dict[str, dict] = {
    c["name"]: c for c in json.loads(_CITIES_PATH.read_text())
}

COST_PER_KW = 185_000.0


def _get_psh(city: str) -> float:
    return _CITIES.get(city, {}).get("psh", 5.0)


def _get_effective_rate(monthly_kwh: float, fca: float | None = None) -> float:
    """Effective all-in Rs/kWh including taxes (used for self-saving calculation)."""
    bill = calculate_bill(monthly_kwh, fca_per_unit=fca)
    return bill.effective_rate


def calculate_netmeter(inp: NetMeterInput) -> NetMeterResult:
    """
    12-month net metering cash-flow analysis for a given solar system.

    For each month the function:
      1. Estimates solar generation using city PSH + seasonal irradiance profile.
      2. Estimates household consumption using seasonal load multipliers.
      3. Calculates surplus (exported) and deficit (grid draw).
      4. Prices the surplus at the NEPRA buy-back rate.
      5. Prices the self-consumed solar at the avoided grid rate.

    Args:
        inp: NetMeterInput with system_kw, city, monthly_kwh, buyback_rate.

    Returns:
        NetMeterResult with 12 monthly rows + annual totals + payback.
    """
    psh          = _get_psh(inp.city)
    eff          = inp.efficiency
    base_gen_day = inp.system_kw * psh * eff          # kWh/day at avg irradiance
    base_gen_mon = base_gen_day * 30                   # kWh/month at avg irradiance

    # Effective grid rate for self-saving valuation
    grid_rate = _get_effective_rate(inp.monthly_kwh)

    monthly_rows: list[MonthlyNetMeter] = []
    annual_export   = 0.0
    annual_income   = 0.0
    annual_self_kwh = 0.0   # solar kWh consumed on-site (saves grid bill)

    for i, month in enumerate(MONTHS):
        days = DAYS_PER_MONTH[i]

        # Monthly generation: base × solar irradiance factor × actual days
        generated = round(base_gen_mon * SOLAR_PROFILE[i] * (days / 30), 2)

        # Monthly consumption: average × seasonal load factor
        consumed  = round(inp.monthly_kwh * SEASONAL_LOAD[i], 2)

        # Net energy flows
        surplus = round(max(0.0, generated - consumed), 2)
        deficit = round(max(0.0, consumed - generated), 2)
        self_consumed = round(min(generated, consumed), 2)

        # Income from grid export
        income  = round(surplus * inp.buyback_rate, 2)

        annual_export   += surplus
        annual_income   += income
        annual_self_kwh += self_consumed

        monthly_rows.append(MonthlyNetMeter(
            month      = month,
            generated  = generated,
            consumed   = consumed,
            exported   = surplus,
            deficit    = deficit,
            income_rs  = income,
            is_surplus = surplus > 0,
        ))

    # Annual totals
    annual_export   = round(annual_export,   2)
    annual_income   = round(annual_income,   2)
    annual_self_kwh = round(annual_self_kwh, 2)

    # Saving from avoided grid bill (self-consumed solar)
    annual_saving_rs = round(annual_self_kwh * grid_rate, 2)

    # Total benefit: income from export + savings from self-consumption
    total_annual_benefit = round(annual_income + annual_saving_rs, 2)

    # System cost + payback
    system_cost = round(inp.system_kw * COST_PER_KW, 2)
    payback = round(system_cost / total_annual_benefit, 2) if total_annual_benefit > 0 else 0.0

    return NetMeterResult(
        monthly              = monthly_rows,
        annual_export_kwh    = annual_export,
        annual_income_rs     = annual_income,
        annual_saving_rs     = annual_saving_rs,
        total_annual_benefit = total_annual_benefit,
        system_cost          = system_cost,
        simple_payback_years = payback,
        buyback_rate         = inp.buyback_rate,
    )
