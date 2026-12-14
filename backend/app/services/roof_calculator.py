# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — ROOF FEASIBILITY & PLANNING ENGINE (FR_04)
#
# Physics-grounded rooftop area, whole-panel fit, orientation,
# and shading sensitivity planner.
#
# Key guarantees:
#   1. Actual referenced module dimensions (manufacturer datasheets)
#      for supported wattages (585W, 550W, 500W, 400W) or
#      explicit user-supplied module dimensions (mm).
#   2. Accepts gross roof_area_sqft OR roof_length_ft x roof_width_ft;
#      rejects invalid / zero / negative dimensions (no silent defaults).
#   3. Documented usable-area Ground Coverage Ratio (GCR):
#        - flat roof (tilted rows + parapet/tank setbacks): 0.60
#        - shed / pitched single-plane roof (edge setback): 0.75
#   4. Orientation and shading are labeled planning sensitivity
#      multipliers applied ONCE on top of the NASA POWER
#      monthly-optimal South reference plane (never double-counted
#      with base PR).
#   5. Uses the exact same 365-day monthly yield model as FR_03
#      to compute feasible roof-constrained annual & monthly
#      production and shortfalls (e.g., 7 needed vs 6 fit).
#   6. Transparent rule-based 0-100 planning score with component
#      breakdown and explicit non-structural-approval disclaimer.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

from app.schemas.calculator import (
    MonthlyYieldPoint,
    RoofFeasibilityResult,
    RoofScoreBreakdown,
)
from app.services.nasa_power_service import DAYS_PER_MONTH, MONTH_NAMES

SQM_TO_SQFT: float = 10.7639104167  # exact 1 / (0.3048^2)


@dataclass(frozen=True)
class ModuleDimensionSpec:
    watt: int
    reference_model: str
    length_mm: float
    width_mm: float
    catalogue_id: str | None = None

    @property
    def area_m2(self) -> float:
        return (self.length_mm * self.width_mm) / 1_000_000.0

    @property
    def area_sqft(self) -> float:
        return self.area_m2 * SQM_TO_SQFT


# Datasheet-referenced module dimensions for supported panel selections
MODULE_SPECS: dict[int, ModuleDimensionSpec] = {
    585: ModuleDimensionSpec(
        watt=585,
        reference_model="Jinko Tiger Neo JKM585N-72HL4-BDV",
        length_mm=2278.0,
        width_mm=1134.0,
        catalogue_id="pnl-jinko-jkm585n-72hl4-bdv-bifacial",
    ),
    640: ModuleDimensionSpec(
        watt=640,
        reference_model="LONGi Hi-MO X10 LR7-72HVH-640M",
        length_mm=2382.0,
        width_mm=1134.0,
        catalogue_id="pnl-longi-lr7-72hvh-640m",
    ),
    550: ModuleDimensionSpec(
        watt=550,
        reference_model="Canadian Solar HiKu6 CS6W-550MS",
        length_mm=2261.0,
        width_mm=1134.0,
        catalogue_id="pnl-canadiansolar-cs6w-550ms-monofacial",
    ),
    500: ModuleDimensionSpec(
        watt=500,
        reference_model="LONGi 500 W Mono Half-Cut",
        length_mm=2094.0,
        width_mm=1134.0,
        catalogue_id="pnl-longi-500w-mono-half-cut-asbaab",
    ),
    400: ModuleDimensionSpec(
        watt=400,
        reference_model="JA Solar JAM72S10-400/MR",
        length_mm=2015.0,
        width_mm=996.0,
        catalogue_id="pnl-ja-jam72s10-400-mr",
    ),
}

# Documented usable-area Ground Coverage Ratios (GCR)
ROOF_TYPE_GCR: dict[str, tuple[float, str]] = {
    "unspecified": (0.75, "First estimate uses 75% of the clear space for panel area."),
    "terrace_rows": (0.70, "Tilted rows use about 70% of the clear terrace space, allowing gaps between rows."),
    "marla_plot": (0.80, "House-size estimate uses 80% of the plot area for panels (225 sq ft per marla)."),
    "raised_canopy": (0.80, "A continuous raised array uses about 80% of the clear canopy space."),
    "flush_slope": (0.85, "Panels following the roof slope use about 85% of the clear sloping surface."),
    # Older saved plans measured the entire roof, including obstructions.
    "flat": (
        0.60,
        "Flat concrete roof (GCR = 0.60): reserves 40% of gross area for tilted-row anti-shading spacing, parapet/water-tank setbacks, and maintenance walkways.",
    ),
    "shed": (
        0.75,
        "Elevated shed / single-plane pitched roof (GCR = 0.75): reserves 25% for perimeter wind setbacks and maintenance access (no inter-row shading gaps).",
    ),
}

