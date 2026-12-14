# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — BATTERY BACKUP PLANNER SERVICE (FR_06)
#
# Authoritative backend battery backup sizing engine that:
#   1. Sizes required AC backup energy strictly from selected
#      critical appliances' active running power (W), explicit
#      duty/diversity factor, and requested backup duration (h):
#        P_cont_W = sum(qty * watt * duty_factor)
#        E_AC_req = (P_cont_W / 1000) * backup_hours
#      (Fixes the Phase-1 bug where nightHours was ignored.)
#   2. Evaluates sourced, dated representative battery
#      configurations for Pakistan (LFP 51.2V/100Ah, 48V Tall
#      Tubular 12V/200Ah, 24V Tall Tubular 12V/200Ah, 48V
#      AGM/Gel 12V/200Ah), enforcing valid series-string unit
#      multiples (4 units/string for 12V on 48V bus; 2 units
#      per string on 24V bus; 1 pack/string for 51.2V LFP).
#   3. Separates nameplate DC kWh vs usable AC kWh (after DoD
#      and discharge-path efficiency), whole-bank unit count,
#      and modeled runtime hours.
#   4. Keeps continuous active power (W/kW), startup surge
#      (W vs VA — never conflated), and energy (kWh) strictly
#      separate; only evaluates modeled adequacy when matching
#      inputs are provided; never claims verified equipment or
#      BMS compatibility.
#   5. Prices banks via dated Q4 2026 indicative market ranges
#      or an explicit user-supplied quote; eliminates fabricated
#      flat-tariff Rs. 50/kWh savings and payback figures.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import math
from app.services.market_catalogue import battery_comparison, battery_starting_options
from typing import Optional

from app.schemas.calculator import (
    BatteryBackupInput,
    BatteryBackupResult,
    BatteryBankOption,
    BatteryCostBreakdown,
    CriticalApplianceBreakdown,
    CriticalApplianceInput,
    PowerAndSurgeAssessment,
)

# ── Dated Market & Technical Benchmark Metadata ──────────────
PRICE_BENCHMARK_DATE = "2026-11"
PRICE_BENCHMARK_SOURCES = [
    "Pakistan residential solar market listings (Nov 2026) for 51.2V 100Ah (5.12 kWh) LiFePO4 wall/rack packs "
    "(Fronus / Narada NESR100P / Knox / Pylontech US5000 / Inverex Powerwall class): PKR 190,000–285,000/pack "
    "mid-market band (Tier-1 IP65 units can exceed PKR 330,000+).",
    "Pakistan tall tubular 12V 185–200Ah deep-cycle lead-acid market listings (Nov 2026; Phoenix TX-1800 / "
    "Osaka TA-1800 / Exide TR-1800 & 200Ah tubular class, excluding scrap-battery trade-in): PKR 45,000–62,000/unit.",
    "Pakistan sealed AGM/Gel 12V 200Ah deep-cycle market listings (Nov 2026): PKR 58,000–78,000/unit.",
]

EQUIPMENT_COMPATIBILITY_DISCLAIMER = (
    "Modeled planning estimate only — does NOT verify physical inverter/battery compatibility, "
    "BMS communication protocol (CAN/RS485), maximum continuous/peak DC discharge C-rate, "
    "DC breaker/cable ampacity, or motor locked-rotor inrush waveforms. Confirm final bank "
    "configuration with a qualified solar/electrical installer and equipment datasheets."
)

NO_FABRICATED_SAVINGS_NOTE = (
    "Outage backup batteries provide power resilience during load-shedding rather than guaranteed "
    "grid-tariff arbitrage. Flat-tariff Rs. 50/kWh 'electricity savings' and payback claims are "
    "intentionally omitted because real savings depend on outage frequency, charge/discharge losses, "
    "battery degradation, and your actual DISCO tariff slab."
)

# ── Representative Essential Demo Load (410 W continuous) ────
# Used ONLY when use_demo_fallback=True and no appliances are provided.
# Matches Track 1 Sub-Scenario A (essential backup without AC).
DEMO_CRITICAL_APPLIANCES: list[dict] = [
    {
        "name": "Ceiling Fans",
        "category": "cooling",
        "qty": 2,
        "watt": 75.0,
        "duty_factor": 1.0,
        "surge_w": 100.0,
        "surge_va": None,
        "surge_source": "indicative_preset",
    },
    {
        "name": "LED Lights",
        "category": "lighting",
        "qty": 6,
        "watt": 10.0,
        "duty_factor": 1.0,
        "surge_w": 10.0,
        "surge_va": None,
        "surge_source": "indicative_preset",
    },
    {
        "name": "Refrigerator",
        "category": "kitchen",
        "qty": 1,
        "watt": 150.0,
        "duty_factor": 1.0,
        "surge_w": 600.0,
        "surge_va": None,
        "surge_source": "indicative_preset",
    },
    {
        "name": "Wi-Fi Router & Laptop",
        "category": "other",
        "qty": 1,
        "watt": 50.0,
        "duty_factor": 1.0,
        "surge_w": 50.0,
        "surge_va": None,
        "surge_source": "indicative_preset",
    },
]

