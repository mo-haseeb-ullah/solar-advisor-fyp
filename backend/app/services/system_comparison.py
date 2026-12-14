# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — STANDALONE SYSTEM COMPARISON ENGINE (FR_07)
#
# Evaluates 2 to 3 distinct solar system configurations side by
# side under identical shared household, irradiance, roof, and
# tariff assumptions by delegating directly to the authoritative
# FR_03/FR_04/FR_05/FR_08 backend services:
#   - NASA POWER monthly POA + PR (solar_calculator.py)
#   - Whole-panel sizing & conceptual AC inverter class
#   - Optional roof constraints (never inferred when omitted)
#   - Official LESCO A-1(a) tariff, CapEx, payback & 25-yr
#     lifecycle cashflow (cost_calculator.py)
#   - Graceful production-only comparison with explicit
#     unavailable cost metrics when tariff coverage is unsupported.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import math
from typing import Optional

from app.schemas.calculator import (
    ComparisonOptionInput,
    ComparisonOptionResult,
    CostEstimateInput,
    SystemComparisonInput,
    SystemComparisonResult,
)
from app.services.bill_calculator import TariffUnsupportedError
from app.services.co2_calculator import calculate_co2
from app.services.cost_calculator import (
    INVERTER_CATALOG,
    MOUNTING_CATALOG,
    PANEL_CATALOG,
    PRICE_BENCHMARK_DATE,
    PRICE_BENCHMARK_NOTE,
    _build_capex_items,
    _split_energy_flows,
    calculate_cost_estimate,
    get_provider_support_matrix,
)
from app.services.nasa_power_service import DAYS_PER_MONTH, MONTH_NAMES
from app.services.solar_calculator import (
    _select_nominal_inverter_ac_kw,
    calculate_solar,
)


def _resolve_requested_panels(opt: ComparisonOptionInput, panel_watt: int) -> tuple[int, str, Optional[float]]:
    """
    Resolve a candidate option into whole panels.
    Returns (requested_panels, sizing_basis, requested_target_ac_kw).
    """
    if opt.panel_count is not None:
        return int(opt.panel_count), "explicit_panels", opt.target_ac_kw
    if opt.target_ac_kw is not None:
        panels = max(1, math.ceil((float(opt.target_ac_kw) * 1000.0) / float(panel_watt)))
        return panels, "target_ac_kw", float(opt.target_ac_kw)
    raise ValueError(
        "Each comparison option must specify either 'target_ac_kw' (conceptual kW AC class) "
        "or 'panel_count' (whole panels)."
    )


def _default_option_label(
    index: int,
    opt: ComparisonOptionInput,
    requested_panels: int,
    panel_watt: int,
) -> str:
    if opt.label and opt.label.strip():
        return opt.label.strip()
    if opt.target_ac_kw is not None and opt.panel_count is None:
        return f"{opt.target_ac_kw:g} kW Class ({requested_panels} × {panel_watt}W)"
    dc_kwp = round((requested_panels * panel_watt) / 1000.0, 2)
    return f"Option {index + 1} — {requested_panels} × {panel_watt}W ({dc_kwp:.2f} kWp)"


def _compute_roi_pct(net_savings_pkr: Optional[float], total_capex_pkr: float) -> Optional[float]:
    if net_savings_pkr is None or total_capex_pkr <= 0:
        return None
    return round((net_savings_pkr / total_capex_pkr) * 100.0, 1)


