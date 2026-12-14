# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — CO2 ENVIRONMENTAL IMPACT (FR_08)
#
# Single authoritative backend CO2 calculation for all pages
# (Dashboard, Solar Calculator, Cost Estimator, Full Report).
#
# Verified Dated Grid Emission Factor:
#   0.336 kg CO2e/kWh (336 gCO2e/kWh)
#   Source: Ember Yearly Electricity Data — Pakistan (2024 full-year
#           generation-basis grid average; 2025 preliminary: 310 gCO2e/kWh).
#   Scope:  generation_average (national power-plant generation intensity;
#           excludes T&D losses and marginal thermal dispatch).
#
# Why 0.336 kg CO2e/kWh instead of Phase 1's 0.46 or derived 0.41:
#   Phase 1's 0.46 ("NEPRA 2023") lacked a verifiable page citation, and
#   0.41 is an unverified T&D-adjusted estimate. Ember 2024 (336 gCO2e/kWh)
#   is a directly verifiable, dated generation-basis dataset. Delivered-scope
#   intensity (if ~16% XWDISCO T&D losses are attributed) would be ~0.40 kg/kWh,
#   while Ember 2025 is 0.310 kg/kWh; both are disclosed explicitly.
#
# Displaced Grid-Energy Assumption:
#   When household annual load is known, conservative displaced grid energy
#   is capped at min(feasible_annual_generation_kwh, annual_load_kwh).
#   Exported surplus above household load is reported separately and NOT
#   automatically claimed as 1:1 grid CO2 displacement without dispatch basis.
#
# Indicative Analogies (Explicitly Disclosed as US EPA, not Pakistan-specific):
#   - Mature urban tree absorption: 21.77 kg CO2/year (US EPA / USFS)
#   - Average passenger vehicle:    4,600 kg CO2/year (US EPA)
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

from typing import Optional

from app.schemas.calculator import CO2Result

# Single backend source of truth — verified dated factor
GRID_EMISSION_FACTOR: float = 0.336          # kg CO2e / kWh (Ember Pakistan 2024 generation average)
EMISSION_SCOPE: str = "generation_average"
EMISSION_SOURCE_YEAR: int = 2024
EMISSION_SOURCE_CITATION: str = (
    "Ember Yearly Electricity Data — Pakistan (2024 full-year generation-basis grid average: "
    "336 gCO₂e/kWh; 2025 preliminary: 310 gCO₂e/kWh)"
)
SCOPE_LIMITATION_NOTE: str = (
    "Generation-basis grid average (0.336 kg CO₂e/kWh, Ember 2024). Excludes transmission & "
    "distribution (T&D) losses and marginal thermal dispatch: delivered-scope intensity including "
    "~16% XWDISCO T&D losses would be higher (~0.40 kg CO₂e/kWh), while Ember 2025 preliminary "
    "generation intensity is lower (0.310 kg CO₂e/kWh)."
)

# Indicative US EPA analogies (explicitly labeled as non-Pakistan-specific)
TREE_ABSORPTION_KG_YR: float = 21.77
CAR_EMISSION_KG_YR: float = 4_600.0
EQUIVALENCY_DISCLAIMER: str = (
    "Tree (21.77 kg CO₂/yr mature urban tree) and car (4,600 kg CO₂/yr average passenger vehicle) "
    "equivalents are indicative US EPA benchmarks, not Pakistan-specific vehicle or forestry measurements."
)