# ── Sourced Representative Battery Configurations ────────────
# Each entry specifies nominal cell/pack voltage, capacity (Ah),
# required series units per string for its DC bus voltage,
# conservative planning DoD, combined discharge-path efficiency
# (battery internal discharge x inverter DC->AC conversion),
# and dated Nov 2026 indicative PKR unit price bands.
BATTERY_CATALOG: list[dict] = [
    {
        "id": "lfp_48v",
        "name": "Lithium Iron Phosphate (LiFePO4)",
        "short_name": "Lithium LFP (48V)",
        "chemistry": "lfp",
        "model_label": "51.2V / 100Ah (16S Wall/Rack Pack)",
        "reference_class": "Representative 16S 5.12 kWh LFP class (e.g., Narada NESR100P / Pylontech US5000 / Inverex 51.2V)",
        "bus_voltage_v": 48,
        "unit_voltage_v": 51.2,
        "unit_ah": 100.0,
        "series_units_per_string": 1,
        "dod": 0.80,
        "dod_note": "80% conservative planning DoD (datasheets often allow 80–90% DoD)",
        "discharge_efficiency": 0.92,
        "efficiency_note": "92% combined discharge path (~97% LFP DC discharge x ~95% hybrid inverter DC-to-AC)",
        "price_low_pkr": 190_000.0,
        "price_mid_pkr": 235_000.0,
        "price_high_pkr": 285_000.0,
        "install_low_per_string_pkr": 12_000.0,
        "install_mid_per_string_pkr": 18_000.0,
        "install_high_per_string_pkr": 25_000.0,
        "cycle_life_range": "3,000–6,000 cycles (@ 80% DoD)",
        "indicative_lifespan": "8–12 yrs (operating-temp dependent)",
        "weight_per_unit_kg": 46.0,
        "bms_included": True,
        "description": (
            "Standard 16S 51.2V 100Ah (5.12 kWh) LiFePO4 pack for 48V hybrid inverters. "
            "Scales in 1-pack parallel increments with high usable depth of discharge and integrated BMS."
        ),
        "tags": ["48V Bus", "1-Pack Steps", "80% DoD", "Built-in BMS"],
        "color": "#f59e0b",
    },
    {
        "id": "tubular_48v",
        "name": "Tall Tubular Lead-Acid (48V Bank)",
        "short_name": "Tubular Lead-Acid (48V)",
        "chemistry": "lead_acid_tubular",
        "model_label": "12V / 200Ah (4-in-Series String)",
        "reference_class": "Representative 12V 185–200Ah tall tubular class (e.g., Phoenix TX-1800 / Osaka TA-1800 / Exide 200Ah)",
        "bus_voltage_v": 48,
        "unit_voltage_v": 12.0,
        "unit_ah": 200.0,
        "series_units_per_string": 4,
        "dod": 0.50,
        "dod_note": "50% max planning DoD to limit sulfation and preserve tubular cycle life",
        "discharge_efficiency": 0.85,
        "efficiency_note": "85% combined discharge path (lead-acid Peukert/internal loss x inverter DC-to-AC)",
        "price_low_pkr": 45_000.0,
        "price_mid_pkr": 53_000.0,
        "price_high_pkr": 62_000.0,
        "install_low_per_string_pkr": 10_000.0,
        "install_mid_per_string_pkr": 15_000.0,
        "install_high_per_string_pkr": 22_000.0,
        "cycle_life_range": "500–900 cycles (@ 50% DoD)",
        "indicative_lifespan": "2.5–4.5 yrs (requires distilled-water maintenance)",
        "weight_per_unit_kg": 56.0,
        "bms_included": False,
        "description": (
            "Flooded deep-cycle tall tubular lead-acid bank for 48V hybrid inverters. "
            "Requires strict 4-battery series strings (4, 8, 12 units) and periodic distilled water top-ups."
        ),
        "tags": ["48V Bus", "Multiples of 4", "50% DoD", "Ventilated Space"],
        "color": "#22c55e",
    },
    {
        "id": "tubular_24v",
        "name": "Tall Tubular Lead-Acid (24V Bank)",
        "short_name": "Tubular Lead-Acid (24V)",
        "chemistry": "lead_acid_tubular",
        "model_label": "12V / 200Ah (2-in-Series String)",
        "reference_class": "Representative 12V 185–200Ah tall tubular pair for 24V UPS / 2.5–3 kW hybrid inverters",
        "bus_voltage_v": 24,
        "unit_voltage_v": 12.0,
        "unit_ah": 200.0,
        "series_units_per_string": 2,
        "dod": 0.50,
        "dod_note": "50% max planning DoD to limit sulfation and preserve tubular cycle life",
        "discharge_efficiency": 0.85,
        "efficiency_note": "85% combined discharge path (lead-acid Peukert/internal loss x inverter DC-to-AC)",
        "price_low_pkr": 45_000.0,
        "price_mid_pkr": 53_000.0,
        "price_high_pkr": 62_000.0,
        "install_low_per_string_pkr": 7_000.0,
        "install_mid_per_string_pkr": 11_000.0,
        "install_high_per_string_pkr": 16_000.0,
        "cycle_life_range": "500–900 cycles (@ 50% DoD)",
        "indicative_lifespan": "2.5–4.5 yrs (requires distilled-water maintenance)",
        "weight_per_unit_kg": 56.0,
        "bms_included": False,
        "description": (
            "Entry-level 24V tubular lead-acid bank for smaller 24V UPS or 2.5–3 kW hybrid inverters. "
            "Scales in strict 2-battery series multiples (2, 4, 6 units); best suited to essential non-AC loads."
        ),
        "tags": ["24V Bus", "Multiples of 2", "50% DoD", "Essential Load"],
        "color": "#3b82f6",
    },
    {
        "id": "agm_gel_48v",
        "name": "Sealed AGM / Gel Deep-Cycle (48V Bank)",
        "short_name": "AGM / Gel (48V)",
        "chemistry": "lead_acid_agm_gel",
        "model_label": "12V / 200Ah (4-in-Series String)",
        "reference_class": "Representative sealed VRLA AGM/Gel 12V 200Ah deep-cycle class (48V bus)",
        "bus_voltage_v": 48,
        "unit_voltage_v": 12.0,
        "unit_ah": 200.0,
        "series_units_per_string": 4,
        "dod": 0.50,
        "dod_note": "50% conservative planning DoD (sealed VRLA degrades rapidly under deep hot-weather cycling)",
        "discharge_efficiency": 0.86,
        "efficiency_note": "86% combined discharge path (VRLA internal efficiency x inverter DC-to-AC)",
        "price_low_pkr": 58_000.0,
        "price_mid_pkr": 68_000.0,
        "price_high_pkr": 78_000.0,
        "install_low_per_string_pkr": 10_000.0,
        "install_mid_per_string_pkr": 15_000.0,
        "install_high_per_string_pkr": 22_000.0,
        "cycle_life_range": "600–1,000 cycles (@ 50% DoD)",
        "indicative_lifespan": "3–5 yrs (heat-sensitive in >35°C rooms)",
        "weight_per_unit_kg": 59.0,
        "bms_included": False,
        "description": (
            "Sealed valve-regulated AGM/Gel bank on a 48V bus requiring 4-battery series multiples. "
            "Eliminates distilled-water topping but costs more per usable kWh than tubular and has shorter cycle life than LFP."
        ),
        "tags": ["48V Bus", "Multiples of 4", "Sealed VRLA", "50% DoD"],
        "color": "#8b5cf6",
    },
]