# Labeled Northern-Hemisphere (Pakistan 24-35 deg N) orientation planning sensitivity factors
ORIENTATION_FACTORS: dict[str, tuple[float, str]] = {
    "south":     (1.00, "True South (180° azimuth) — optimal reference baseline (1.00×)"),
    "southeast": (0.95, "Southeast (135° azimuth) — ~5% planning sensitivity reduction (0.95×)"),
    "southwest": (0.95, "Southwest (225° azimuth) — ~5% planning sensitivity reduction (0.95×)"),
    "flat":      (0.90, "Flat / 0° tilt — ~10% planning sensitivity reduction including flat-surface dust/soiling (0.90×)"),
    "east":      (0.85, "East (90° azimuth) — ~15% planning sensitivity reduction (0.85×)"),
    "west":      (0.85, "West (270° azimuth) — ~15% planning sensitivity reduction (0.85×)"),
    "north":     (0.72, "North (0° azimuth) — ~28% planning sensitivity reduction; discouraged in Northern Hemisphere (0.72×)"),
}

# Labeled shading planning sensitivity factors
SHADING_FACTORS: dict[str, tuple[float, str]] = {
    "none":     (1.00, "Unshaded — no recurring parapet, tree, or adjacent-building shade (1.00×)"),
    "partial":  (0.85, "Partial shade — morning/evening parapet or distant obstruction (-15% planning sensitivity, 0.85×)"),
    "moderate": (0.70, "Moderate shade — recurring midday obstruction (-30% planning sensitivity, 0.70×)"),
    "heavy":    (0.50, "Heavy shade — severe obstruction (-50% planning sensitivity, 0.50×; string inverters disproportionately affected)"),
}

PLANNING_DISCLAIMER: str = (
    "Preliminary area, orientation, and shading planning estimate only. "
    "Does NOT constitute structural engineering approval, wind-load certification, "
    "electrical string verification, or a detailed roof obstruction layout (water tanks, "
    "parapets, AC outdoor units, stairs/mumty). Verify on-site with a qualified installer."
)


def resolve_module_spec(
    panel_watt: int,
    panel_length_mm: Optional[float] = None,
    panel_width_mm: Optional[float] = None,
) -> ModuleDimensionSpec:
    """Resolve referenced datasheet module dimensions or explicit user-supplied mm dimensions."""
    if panel_length_mm is not None or panel_width_mm is not None:
        if panel_length_mm is None or panel_width_mm is None:
            raise ValueError("Provide both panel_length_mm and panel_width_mm when using custom module dimensions.")
        if panel_length_mm <= 0 or panel_width_mm <= 0:
            raise ValueError("Custom module panel_length_mm and panel_width_mm must be greater than 0.")
        return ModuleDimensionSpec(
            watt=panel_watt,
            reference_model=f"Custom user-supplied module ({panel_length_mm:.0f} × {panel_width_mm:.0f} mm)",
            length_mm=float(panel_length_mm),
            width_mm=float(panel_width_mm),
        )

    spec = MODULE_SPECS.get(panel_watt)
    if spec is None:
        supported = ", ".join(f"{w}W" for w in sorted(MODULE_SPECS.keys()))
        raise ValueError(
            f"No referenced module dimensions for {panel_watt}W. "
            f"Choose a supported module ({supported}) or provide explicit panel_length_mm and panel_width_mm."
        )
    return spec


def _resolve_gross_roof_area(
    roof_area_sqft: Optional[float],
    roof_length_ft: Optional[float],
    roof_width_ft: Optional[float],
) -> tuple[float, str, Optional[float], Optional[float]]:
    """Resolve gross roof area from length x width or direct area; reject invalid inputs."""
    has_lw = roof_length_ft is not None or roof_width_ft is not None
    if has_lw:
        if roof_length_ft is None or roof_width_ft is None:
            raise ValueError("Provide both roof_length_ft and roof_width_ft when specifying roof dimensions.")
        if roof_length_ft <= 0 or roof_width_ft <= 0:
            raise ValueError("Roof length and width must be greater than 0 ft.")
        gross = float(roof_length_ft) * float(roof_width_ft)
        return round(gross, 2), "length_x_width", round(float(roof_length_ft), 2), round(float(roof_width_ft), 2)

    if roof_area_sqft is not None:
        if roof_area_sqft <= 0:
            raise ValueError("roof_area_sqft must be greater than 0 sq.ft.")
        return round(float(roof_area_sqft), 2), "total_area", None, None

    raise ValueError("Provide either roof_area_sqft or both roof_length_ft and roof_width_ft.")