def compare_solar_systems(
    inp: SystemComparisonInput,
    *,
    allow_live_nasa: Optional[bool] = None,
    db=None,
) -> SystemComparisonResult:
    """
    Authoritative FR_07 side-by-side comparison of 2–3 distinct solar configurations
    under identical household, site, roof, and tariff assumptions.
    """
    if not (2 <= len(inp.options) <= 3):
        raise ValueError("Provide between 2 and 3 system configurations to compare.")

    # 1. Validate shared enum inputs up front
    shared_capex_mode = (inp.capex_mode or "itemized").strip().lower()
    if shared_capex_mode not in {"itemized", "user_supplied"}:
        raise ValueError("capex_mode must be 'itemized' or 'user_supplied'.")

    shared_panel_tier = (inp.panel_tier or "standard").strip().lower()
    if shared_panel_tier not in PANEL_CATALOG:
        raise ValueError(f"Unsupported panel_tier '{inp.panel_tier}'.")

    shared_inverter_tier = (inp.inverter_tier or "growatt").strip().lower()
    if shared_inverter_tier not in INVERTER_CATALOG:
        raise ValueError(f"Unsupported inverter_tier '{inp.inverter_tier}'.")

    shared_mounting_type = (inp.mounting_type or "anodized").strip().lower()
    if shared_mounting_type not in MOUNTING_CATALOG:
        raise ValueError(f"Unsupported mounting_type '{inp.mounting_type}'.")

    denom = (inp.self_use_denominator or "generation").strip().lower()
    if denom not in {"generation", "consumption"}:
        raise ValueError("self_use_denominator must be 'generation' or 'consumption'.")

    export_regime = (inp.export_regime or "no_export_credit").strip().lower()
    if export_regime not in {"no_export_credit", "user_entered_export_rate"}:
        raise ValueError("export_regime must be 'no_export_credit' or 'user_entered_export_rate'.")
    if export_regime == "user_entered_export_rate" and inp.export_rate_pkr_per_kwh is None:
        raise ValueError("export_rate_pkr_per_kwh is required when export_regime='user_entered_export_rate'.")
    export_rate = 0.0 if export_regime == "no_export_credit" else round(float(inp.export_rate_pkr_per_kwh), 4)

    # 2. Resolve each candidate configuration & ensure all compared configurations are distinct
    resolved_specs: list[dict] = []
    seen_signatures: set[tuple] = set()
    for idx, opt in enumerate(inp.options):
        watts = opt.panel_watt or inp.panel_watt
        req_panels, sizing_basis, req_ac_kw = _resolve_requested_panels(opt, watts)
        p_tier = (opt.panel_tier or shared_panel_tier).strip().lower()
        i_tier = (opt.inverter_tier or shared_inverter_tier).strip().lower()
        m_type = (opt.mounting_type or shared_mounting_type).strip().lower()
        c_mode = (opt.capex_mode or shared_capex_mode).strip().lower()
        inc_nm = inp.include_net_metering_fee if opt.include_net_metering_fee is None else bool(opt.include_net_metering_fee)
        fee = opt.meter_connection_cost_pkr if opt.meter_connection_cost_pkr is not None else inp.meter_connection_cost_pkr

        if p_tier not in PANEL_CATALOG:
            raise ValueError(f"Option {idx + 1}: unsupported panel_tier '{p_tier}'.")
        if i_tier not in INVERTER_CATALOG:
            raise ValueError(f"Option {idx + 1}: unsupported inverter_tier '{i_tier}'.")
        if m_type not in MOUNTING_CATALOG:
            raise ValueError(f"Option {idx + 1}: unsupported mounting_type '{m_type}'.")
        if c_mode not in {"itemized", "user_supplied"}:
            raise ValueError(f"Option {idx + 1}: capex_mode must be 'itemized' or 'user_supplied'.")
        if c_mode == "user_supplied" and opt.custom_capex_pkr is None:
            raise ValueError(f"Option {idx + 1}: custom_capex_pkr is required when capex_mode='user_supplied'.")

        sig = (
            watts,
            req_panels,
            p_tier,
            i_tier,
            m_type,
            fee if inc_nm else None,
            c_mode,
            round(float(opt.custom_capex_pkr), 2) if opt.custom_capex_pkr is not None else None,
        )
        if sig in seen_signatures:
            raise ValueError(
                "Compared system configurations must be distinct. Select different system sizes, "
                "panel counts, or equipment tiers."
            )
        seen_signatures.add(sig)

        resolved_specs.append(
            {
                "option_id": f"option_{idx + 1}",
                "label": _default_option_label(idx, opt, req_panels, watts),
                "panel_watt": watts,
                "sizing_basis": sizing_basis,
                "requested_target_ac_kw": req_ac_kw,
                "requested_panels": req_panels,
                "panel_tier": p_tier,
                "inverter_tier": i_tier,
                "mounting_type": m_type,
                "include_net_metering_fee": inc_nm,
                "meter_connection_cost_pkr": fee,
                "capex_mode": c_mode,
                "custom_capex_pkr": opt.custom_capex_pkr,
                "custom_capex_note": opt.custom_capex_note,
            }
        )

    # 3. Evaluate shared NASA POWER site irradiance, household load, and optional roof constraints ONCE
    def size_household(watts, live):
        return calculate_solar(
            city=inp.city,
            appliances=[],
            manual_monthly_kwh=inp.monthly_kwh,
            bill_history=inp.bill_history,
            sizing_target=inp.sizing_target,
            performance_ratio=inp.performance_ratio,
            safety_margin=inp.safety_margin,
            panel_watt=watts,
            use_demo_fallback=False,
            allow_live_nasa=live,
            roof_area_sqft=inp.roof_area_sqft,
            roof_length_ft=inp.roof_length_ft,
            roof_width_ft=inp.roof_width_ft,
            roof_type=inp.roof_type,
            roof_orientation=inp.roof_orientation,
            roof_shading=inp.roof_shading,
            usable_area_ratio=inp.usable_area_ratio,
            panel_length_mm=inp.panel_length_mm if watts == inp.panel_watt else None,
            panel_width_mm=inp.panel_width_mm if watts == inp.panel_watt else None,
        )

    solar = size_household(inp.panel_watt, allow_live_nasa)
    rf = solar.roof_feasibility
    effective_pr = rf.effective_pr if rf is not None else solar.performance_ratio
    derate = rf.roof_derating_factor if rf is not None else 1.0
    # Avoid repeating network timeouts inside per-option cost calls if site irradiance already fell back
    inner_allow_live = False if solar.psh_source == "nasa_snapshot_fallback" else allow_live_nasa

    # 4. Evaluate each candidate configuration through authoritative cost_calculator
    #    (falling back gracefully to production-only + indicative CapEx if tariff is unsupported)
    option_results: list[ComparisonOptionResult] = []
    tariff_available = True
    tariff_unavailable_reason: Optional[str] = None
    shared_tariff_context = None
    shared_export_disclosure: Optional[str] = None

    roof_by_watt = {inp.panel_watt: solar.roof_feasibility}
    for spec in resolved_specs:
        watts = spec["panel_watt"]
        if solar.roof_feasibility and watts not in roof_by_watt:
            roof_by_watt[watts] = size_household(watts, inner_allow_live).roof_feasibility
        rf = roof_by_watt.get(watts)
        req_panels = spec["requested_panels"]
        if rf is None:
            feasible_panels = req_panels
            exceeds_roof = False
            roof_fit_status = "not_evaluated"
            roof_fit_note = (
                "Roof fit not evaluated (no roof dimensions supplied; actual roof layout and obstructions not inferred)."
            )
        elif rf.max_panels_fit <= 0:
            feasible_panels = 0
            exceeds_roof = True
            roof_fit_status = "zero_panels_fit"
            roof_fit_note = (
                f"0 panels fit on {rf.gross_area_sqft:g} ft² ({rf.roof_type} roof, GCR {rf.usable_area_ratio:.2f})."
            )
        elif req_panels > rf.max_panels_fit:
            feasible_panels = rf.max_panels_fit
            exceeds_roof = True
            roof_fit_status = "exceeds_roof_limit_capped"
            roof_fit_note = (
                f"Requested {req_panels} panels exceeds planning roof limit of {rf.max_panels_fit} panels "
                f"({rf.gross_area_sqft:g} ft² {rf.roof_type} roof, GCR {rf.usable_area_ratio:.2f}); "
                f"modeled at {feasible_panels} feasible panels."
            )
        else:
            feasible_panels = req_panels
            exceeds_roof = False
            roof_fit_status = "fits_planning_area"
            roof_fit_note = (
                f"Fits planning roof envelope ({feasible_panels} of {rf.max_panels_fit} max panels on "
                f"{rf.gross_area_sqft:g} ft² {rf.roof_type} roof; site survey still required)."
            )

        installed_dc_kwp = round((feasible_panels * watts) / 1000.0, 3)
        if feasible_panels > 0:
            nom_ac_kw, dc_ac_ratio, ac_note = _select_nominal_inverter_ac_kw(installed_dc_kwp)
        else:
            nom_ac_kw, dc_ac_ratio = 0.0, 0.0
            ac_note = "No feasible array panels (0 kW AC)."

        # Lowest month production & shortfall for this exact candidate array
        lowest_month_name = MONTH_NAMES[0]
        lowest_month_yield = float("inf")
        lowest_month_shortfall = 0.0
        monthly_gen_kwh: list[float] = []
        monthly_load_kwh: list[float] = []
        for idx_m, pt in enumerate(solar.monthly_breakdown):
            days = DAYS_PER_MONTH[idx_m]
            y_kwh = round(pt.poa_kwh_m2_day * derate * days * installed_dc_kwp * solar.performance_ratio, 2)
            l_kwh = pt.load_kwh if inp.bill_history else round(solar.daily_kwh * days, 2)
            monthly_gen_kwh.append(y_kwh)
            monthly_load_kwh.append(l_kwh)
            if y_kwh < lowest_month_yield:
                lowest_month_yield = y_kwh
                lowest_month_name = MONTH_NAMES[idx_m]
                lowest_month_shortfall = round(max(0.0, l_kwh - y_kwh), 1)
        if lowest_month_yield == float("inf"):
            lowest_month_yield = 0.0

        # Authoritative FR_05 cost evaluation with override_panel_count=feasible_panels
        cost_inp = CostEstimateInput(
            market_panel_id=inp.market_panel_id if watts == inp.panel_watt else None,
            city=inp.city,
            appliances=[],
            manual_monthly_kwh=inp.monthly_kwh,
            bill_history=inp.bill_history,
            sizing_target=inp.sizing_target,
            use_demo_fallback=False,
            performance_ratio=inp.performance_ratio,
            safety_margin=inp.safety_margin,
            panel_watt=watts,
            override_panel_count=feasible_panels,
            roof_area_sqft=inp.roof_area_sqft,
            roof_length_ft=inp.roof_length_ft,
            roof_width_ft=inp.roof_width_ft,
            roof_type=inp.roof_type,
            roof_orientation=inp.roof_orientation,
            roof_shading=inp.roof_shading,
            usable_area_ratio=inp.usable_area_ratio,
            panel_length_mm=inp.panel_length_mm if watts == inp.panel_watt else None,
            panel_width_mm=inp.panel_width_mm if watts == inp.panel_watt else None,
            provider=inp.provider,
            tariff_category=inp.tariff_category,
            billing_month=inp.billing_month,
            sanctioned_load_kw=inp.sanctioned_load_kw,
            protection_status=inp.protection_status,
            capex_mode=spec["capex_mode"],
            panel_tier=spec["panel_tier"],
            inverter_tier=spec["inverter_tier"],
            mounting_type=spec["mounting_type"],
            include_net_metering_fee=spec["include_net_metering_fee"],
            meter_connection_cost_pkr=spec["meter_connection_cost_pkr"],
            custom_capex_pkr=spec["custom_capex_pkr"],
            custom_capex_note=spec["custom_capex_note"],
            self_use_fraction=inp.self_use_fraction,
            self_use_denominator=denom,
            export_regime=export_regime,
            export_rate_pkr_per_kwh=inp.export_rate_pkr_per_kwh,
            export_regime_note=inp.export_regime_note,
            analysis_years=inp.analysis_years,
            degradation_rate_pct_per_year=inp.degradation_rate_pct_per_year,
            annual_om_pkr=inp.annual_om_pkr,
            inverter_replacement_year=inp.inverter_replacement_year,
            inverter_replacement_cost_pkr=inp.inverter_replacement_cost_pkr,
            tariff_escalation_pct_per_year=inp.tariff_escalation_pct_per_year,
        )

        try:
            cost_res = calculate_cost_estimate(cost_inp, allow_live_nasa=inner_allow_live, db=db)
            if shared_tariff_context is None:
                shared_tariff_context = cost_res.tariff_context
            if shared_export_disclosure is None:
                shared_export_disclosure = cost_res.export_policy_disclosure

            ann_cov = (
                round((cost_res.annual_generation_kwh / cost_res.annual_consumption_kwh) * 100.0, 1)
                if cost_res.annual_consumption_kwh > 0
                else 0.0
            )
            option_results.append(
                ComparisonOptionResult(
                    option_id=spec["option_id"],
                    label=spec["label"],
                    sizing_basis=spec["sizing_basis"],
                    requested_target_ac_kw=spec["requested_target_ac_kw"],
                    requested_panels=req_panels,
                    feasible_panels=cost_res.feasible_panels,
                    panel_watt=watts,
                    installed_dc_kwp=cost_res.installed_dc_kwp,
                    nominal_inverter_ac_kw=cost_res.nominal_inverter_ac_kw,
                    dc_ac_ratio=dc_ac_ratio,
                    ac_feasibility_note=ac_note,
                    roof_fit_status=roof_fit_status,
                    roof_fit_note=roof_fit_note,
                    exceeds_roof_limit=exceeds_roof,
                    capex_mode=cost_res.capex_mode,
                    panel_tier=cost_res.panel_tier,
                    panel_tier_label=cost_res.panel_tier_label,
                    inverter_tier=cost_res.inverter_tier,
                    inverter_tier_label=cost_res.inverter_tier_label,
                    mounting_type=cost_res.mounting_type,
                    mounting_label=cost_res.mounting_label,
                    include_net_metering_fee=cost_res.include_net_metering_fee,
                    capex_items=cost_res.capex_items,
                    total_capex_pkr=cost_res.total_capex_pkr,
                    cost_per_kwp_pkr=cost_res.cost_per_kwp_pkr,
                    cost_per_watt_pkr=cost_res.cost_per_watt_pkr,
                    annual_generation_kwh=cost_res.annual_generation_kwh,
                    monthly_avg_generation_kwh=round(cost_res.annual_generation_kwh / 12.0, 1),
                    annual_coverage_pct=ann_cov,
                    annual_self_use_kwh=cost_res.annual_self_use_kwh,
                    annual_import_kwh=cost_res.annual_import_kwh,
                    annual_export_kwh=cost_res.annual_export_kwh,
                    realized_self_use_of_generation_pct=cost_res.realized_self_use_of_generation_pct,
                    realized_self_use_of_consumption_pct=cost_res.realized_self_use_of_consumption_pct,
                    lowest_month_name=lowest_month_name,
                    lowest_month_yield_kwh=round(lowest_month_yield, 1),
                    lowest_month_shortfall_kwh=lowest_month_shortfall,
                    co2_impact=cost_res.co2_impact,
                    cost_metrics_available=True,
                    cost_unavailable_reason=None,
                    annual_bill_before_pkr=cost_res.annual_bill_before_pkr,
                    annual_bill_after_pkr=cost_res.annual_bill_after_pkr,
                    bill_reduction_pct=cost_res.bill_reduction_pct,
                    annual_avoided_bill_pkr=cost_res.annual_avoided_bill_pkr,
                    annual_export_credit_pkr=cost_res.annual_export_credit_pkr,
                    annual_om_pkr=cost_res.annual_om_pkr,
                    annual_net_savings_year1_pkr=cost_res.annual_net_savings_year1_pkr,
                    monthly_avg_net_savings_year1_pkr=cost_res.monthly_avg_net_savings_year1_pkr,
                    simple_payback_years=cost_res.simple_payback_years,
                    payback_status=cost_res.payback_status,
                    payback_label=cost_res.payback_label,
                    cumulative_payback_year=cost_res.cumulative_payback_year,
                    net_savings_10yr_pkr=cost_res.net_savings_10yr_pkr,
                    roi_10yr_pct=_compute_roi_pct(cost_res.net_savings_10yr_pkr, cost_res.total_capex_pkr),
                    gross_degraded_savings_lifecycle_pkr=cost_res.gross_degraded_savings_lifecycle_pkr,
                    total_om_lifecycle_pkr=cost_res.total_om_lifecycle_pkr,
                    total_replacements_lifecycle_pkr=cost_res.total_replacements_lifecycle_pkr,
                    net_savings_lifecycle_pkr=cost_res.net_savings_lifecycle_pkr,
                    lifecycle_roi_pct=_compute_roi_pct(cost_res.net_savings_lifecycle_pkr, cost_res.total_capex_pkr),
                    lifecycle_cashflow=cost_res.lifecycle_cashflow,
                )
            )
        except TariffUnsupportedError as exc:
            # Graceful production-only comparison + explicit unavailable tariff/savings/payback/ROI
            tariff_available = False
            tariff_unavailable_reason = str(exc)

            capex_items, total_capex_pkr, _, p_label, i_label, m_label = _build_capex_items(
                market_panel_id=inp.market_panel_id if watts == inp.panel_watt else None,
                capex_mode=spec["capex_mode"],
                installed_dc_kwp=installed_dc_kwp,
                feasible_panels=feasible_panels,
                panel_watt=watts,
                nominal_inverter_ac_kw=nom_ac_kw,
                panel_tier=spec["panel_tier"],
                inverter_tier=spec["inverter_tier"],
                mounting_type=spec["mounting_type"],
                include_net_metering_fee=spec["include_net_metering_fee"],
                meter_connection_cost_pkr=spec["meter_connection_cost_pkr"],
                custom_capex_pkr=spec["custom_capex_pkr"],
                custom_capex_note=spec["custom_capex_note"],
            )
            cost_per_kwp = round(total_capex_pkr / installed_dc_kwp, 2) if installed_dc_kwp > 0 else 0.0
            cost_per_w = round(total_capex_pkr / (installed_dc_kwp * 1000.0), 2) if installed_dc_kwp > 0 else 0.0

            ann_cons = round(sum(monthly_load_kwh), 2)
            ann_gen = round(sum(monthly_gen_kwh), 2)
            ann_self = 0.0
            ann_imp = 0.0
            ann_exp = 0.0
            for c_m, g_m in zip(monthly_load_kwh, monthly_gen_kwh):
                su, im, ex = _split_energy_flows(c_m, g_m, inp.self_use_fraction, denom)
                ann_self += su
                ann_imp += im
                ann_exp += ex
            ann_self = round(ann_self, 2)
            ann_imp = round(ann_imp, 2)
            ann_exp = round(ann_exp, 2)
            ann_cov = round((ann_gen / ann_cons) * 100.0, 1) if ann_cons > 0 else 0.0
            realized_gen = round((ann_self / ann_gen) * 100.0, 1) if ann_gen > 0 else 0.0
            realized_cons = round((ann_self / ann_cons) * 100.0, 1) if ann_cons > 0 else 0.0

            co2_res = calculate_co2(
                annual_generation_kwh=ann_gen,
                annual_load_kwh=ann_cons,
                is_roof_constrained=exceeds_roof,
            )

            option_results.append(
                ComparisonOptionResult(
                    option_id=spec["option_id"],
                    label=spec["label"],
                    sizing_basis=spec["sizing_basis"],
                    requested_target_ac_kw=spec["requested_target_ac_kw"],
                    requested_panels=req_panels,
                    feasible_panels=feasible_panels,
                    panel_watt=watts,
                    installed_dc_kwp=installed_dc_kwp,
                    nominal_inverter_ac_kw=nom_ac_kw,
                    dc_ac_ratio=dc_ac_ratio,
                    ac_feasibility_note=ac_note,
                    roof_fit_status=roof_fit_status,
                    roof_fit_note=roof_fit_note,
                    exceeds_roof_limit=exceeds_roof,
                    capex_mode=spec["capex_mode"],
                    panel_tier=spec["panel_tier"],
                    panel_tier_label=p_label,
                    inverter_tier=spec["inverter_tier"],
                    inverter_tier_label=i_label,
                    mounting_type=spec["mounting_type"],
                    mounting_label=m_label,
                    include_net_metering_fee=spec["include_net_metering_fee"],
                    capex_items=capex_items,
                    total_capex_pkr=total_capex_pkr,
                    cost_per_kwp_pkr=cost_per_kwp,
                    cost_per_watt_pkr=cost_per_w,
                    annual_generation_kwh=ann_gen,
                    monthly_avg_generation_kwh=round(ann_gen / 12.0, 1),
                    annual_coverage_pct=ann_cov,
                    annual_self_use_kwh=ann_self,
                    annual_import_kwh=ann_imp,
                    annual_export_kwh=ann_exp,
                    realized_self_use_of_generation_pct=realized_gen,
                    realized_self_use_of_consumption_pct=realized_cons,
                    lowest_month_name=lowest_month_name,
                    lowest_month_yield_kwh=round(lowest_month_yield, 1),
                    lowest_month_shortfall_kwh=lowest_month_shortfall,
                    co2_impact=co2_res,
                    cost_metrics_available=False,
                    cost_unavailable_reason=tariff_unavailable_reason,
                    payback_status="tariff_unavailable",
                    payback_label="Unavailable (unsupported tariff)",
                )
            )

    # 5. Identify objective highlights without inventing winners when metrics are unavailable or non-positive
    def unique_best(metric, *, lowest=False):
        candidates = [(getattr(option, metric), option.option_id) for option in option_results
                      if getattr(option, metric) is not None and getattr(option, metric) > 0]
        if not candidates:
            return None
        best = (min if lowest else max)(value for value, _ in candidates)
        winners = [option_id for value, option_id in candidates if value == best]
        return winners[0] if len(winners) == 1 else None

    highest_production_option_id = unique_best("annual_generation_kwh")
    best_lifecycle_net_option_id = unique_best("net_savings_lifecycle_pkr")
    fastest_payback_option_id = unique_best("simple_payback_years", lowest=True)

    roi_formula_note = (
        f"{inp.analysis_years}-year nominal lifecycle ROI (%) = "
        f"(Net Lifecycle Savings ÷ Total CapEx) × 100, where Net Lifecycle Savings = "
        f"Degraded Gross Utility Savings − Total CapEx − {inp.analysis_years}-yr O&M − Inverter Replacement "
        "(0% discount rate, identical to the authoritative Cost Estimate lifecycle service)."
    )

    assumptions = [
        f"Identical household load across all compared options: {inp.monthly_kwh:,.1f} kWh/month ({solar.annual_load_kwh:,.1f} kWh/yr, {solar.daily_kwh:.2f} kWh/day) in {solar.city} (NASA POWER {solar.irradiance_meta.parameter} = {solar.irradiance_meta.poa_optimal_annual:.2f} kWh/m²/day, effective PR = {effective_pr:.3f}).",
        f"Whole-panel planning ({', '.join(str(w) + ' W' for w in sorted({o.panel_watt for o in option_results}))} modules): each option separates installed PV DC capacity (kWp DC) from conceptual nominal inverter class (kW AC); electrical string/MPPT pairing is not verified.",
        f"Self-use conservation: {int(round(inp.self_use_fraction * 100))}% of monthly {denom}; export rate = Rs. {export_rate:.2f}/kWh ({export_regime}).",
        roi_formula_note,
    ]
    rf = solar.roof_feasibility
    if rf is None:
        assumptions.append(
            "Roof constraints were not supplied; actual roof fit, tilt row spacing, and shading obstructions are NOT inferred."
        )
    else:
        assumptions.append(
            f"Shared roof constraint: {rf.gross_area_sqft:g} ft² ({rf.roof_type}, GCR {rf.usable_area_ratio:.2f}). "
            + ", ".join(f"{w} W: at most {roof.max_panels_fit} panels" for w, roof in roof_by_watt.items())
        )

    disclaimers = [
        PRICE_BENCHMARK_NOTE,
        "Nominal AC inverter classes (kW AC) are conceptual planning labels only — verify module Voc/Vmp/Isc against inverter datasheets and obtain a licensed site survey before purchase.",
    ]
    if shared_export_disclosure:
        disclaimers.append(shared_export_disclosure)
    if not tariff_available and tariff_unavailable_reason:
        disclaimers.append(
            f"Tariff-dependent savings, payback, and ROI are unavailable for this selection: {tariff_unavailable_reason}"
        )

    return SystemComparisonResult(
        city=solar.city,
        monthly_kwh=round(float(inp.monthly_kwh), 2),
        annual_load_kwh=solar.annual_load_kwh,
        daily_kwh=solar.daily_kwh,
        panel_watt=inp.panel_watt,
        performance_ratio=solar.performance_ratio,
        effective_pr=effective_pr,
        irradiance_meta=solar.irradiance_meta,
        recommended_panels=solar.panel_count,
        required_dc_kwp=solar.required_dc_kwp,
        roof_evaluated=rf is not None,
        roof_feasibility=rf,
        provider=inp.provider,
        tariff_category=inp.tariff_category,
        billing_month=inp.billing_month,
        sanctioned_load_kw=inp.sanctioned_load_kw,
        protection_status=inp.protection_status,
        tariff_available=tariff_available,
        tariff_unavailable_reason=tariff_unavailable_reason,
        tariff_context=shared_tariff_context,
        provider_support_matrix=get_provider_support_matrix(),
        self_use_fraction=inp.self_use_fraction,
        self_use_denominator=denom,
        export_regime=export_regime,
        export_rate_pkr_per_kwh=export_rate,
        analysis_years=inp.analysis_years,
        roi_horizon_years=inp.analysis_years,
        roi_formula_note=roi_formula_note,
        price_benchmark_date=PRICE_BENCHMARK_DATE,
        options=option_results,
        best_lifecycle_net_option_id=best_lifecycle_net_option_id,
        fastest_payback_option_id=fastest_payback_option_id,
        highest_production_option_id=highest_production_option_id,
        assumptions=assumptions,
        disclaimers=disclaimers,
    )