VALID_SCENARIO_IDS = {b["id"] for b in BATTERY_CATALOG}
VALID_BUS_VOLTAGES = {12, 24, 48}
VALID_PRICING_MODES = {"indicative_range", "user_quote"}


def _evaluate_power_and_surge(
    selected_items: list[CriticalApplianceBreakdown],
    continuous_load_w: float,
    rated_connected_w: float,
    explicit_peak_surge_w: Optional[float],
    explicit_peak_surge_va: Optional[float],
    inverter_continuous_kw: Optional[float],
    inverter_surge_w: Optional[float],
    inverter_surge_va: Optional[float],
) -> PowerAndSurgeAssessment:
    """
    Evaluate continuous active power (W/kW) and startup surge (W and VA separately).
    Never conflates W with VA, and never reports adequacy when required inputs are missing.
    """
    continuous_load_kw = round(continuous_load_w / 1000.0, 4)

    # ── 1. Peak simultaneous surge W (active) ────────────────
    # Formula when per-appliance surge_w is provided:
    #   continuous_load_w + sum(max(0, qty * surge_w - item_continuous_w))
    # This models all surge-bearing appliances starting simultaneously on top of
    # the remaining running continuous loads (conservative upper planning bound).
    items_with_surge_w = [i for i in selected_items if i.surge_w_per_unit is not None]
    items_with_surge_va = [i for i in selected_items if i.surge_va_per_unit is not None]
    items_missing_any_surge = [
        i.name for i in selected_items
        if i.surge_w_per_unit is None and i.surge_va_per_unit is None
    ]

    peak_surge_w: Optional[float] = None
    peak_surge_va: Optional[float] = None

    if explicit_peak_surge_w is not None:
        peak_surge_w = round(explicit_peak_surge_w, 1)
    elif items_with_surge_w:
        extra_w = sum(
            max(0.0, (i.qty * i.surge_w_per_unit) - i.continuous_w)
            for i in items_with_surge_w
            if i.surge_w_per_unit is not None
        )
        peak_surge_w = round(continuous_load_w + extra_w, 1)

    if explicit_peak_surge_va is not None:
        peak_surge_va = round(explicit_peak_surge_va, 1)
    elif items_with_surge_va:
        # Only sum VA from explicit VA entries; never add W into VA.
        peak_surge_va = round(
            sum(i.qty * i.surge_va_per_unit for i in items_with_surge_va if i.surge_va_per_unit is not None),
            1,
        )

    if explicit_peak_surge_w is not None or explicit_peak_surge_va is not None:
        surge_data_coverage = "explicit_override"
    elif not items_missing_any_surge:
        surge_data_coverage = "complete"
    elif items_with_surge_w or items_with_surge_va:
        surge_data_coverage = "partial"
    else:
        surge_data_coverage = "unknown"

    # ── 2. Continuous active power adequacy (kW vs kW) ───────
    continuous_utilization_pct: Optional[float] = None
    if inverter_continuous_kw is None:
        continuous_adequacy_status = "not_evaluated_missing_inverter_rating"
        continuous_adequacy_note = (
            "Inverter continuous kW rating was not provided; continuous load adequacy is not evaluated."
        )
    else:
        inv_cont_w = inverter_continuous_kw * 1000.0
        continuous_utilization_pct = round((continuous_load_w / inv_cont_w) * 100.0, 1)
        if continuous_load_w <= inv_cont_w:
            headroom_kw = round(inverter_continuous_kw - continuous_load_kw, 2)
            continuous_adequacy_status = "modeled_adequate"
            continuous_adequacy_note = (
                f"Modeled continuous active load ({continuous_load_kw:.2f} kW) is within the provided "
                f"{inverter_continuous_kw:.2f} kW inverter rating ({continuous_utilization_pct:.1f}% utilization, "
                f"{headroom_kw:.2f} kW headroom). Does not verify inverter derating at high ambient temperatures."
            )
        else:
            deficit_kw = round(continuous_load_kw - inverter_continuous_kw, 2)
            continuous_adequacy_status = "modeled_insufficient"
            continuous_adequacy_note = (
                f"Modeled continuous active load ({continuous_load_kw:.2f} kW) EXCEEDS the provided "
                f"{inverter_continuous_kw:.2f} kW inverter continuous rating by {deficit_kw:.2f} kW."
            )

    # ── 3. Startup surge adequacy (W vs W, VA vs VA — never mixed) ──
    w_checked = peak_surge_w is not None and inverter_surge_w is not None
    va_checked = peak_surge_va is not None and inverter_surge_va is not None

    surge_notes: list[str] = []
    surge_failed = False

    if w_checked:
        assert peak_surge_w is not None and inverter_surge_w is not None
        if peak_surge_w > inverter_surge_w:
            surge_failed = True
            surge_notes.append(
                f"Modeled active surge ({peak_surge_w:.0f} W) EXCEEDS inverter active surge rating "
                f"({inverter_surge_w:.0f} W) by {peak_surge_w - inverter_surge_w:.0f} W."
            )
        else:
            surge_notes.append(
                f"Modeled active surge ({peak_surge_w:.0f} W) is within inverter active surge rating ({inverter_surge_w:.0f} W)."
            )

    if va_checked:
        assert peak_surge_va is not None and inverter_surge_va is not None
        if peak_surge_va > inverter_surge_va:
            surge_failed = True
            surge_notes.append(
                f"Modeled apparent surge ({peak_surge_va:.0f} VA) EXCEEDS inverter apparent surge rating "
                f"({inverter_surge_va:.0f} VA) by {peak_surge_va - inverter_surge_va:.0f} VA."
            )
        else:
            surge_notes.append(
                f"Modeled apparent surge ({peak_surge_va:.0f} VA) is within inverter apparent surge rating ({inverter_surge_va:.0f} VA)."
            )

    if not w_checked and not va_checked:
        # Distinguish unit mismatch (e.g. W load vs VA inverter) from missing data
        has_load_surge = peak_surge_w is not None or peak_surge_va is not None
        has_inv_surge = inverter_surge_w is not None or inverter_surge_va is not None
        if has_load_surge and has_inv_surge:
            surge_adequacy_status = "not_evaluated_unit_mismatch"
            surge_adequacy_note = (
                "Surge adequacy NOT evaluated: load surge and inverter surge ratings were provided in different "
                "units (active W vs apparent VA). Active W and apparent VA are never conflated without a "
                "verified motor starting power factor."
            )
        else:
            surge_adequacy_status = "not_evaluated_unknown_data"
            reasons = []
            if not has_load_surge:
                reasons.append("no appliance startup surge (W or VA) data was supplied")
            if not has_inv_surge:
                reasons.append("no inverter surge rating (W or VA) was supplied")
            surge_adequacy_note = (
                f"Surge adequacy NOT evaluated because {' and '.join(reasons)}. "
                "Inductive motor loads (refrigerators, ACs, water pumps) can draw 2x–5x startup surge; "
                "enter surge ratings to evaluate."
            )
    elif surge_failed:
        surge_adequacy_status = "modeled_insufficient"
        surge_adequacy_note = " ".join(surge_notes)
    elif surge_data_coverage == "partial":
        surge_adequacy_status = "modeled_adequate_partial_data"
        surge_adequacy_note = (
            " ".join(surge_notes)
            + f" Warning: surge specs were omitted for {', '.join(items_missing_any_surge)}, "
            "so true simultaneous inrush may be higher."
        )
    else:
        surge_adequacy_status = "modeled_adequate"
        surge_adequacy_note = " ".join(surge_notes)

    return PowerAndSurgeAssessment(
        rated_connected_w=round(rated_connected_w, 1),
        continuous_load_w=round(continuous_load_w, 1),
        continuous_load_kw=continuous_load_kw,
        peak_surge_w=peak_surge_w,
        peak_surge_va=peak_surge_va,
        surge_data_coverage=surge_data_coverage,
        appliances_missing_surge=items_missing_any_surge,
        inverter_continuous_kw=inverter_continuous_kw,
        inverter_surge_w=inverter_surge_w,
        inverter_surge_va=inverter_surge_va,
        continuous_utilization_pct=continuous_utilization_pct,
        continuous_adequacy_status=continuous_adequacy_status,
        continuous_adequacy_note=continuous_adequacy_note,
        surge_adequacy_status=surge_adequacy_status,
        surge_adequacy_note=surge_adequacy_note,
        unit_separation_note=(
            "Continuous active power (W / kW), startup surge (active W vs apparent VA), and backup energy "
            "(kWh) are tracked separately. Active power (W) is never equated to apparent power (VA)."
        ),
    )