def calculate_co2(
    monthly_kwh: Optional[float] = None,
    *,
    annual_generation_kwh: Optional[float] = None,
    annual_load_kwh: Optional[float] = None,
    is_roof_constrained: bool = False,
) -> CO2Result:
    """
    Calculate annual CO2e impact using the single verified Pakistan grid factor.

    Supports:
      1. Preferred generation-aware call:
         calculate_co2(annual_generation_kwh=..., annual_load_kwh=..., is_roof_constrained=...)
         Caps conservative displaced grid kWh at min(annual_generation_kwh, annual_load_kwh)
         when annual_load_kwh is supplied so exported surplus is not automatically credited 1:1.
      2. Legacy call:
         calculate_co2(monthly_kwh) -> annual_kwh = monthly_kwh * 12.
    """
    if annual_generation_kwh is not None:
        if annual_generation_kwh < 0:
            raise ValueError("annual_generation_kwh must be >= 0.")
        gross_gen_kwh = round(float(annual_generation_kwh), 2)
        if annual_load_kwh is not None:
            if annual_load_kwh < 0:
                raise ValueError("annual_load_kwh must be >= 0.")
            load_kwh = round(float(annual_load_kwh), 2)
            displaced_kwh = round(min(gross_gen_kwh, load_kwh), 2)
            exported_surplus_kwh = round(max(0.0, gross_gen_kwh - displaced_kwh), 2)
            basis_prefix = (
                "Roof-constrained feasible generation"
                if is_roof_constrained
                else "Recommended array generation"
            )
            if exported_surplus_kwh > 0:
                displaced_assumption = (
                    f"{basis_prefix} ({gross_gen_kwh:,.1f} kWh/yr) capped at household annual load "
                    f"({load_kwh:,.1f} kWh/yr) for conservative on-site grid displacement "
                    f"({displaced_kwh:,.1f} kWh/yr). Surplus {exported_surplus_kwh:,.1f} kWh/yr "
                    "is not automatically claimed as 1:1 displaced grid CO₂ without dispatch evidence."
                )
            else:
                displaced_assumption = (
                    f"{basis_prefix} ({gross_gen_kwh:,.1f} kWh/yr) is within household annual load "
                    f"({load_kwh:,.1f} kWh/yr), assuming {displaced_kwh:,.1f} kWh/yr directly displaces grid electricity."
                )
        else:
            displaced_kwh = gross_gen_kwh
            exported_surplus_kwh = 0.0
            basis_prefix = (
                "Roof-constrained feasible generation"
                if is_roof_constrained
                else "Supplied solar generation"
            )
            displaced_assumption = (
                f"{basis_prefix} ({gross_gen_kwh:,.1f} kWh/yr) assumed to displace grid electricity directly "
                "(no household load cap supplied)."
            )
    elif monthly_kwh is not None:
        if monthly_kwh <= 0:
            raise ValueError("monthly_kwh must be greater than 0.")
        gross_gen_kwh = round(float(monthly_kwh) * 12.0, 2)
        displaced_kwh = gross_gen_kwh
        exported_surplus_kwh = 0.0
        displaced_assumption = (
            f"Legacy monthly_kwh input ({monthly_kwh:,.1f} kWh/mo × 12 = {gross_gen_kwh:,.1f} kWh/yr) "
            "assumed to displace grid electricity directly."
        )
    else:
        raise ValueError("Provide either annual_generation_kwh or monthly_kwh.")

    kg_co2_per_year = round(displaced_kwh * GRID_EMISSION_FACTOR, 2)
    tonnes_co2_per_year = round(kg_co2_per_year / 1000.0, 3)
    upper_bound_kg = round(gross_gen_kwh * GRID_EMISSION_FACTOR, 2)
    trees_equivalent = int(kg_co2_per_year / TREE_ABSORPTION_KG_YR) if kg_co2_per_year > 0 else 0
    cars_off_road = round(kg_co2_per_year / CAR_EMISSION_KG_YR, 2) if kg_co2_per_year > 0 else 0.0

    return CO2Result(
        annual_kwh=displaced_kwh,
        kg_co2_per_year=kg_co2_per_year,
        tonnes_co2_per_year=tonnes_co2_per_year,
        trees_equivalent=trees_equivalent,
        cars_off_road=cars_off_road,
        kg_formatted=f"{kg_co2_per_year:,.0f} kg CO₂e/year",
        trees_label=f"~{trees_equivalent:,} mature trees/yr (US EPA indicative)",
        cars_label=f"~{cars_off_road:.2f} US passenger cars/yr (US EPA indicative)",
        emission_factor_kg_per_kwh=GRID_EMISSION_FACTOR,
        emission_scope=EMISSION_SCOPE,
        source_citation=EMISSION_SOURCE_CITATION,
        source_year=EMISSION_SOURCE_YEAR,
        scope_limitation_note=SCOPE_LIMITATION_NOTE,
        gross_generation_kwh=gross_gen_kwh,
        displaced_grid_kwh=displaced_kwh,
        exported_surplus_kwh=exported_surplus_kwh,
        upper_bound_if_exports_displace_kg=upper_bound_kg,
        displaced_energy_assumption=displaced_assumption,
        equivalency_disclaimer=EQUIVALENCY_DISCLAIMER,
        is_roof_constrained=is_roof_constrained,
    )