def _compute_roof_monthly_series(
    poa_monthly: tuple[float, ...],
    feasible_dc_kwp: float,
    performance_ratio: float,
    roof_derating_factor: float,
    daily_kwh: float,
    monthly_loads: Optional[list[float]] = None,
    monthly_load_observed: Optional[list[bool]] = None,
    monthly_observed_periods: Optional[list[Optional[str]]] = None,
) -> tuple[list[MonthlyYieldPoint], float, MonthlyYieldPoint, int, float]:
    """
    Shared 365-day monthly yield model for the roof-constrained feasible array.
    Applies roof_derating_factor (orientation * shading) ONCE on top of base PR
    so losses are never double-counted.
    """
    points: list[MonthlyYieldPoint] = []
    annual_yield_raw = 0.0
    shortfall_months = 0
    total_shortfall_raw = 0.0

    for idx in range(12):
        days = DAYS_PER_MONTH[idx]
        poa_ref = poa_monthly[idx]
        poa_eff = poa_ref * roof_derating_factor
        y_kwh = poa_eff * days * feasible_dc_kwp * performance_ratio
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
                poa_kwh_m2_day=round(poa_eff, 4),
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


def calculate_roof_feasibility(
    *,
    required_panels: int,
    required_dc_kwp: float,
    panel_watt: int,
    poa_monthly: tuple[float, ...],
    performance_ratio: float,
    daily_kwh: float,
    annual_load_kwh: float,
    roof_area_sqft: Optional[float] = None,
    roof_length_ft: Optional[float] = None,
    roof_width_ft: Optional[float] = None,
    roof_type: str = "flat",
    orientation: str = "south",
    shading: str = "none",
    usable_area_ratio: Optional[float] = None,
    panel_length_mm: Optional[float] = None,
    panel_width_mm: Optional[float] = None,
    monthly_loads: Optional[list[float]] = None,
    monthly_load_observed: Optional[list[bool]] = None,
    monthly_observed_periods: Optional[list[Optional[str]]] = None,
) -> RoofFeasibilityResult:
    """
    Evaluate roof area fit, orientation/shading sensitivity, planning score,
    and feasible roof-constrained annual/monthly yield using the shared yield model.
    """
    if required_panels < 1:
        raise ValueError("required_panels must be at least 1.")

    spec = resolve_module_spec(panel_watt, panel_length_mm, panel_width_mm)
    gross_area_sqft, area_input_mode, length_ft, width_ft = _resolve_gross_roof_area(
        roof_area_sqft, roof_length_ft, roof_width_ft
    )

    rt_key = (roof_type or "flat").strip().lower()
    if rt_key not in ROOF_TYPE_GCR:
        raise ValueError(f"Unsupported roof_type '{roof_type}'. Supported: {', '.join(ROOF_TYPE_GCR.keys())}.")
    default_gcr, gcr_note = ROOF_TYPE_GCR[rt_key]

    if usable_area_ratio is not None:
        gcr = float(usable_area_ratio)
        if not (0.30 <= gcr <= 0.90):
            raise ValueError("usable_area_ratio must be between 0.30 and 0.90.")
        spacing_assumption = (
            f"Custom usable-area ratio = {gcr:.2f} (overrides {rt_key} default {default_gcr:.2f})."
        )
    else:
        gcr = default_gcr
        spacing_assumption = gcr_note

    ort_key = (orientation or "south").strip().lower()
    if ort_key not in ORIENTATION_FACTORS:
        raise ValueError(
            f"Unsupported orientation '{orientation}'. Supported: {', '.join(ORIENTATION_FACTORS.keys())}."
        )
    orientation_factor, orientation_label = ORIENTATION_FACTORS[ort_key]

    shd_key = (shading or "none").strip().lower()
    if shd_key not in SHADING_FACTORS:
        raise ValueError(
            f"Unsupported shading '{shading}'. Supported: {', '.join(SHADING_FACTORS.keys())}."
        )
    shading_factor, shading_label = SHADING_FACTORS[shd_key]

    # Usable roof area & whole-panel capacity
    usable_area_sqft = gross_area_sqft * gcr
    module_area_sqft = spec.area_sqft
    gross_sqft_per_panel = module_area_sqft / gcr

    max_panels_fit = int(math.floor((usable_area_sqft + 1e-9) / module_area_sqft))
    max_dc_kwp = round((max_panels_fit * panel_watt) / 1000.0, 3)

    feasible_panels = min(required_panels, max_panels_fit)
    feasible_dc_kwp = round((feasible_panels * panel_watt) / 1000.0, 3)
    panel_deficit = max(0, required_panels - max_panels_fit)
    is_roof_constrained = max_panels_fit < required_panels
    required_gross_area_sqft = round(required_panels * gross_sqft_per_panel, 1)

    # Single-pass sensitivity derating (no double-counting with base PR)
    roof_derating_factor = round(orientation_factor * shading_factor, 4)
    effective_pr = round(performance_ratio * roof_derating_factor, 4)

    # Unshaded optimal-South reference yield for feasible panel count
    _, ref_feasible_annual_yield, _, _, _ = _compute_roof_monthly_series(
        poa_monthly=poa_monthly,
        feasible_dc_kwp=feasible_dc_kwp,
        performance_ratio=performance_ratio,
        roof_derating_factor=1.0,
        daily_kwh=daily_kwh,
        monthly_loads=monthly_loads,
        monthly_load_observed=monthly_load_observed,
        monthly_observed_periods=monthly_observed_periods,
    )

    # Adjusted planning yield for feasible panel count
    monthly_breakdown, feasible_annual_yield, lowest_pt, shortfall_months, total_monthly_shortfall = (
        _compute_roof_monthly_series(
            poa_monthly=poa_monthly,
            feasible_dc_kwp=feasible_dc_kwp,
            performance_ratio=performance_ratio,
            roof_derating_factor=roof_derating_factor,
            daily_kwh=daily_kwh,
            monthly_loads=monthly_loads,
            monthly_load_observed=monthly_load_observed,
            monthly_observed_periods=monthly_observed_periods,
        )
    )

    feasible_annual_coverage_pct = (
        round((feasible_annual_yield / annual_load_kwh) * 100.0, 1)
        if annual_load_kwh > 0 else 0.0
    )
    feasible_annual_shortfall_kwh = round(max(0.0, annual_load_kwh - feasible_annual_yield), 1)

    # Transparent rule-based planning score (0-100)
    if max_panels_fit == 0:
        area_pts = 0.0
        ort_pts = 0.0
        shd_pts = 0.0
        planning_score = 0
        feasibility_status = "No Usable Space"
    else:
        area_pts = round(50.0 * min(1.0, max_panels_fit / float(required_panels)), 1)
        ort_pts = round(25.0 * orientation_factor, 1)
        shd_pts = round(25.0 * shading_factor, 1)
        planning_score = int(round(area_pts + ort_pts + shd_pts))
        if is_roof_constrained:
            feasibility_status = "Insufficient Roof Area"
        elif roof_derating_factor < 0.80:
            feasibility_status = "Constrained (Orientation/Shading)"
        else:
            feasibility_status = "Feasible (Planning Estimate)"

    score_breakdown = RoofScoreBreakdown(
        area_fit_points=area_pts,
        area_fit_max=50.0,
        orientation_points=ort_pts,
        orientation_max=25.0,
        shading_points=shd_pts,
        shading_max=25.0,
        rule_summary=(
            "Transparent planning score (0–100): 50 pts × min(1, max_panels_fit / required_panels) "
            "+ 25 pts × orientation_factor + 25 pts × shading_factor (0 if 0 panels fit)."
        ),
    )

    # Human-readable summary message
    if max_panels_fit == 0:
        fit_summary = (
            f"No whole {panel_watt}W panels fit on {gross_area_sqft:,.1f} ft² gross "
            f"({usable_area_sqft:,.1f} ft² usable at GCR {gcr:.2f}; 1 panel needs {module_area_sqft:.2f} ft² net / "
            f"{gross_sqft_per_panel:.1f} ft² gross)."
        )
    elif is_roof_constrained:
        fit_summary = (
            f"Roof-constrained: {required_panels} panels needed ({required_dc_kwp:.3f} kWp req.), "
            f"but only {max_panels_fit} × {panel_watt}W panels fit ({feasible_dc_kwp:.3f} kWp max; "
            f"short by {panel_deficit} panel{'s' if panel_deficit != 1 else ''}). "
            f"Feasible annual yield is {feasible_annual_yield:,.1f} kWh/yr "
            f"({feasible_annual_coverage_pct:.1f}% of {annual_load_kwh:,.1f} kWh/yr load; "
            f"annual shortfall {feasible_annual_shortfall_kwh:,.1f} kWh/yr)."
        )
    else:
        fit_summary = (
            f"Area fits: {max_panels_fit} × {panel_watt}W panels fit ({max_dc_kwp:.3f} kWp max roof capacity) "
            f"vs {required_panels} needed ({feasible_dc_kwp:.3f} kWp). "
            f"Estimated annual yield is {feasible_annual_yield:,.1f} kWh/yr ({feasible_annual_coverage_pct:.1f}% of load)."
        )

    derating_note = (
        f"Base NASA POWER profile is an idealized monthly-optimal South reference plane (not an actual fixed-roof hourly simulation). "
        f"Orientation ({ort_key}: {orientation_factor:.2f}×) and shading ({shd_key}: {shading_factor:.2f}×) are applied ONCE "
        f"as a combined planning sensitivity multiplier ({roof_derating_factor:.2f}×) on top of base PR ({performance_ratio:.2f}) "
        f"giving effective planning PR {effective_pr:.3f} without double-counting thermal/BOS losses."
    )

    limitations = [
        PLANNING_DISCLAIMER,
        "NASA POWER SI_TILTED_AVG_OPTIMAL monthly series is an idealized monthly-optimal South reference plane; fixed-tilt roofs and non-South azimuths are modeled via labeled planning sensitivity multipliers rather than hourly horizon shading.",
        f"Module footprint uses {spec.reference_model} ({spec.length_mm:.0f} × {spec.width_mm:.0f} mm = {spec.area_m2:.3f} m² / {module_area_sqft:.2f} ft²) with {rt_key} GCR = {gcr:.2f} ({gross_sqft_per_panel:.1f} ft² gross/panel).",
    ]

    return RoofFeasibilityResult(
        gross_area_sqft=gross_area_sqft,
        area_input_mode=area_input_mode,
        roof_length_ft=length_ft,
        roof_width_ft=width_ft,
        roof_type=rt_key,
        usable_area_ratio=round(gcr, 3),
        usable_area_sqft=round(usable_area_sqft, 2),
        spacing_assumption=spacing_assumption,
        panel_watt=panel_watt,
        module_reference=spec.reference_model,
        module_length_mm=spec.length_mm,
        module_width_mm=spec.width_mm,
        module_area_m2=round(spec.area_m2, 4),
        module_area_sqft=round(module_area_sqft, 2),
        gross_sqft_per_panel=round(gross_sqft_per_panel, 2),
        required_panels=required_panels,
        required_gross_area_sqft=required_gross_area_sqft,
        fit_range_min=math.floor(gross_area_sqft * 0.55 / module_area_sqft)
        if rt_key == "unspecified" and usable_area_ratio is None else None,
        fit_range_max=math.floor(gross_area_sqft * 0.80 / module_area_sqft)
        if rt_key == "unspecified" and usable_area_ratio is None else None,
        max_panels_fit=max_panels_fit,
        max_dc_kwp=max_dc_kwp,
        feasible_panels=feasible_panels,
        feasible_dc_kwp=feasible_dc_kwp,
        panel_deficit=panel_deficit,
        is_roof_constrained=is_roof_constrained,
        orientation=ort_key,
        orientation_factor=orientation_factor,
        orientation_label=orientation_label,
        shading=shd_key,
        shading_factor=shading_factor,
        shading_label=shading_label,
        roof_derating_factor=roof_derating_factor,
        effective_pr=effective_pr,
        reference_feasible_annual_yield_kwh=ref_feasible_annual_yield,
        feasible_annual_yield_kwh=feasible_annual_yield,
        feasible_annual_coverage_pct=feasible_annual_coverage_pct,
        feasible_annual_shortfall_kwh=feasible_annual_shortfall_kwh,
        feasible_lowest_month_name=lowest_pt.month,
        feasible_lowest_month_yield_kwh=lowest_pt.yield_kwh,
        feasible_lowest_month_load_kwh=lowest_pt.load_kwh,
        feasible_lowest_month_shortfall_kwh=lowest_pt.shortfall_kwh,
        feasible_shortfall_months_count=shortfall_months,
        feasible_total_monthly_shortfall_kwh=total_monthly_shortfall,
        feasible_monthly_breakdown=monthly_breakdown,
        planning_score=planning_score,
        score_breakdown=score_breakdown,
        feasibility_status=feasibility_status,
        fit_summary=fit_summary,
        derating_note=derating_note,
        planning_disclaimer=PLANNING_DISCLAIMER,
        limitations=limitations,
    )