def _size_battery_option(
    spec: dict,
    required_ac_energy_kwh: float,
    continuous_load_kw: float,
    backup_hours: float,
    pricing_mode: str,
    user_unit_price_pkr: Optional[float],
    user_install_cost_pkr: float,
    user_quote_note: Optional[str],
    system_bus_voltage_v: Optional[int],
) -> BatteryBankOption:
    """Size one representative battery configuration using valid series-string multiples."""
    unit_np_kwh = (spec["unit_voltage_v"] * spec["unit_ah"]) / 1000.0
    dod = spec["dod"]
    eff = spec["discharge_efficiency"]
    unit_usable_ac_kwh = unit_np_kwh * dod * eff

    series_per_string = spec["series_units_per_string"]
    string_usable_ac_kwh = series_per_string * unit_usable_ac_kwh

    # Required DC nameplate energy before whole-string quantization
    required_dc_nameplate_kwh = required_ac_energy_kwh / (dod * eff)

    # Whole parallel strings needed -> guarantees valid bus-voltage unit multiples
    parallel_strings = max(1, math.ceil(required_ac_energy_kwh / string_usable_ac_kwh))
    total_units = parallel_strings * series_per_string

    total_nameplate_kwh = total_units * unit_np_kwh
    total_usable_ac_kwh = total_units * unit_usable_ac_kwh
    modeled_runtime_hours = total_usable_ac_kwh / continuous_load_kw if continuous_load_kw > 0 else 0.0
    meets_duration_target = modeled_runtime_hours + 1e-6 >= backup_hours
    total_weight_kg = total_units * spec["weight_per_unit_kg"]

    # ── Pricing (Dated indicative range OR explicit user quote) ──
    if pricing_mode == "user_quote":
        assert user_unit_price_pkr is not None
        bat_cost = round(total_units * user_unit_price_pkr, 2)
        inst_cost = round(user_install_cost_pkr, 2)
        total_cost = round(bat_cost + inst_cost, 2)
        cost_per_usable = round(total_cost / total_usable_ac_kwh, 0) if total_usable_ac_kwh > 0 else 0.0
        cost = BatteryCostBreakdown(
            pricing_mode="user_quote",
            benchmark_date=PRICE_BENCHMARK_DATE,
            unit_price_low_pkr=user_unit_price_pkr,
            unit_price_mid_pkr=user_unit_price_pkr,
            unit_price_high_pkr=user_unit_price_pkr,
            battery_cost_low_pkr=bat_cost,
            battery_cost_mid_pkr=bat_cost,
            battery_cost_high_pkr=bat_cost,
            install_allowance_low_pkr=inst_cost,
            install_allowance_mid_pkr=inst_cost,
            install_allowance_high_pkr=inst_cost,
            total_cost_low_pkr=total_cost,
            total_cost_mid_pkr=total_cost,
            total_cost_high_pkr=total_cost,
            cost_per_usable_kwh_mid_pkr=cost_per_usable,
            pricing_note=user_quote_note or "Evaluated from user-supplied unit and installation quote.",
        )
    else:
        bat_low = round(total_units * spec["price_low_pkr"], 2)
        bat_mid = round(total_units * spec["price_mid_pkr"], 2)
        bat_high = round(total_units * spec["price_high_pkr"], 2)
        inst_low = round(parallel_strings * spec["install_low_per_string_pkr"], 2)
        inst_mid = round(parallel_strings * spec["install_mid_per_string_pkr"], 2)
        inst_high = round(parallel_strings * spec["install_high_per_string_pkr"], 2)
        tot_low = round(bat_low + inst_low, 2)
        tot_mid = round(bat_mid + inst_mid, 2)
        tot_high = round(bat_high + inst_high, 2)
        cost_per_usable = round(tot_mid / total_usable_ac_kwh, 0) if total_usable_ac_kwh > 0 else 0.0
        cost = BatteryCostBreakdown(
            pricing_mode="indicative_range",
            benchmark_date=PRICE_BENCHMARK_DATE,
            unit_price_low_pkr=spec["price_low_pkr"],
            unit_price_mid_pkr=spec["price_mid_pkr"],
            unit_price_high_pkr=spec["price_high_pkr"],
            battery_cost_low_pkr=bat_low,
            battery_cost_mid_pkr=bat_mid,
            battery_cost_high_pkr=bat_high,
            install_allowance_low_pkr=inst_low,
            install_allowance_mid_pkr=inst_mid,
            install_allowance_high_pkr=inst_high,
            total_cost_low_pkr=tot_low,
            total_cost_mid_pkr=tot_mid,
            total_cost_high_pkr=tot_high,
            cost_per_usable_kwh_mid_pkr=cost_per_usable,
            pricing_note=(
                f"Indicative {PRICE_BENCHMARK_DATE} Pakistan market range (excluding old-battery scrap exchange; "
                "actual dealer quotes vary by brand, warranty, and PKR/USD rate). Switch to 'User Quote' for exact pricing."
            ),
        )

    # ── Practicality & Bus-Voltage Warnings ──────────────────
    warnings: list[str] = []
    if system_bus_voltage_v is not None and spec["bus_voltage_v"] != system_bus_voltage_v:
        warnings.append(
            f"Bus voltage mismatch: this configuration targets a {spec['bus_voltage_v']}V DC bus, "
            f"not your selected {system_bus_voltage_v}V inverter bus."
        )
    if spec["chemistry"].startswith("lead_acid") and parallel_strings >= 3:
        warnings.append(
            f"High lead-acid string count ({parallel_strings} parallel strings = {total_units} batteries, "
            f"~{total_weight_kg:.0f} kg): impractical footprint/weight and elevated parallel-string current "
            "imbalance risk. LiFePO4 is strongly preferred for heavy or long-duration backup."
        )
    if spec["bus_voltage_v"] == 24 and continuous_load_kw > 2.0:
        warnings.append(
            f"High DC current warning: {continuous_load_kw:.2f} kW continuous load on a 24V bus draws "
            f"~{(continuous_load_kw * 1000 / (24 * eff)):.0f} A DC; a 48V system is strongly preferred above 2 kW."
        )

    string_topology_label = (
        f"{parallel_strings} × 51.2V pack{'s' if parallel_strings != 1 else ''} in parallel"
        if series_per_string == 1
        else f"{parallel_strings} parallel string{'s' if parallel_strings != 1 else ''} × "
             f"{series_per_string} in series ({total_units} units total)"
    )

    return BatteryBankOption(
        id=spec["id"],
        name=spec["name"],
        short_name=spec["short_name"],
        chemistry=spec["chemistry"],
        model_label=spec["model_label"],
        reference_class=spec["reference_class"],
        description=spec["description"],
        color=spec["color"],
        tags=spec["tags"],
        bus_voltage_v=spec["bus_voltage_v"],
        unit_voltage_v=spec["unit_voltage_v"],
        unit_ah=spec["unit_ah"],
        series_units_per_string=series_per_string,
        parallel_strings=parallel_strings,
        total_units=total_units,
        string_topology_label=string_topology_label,
        dod=dod,
        dod_note=spec["dod_note"],
        discharge_efficiency=eff,
        efficiency_note=spec["efficiency_note"],
        unit_nameplate_kwh=round(unit_np_kwh, 3),
        unit_usable_ac_kwh=round(unit_usable_ac_kwh, 4),
        required_dc_nameplate_kwh=round(required_dc_nameplate_kwh, 3),
        total_nameplate_kwh=round(total_nameplate_kwh, 3),
        total_usable_ac_kwh=round(total_usable_ac_kwh, 3),
        modeled_runtime_hours=round(modeled_runtime_hours, 2),
        meets_duration_target=meets_duration_target,
        cycle_life_range=spec["cycle_life_range"],
        indicative_lifespan=spec["indicative_lifespan"],
        weight_per_unit_kg=spec["weight_per_unit_kg"],
        total_weight_kg=round(total_weight_kg, 1),
        bms_included=spec["bms_included"],
        cost=cost,
        warnings=warnings,
    )


def calculate_battery_backup(body: BatteryBackupInput) -> BatteryBackupResult:
    """
    Main FR_06 backend battery backup sizing service.
    Validates inputs strictly and returns a transparent, testable planning result.
    """
    # ── 1. Validate configuration & pricing inputs ───────────
    if body.pricing_mode not in VALID_PRICING_MODES:
        raise ValueError(
            f"Invalid pricing_mode '{body.pricing_mode}'. Supported: {sorted(VALID_PRICING_MODES)}."
        )
    if body.pricing_mode == "user_quote" and (body.user_unit_price_pkr is None or body.user_unit_price_pkr <= 0):
        raise ValueError("user_unit_price_pkr (> 0) is required when pricing_mode is 'user_quote'.")
    if body.system_bus_voltage_v is not None and body.system_bus_voltage_v not in VALID_BUS_VOLTAGES:
        raise ValueError(
            f"Unsupported system_bus_voltage_v '{body.system_bus_voltage_v}'. Supported: 12, 24, or 48 V."
        )
    if body.selected_scenario_id is not None and body.selected_scenario_id not in VALID_SCENARIO_IDS:
        raise ValueError(
            f"Unknown selected_scenario_id '{body.selected_scenario_id}'. "
            f"Supported: {sorted(VALID_SCENARIO_IDS)}."
        )

    # ── 2. Resolve selected critical appliances ──────────────
    raw_selected = [a for a in body.appliances if a.selected]
    is_demo_fallback = False
    load_source = "selected_appliances"

    if not raw_selected:
        if body.use_demo_fallback:
            raw_selected = [CriticalApplianceInput(**d) for d in DEMO_CRITICAL_APPLIANCES]
            is_demo_fallback = True
            load_source = "demo_essential_fallback"
        else:
            raise ValueError(
                "At least one critical appliance must be selected (or explicitly set use_demo_fallback=true)."
            )

    # ── 3. Compute per-appliance active power & AC energy ────
    appliance_rows: list[CriticalApplianceBreakdown] = []
    rated_connected_w = 0.0
    continuous_load_w = 0.0

    for item in raw_selected:
        if item.surge_w is not None and item.surge_w > 0 and item.surge_w < item.watt:
            raise ValueError(
                f"Appliance '{item.name}': surge_w ({item.surge_w} W) cannot be less than running watt ({item.watt} W)."
            )
        connected_w = item.qty * item.watt
        cont_w = connected_w * item.duty_factor
        energy_kwh = (cont_w / 1000.0) * body.backup_hours

        rated_connected_w += connected_w
        continuous_load_w += cont_w

        appliance_rows.append(
            CriticalApplianceBreakdown(
                name=item.name,
                category=item.category,
                qty=item.qty,
                watt=item.watt,
                duty_factor=item.duty_factor,
                rated_connected_w=round(connected_w, 1),
                continuous_w=round(cont_w, 1),
                energy_kwh=round(energy_kwh, 4),
                surge_w_per_unit=item.surge_w,
                surge_va_per_unit=item.surge_va,
                surge_source=item.surge_source or (
                    "user_entered" if (item.surge_w is not None or item.surge_va is not None) else "unknown"
                ),
            )
        )

    if continuous_load_w <= 0:
        raise ValueError("Total continuous critical load must be greater than 0 W.")

    continuous_load_kw = continuous_load_w / 1000.0
    required_ac_energy_kwh = continuous_load_kw * body.backup_hours

    # ── 4. Power & surge assessment (strict unit separation) ─
    power_assessment = _evaluate_power_and_surge(
        selected_items=appliance_rows,
        continuous_load_w=continuous_load_w,
        rated_connected_w=rated_connected_w,
        explicit_peak_surge_w=body.explicit_peak_surge_w,
        explicit_peak_surge_va=body.explicit_peak_surge_va,
        inverter_continuous_kw=body.inverter_continuous_kw,
        inverter_surge_w=body.inverter_surge_w,
        inverter_surge_va=body.inverter_surge_va,
    )

    # ── 5. Size all representative battery bank options ──────
    options: list[BatteryBankOption] = [
        _size_battery_option(
            spec=spec,
            required_ac_energy_kwh=required_ac_energy_kwh,
            continuous_load_kw=continuous_load_kw,
            backup_hours=body.backup_hours,
            pricing_mode=body.pricing_mode,
            user_unit_price_pkr=body.user_unit_price_pkr,
            user_install_cost_pkr=body.user_install_cost_pkr or 0.0,
            user_quote_note=body.user_quote_note,
            system_bus_voltage_v=body.system_bus_voltage_v,
        )
        for spec in BATTERY_CATALOG
    ]

    # ── 6. Deterministic planning recommendation ─────────────
    # If user specified 24V bus, recommend tubular_24v (unless > 2 kW warning applies);
    # otherwise recommend lfp_48v for >= 3.5 kWh or >= 1.5 kW (or when tubular needs >=2 strings),
    # and tubular_24v / lfp_48v clearly explained.
    if body.system_bus_voltage_v == 24:
        recommended_id = "tubular_24v"
        recommended_reason = (
            "Matched to your selected 24V DC bus (2-battery series multiples). "
            "For heavier loads (>2 kW) or frequent deep cycling, consider upgrading to a 48V LiFePO4 system."
        )
    elif required_ac_energy_kwh >= 3.5 or continuous_load_kw >= 1.2:
        recommended_id = "lfp_48v"
        recommended_reason = (
            f"Recommended for {required_ac_energy_kwh:.2f} kWh AC / {continuous_load_kw:.2f} kW backup: "
            "1-pack parallel scaling, 80% usable DoD, built-in BMS, and avoids bulky multi-string lead-acid banks."
        )
    else:
        recommended_id = "lfp_48v"
        recommended_reason = (
            f"Best cycle-life & compact footprint for {required_ac_energy_kwh:.2f} kWh AC over {body.backup_hours:g} hrs "
            "(1 × 5.12 kWh pack). A 24V/48V tall tubular lead-acid bank is shown as a lower upfront-cost alternative."
        )

    selected_id = body.selected_scenario_id or recommended_id

    # ── 7. Explicit assumptions & disclaimers ────────────────
    duty_summary = (
        "All selected appliances are modeled at 100% continuous duty (duty_factor = 1.0) during the outage."
        if all(abs(a.duty_factor - 1.0) < 1e-6 for a in appliance_rows)
        else "Custom duty/diversity factors (< 1.0) are applied to one or more cycling appliances (see per-appliance table)."
    )

    assumptions = [
        f"Required AC energy (pre-loss) = Continuous active load ({continuous_load_w:.0f} W = {continuous_load_kw:.3f} kW) "
        f"× Backup duration ({body.backup_hours:g} h) = {required_ac_energy_kwh:.3f} kWh.",
        duty_summary,
        "Usable AC energy per unit = Nameplate DC kWh (V × Ah / 1000) × DoD × Discharge-path efficiency.",
        "48V lead-acid banks are sized strictly in 4-unit series multiples (4, 8, 12…); 24V lead-acid in 2-unit multiples; "
        "51.2V LiFePO4 packs scale in 1-pack parallel increments.",
        f"Indicative pricing reflects dated {PRICE_BENCHMARK_DATE} Pakistan market ranges unless 'User Quote' is selected.",
    ]

    disclaimers = [
        EQUIPMENT_COMPATIBILITY_DISCLAIMER,
        NO_FABRICATED_SAVINGS_NOTE,
        "Ambient temperature (>35°C), battery age, and high discharge C-rates (Peukert effect in lead-acid) "
        "reduce real-world runtime below nameplate planning estimates.",
    ]

    return BatteryBackupResult(
        market_starting_options=[] if body.market_battery_id else battery_starting_options(
            required_ac_energy_kwh, continuous_load_kw, body.system_bus_voltage_v or 48),
        market_comparison=battery_comparison(body.market_battery_id, required_ac_energy_kwh, continuous_load_kw,
                                             body.system_bus_voltage_v) if body.market_battery_id else None,
        load_source=load_source,
        is_demo_fallback=is_demo_fallback,
        backup_hours=round(body.backup_hours, 2),
        selected_appliance_count=len(appliance_rows),
        appliances=appliance_rows,
        rated_connected_w=round(rated_connected_w, 1),
        continuous_load_w=round(continuous_load_w, 1),
        continuous_load_kw=round(continuous_load_kw, 4),
        required_ac_energy_kwh=round(required_ac_energy_kwh, 4),
        power_and_surge=power_assessment,
        recommended_scenario_id=recommended_id,
        recommended_reason=recommended_reason,
        selected_scenario_id=selected_id,
        options=options,
        pricing_mode=body.pricing_mode,
        price_benchmark_date=PRICE_BENCHMARK_DATE,
        price_benchmark_sources=PRICE_BENCHMARK_SOURCES,
        assumptions=assumptions,
        disclaimers=disclaimers,
    )
