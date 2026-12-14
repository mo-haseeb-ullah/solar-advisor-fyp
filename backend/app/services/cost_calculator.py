# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — COST, SAVINGS & PAYBACK ENGINE (FR_05 / UC-07)
#
# Authoritative backend financial calculator that:
#   1. Reuses NASA POWER + FR_03/FR_04 roof-feasible monthly generation.
#   2. Reuses the verified official LESCO A-1(a) bill calculator
#      (S.R.O. 279(I)/2026 + S.R.O. 1501(I)/2026) for every month
#      before and after solar — preserving non-bypassable fixed charges
#      even at 0 kWh grid import and refusing to silently infer
#      Protected status or invoke legacy flat/block rates.
#   3. Enforces exact monthly energy conservation:
#        self_use + export == generation
#        self_use + import == consumption
#      with an explicit self-use denominator ('generation' or 'consumption').
#   4. Defaults to Rs. 0/kWh export revenue ('no_export_credit') rather
#      than treating April–June 2026 S.R.O. 1501 Para 23 accounting figures
#      (Rs. 8.13 / Rs. 25.32) as standing Nov 2026 rates; supports clearly
#      labeled user-entered export scenarios when explicitly provided.
#   5. Models transparent dated Q4 2026 itemized CapEx or user-supplied
#      CapEx, simple payback / no-payback, and 25-year lifecycle net
#      savings with explicit PV degradation, annual O&M, and inverter
#      replacement.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import math
from typing import Optional
from app.services.market_catalogue import has_current_panel_price, market_records

from app.schemas.calculator import (
    CapExLineItem,
    InstallationPriceInput,
    InstallationPriceResult,
    InstallationSettings,
    CostEstimateInput,
    CostEstimateResult,
    CostTariffContext,
    EMISummary,
    LifecycleYearPoint,
    MonthlyCostPoint,
    ProviderCoverageEntry,
)
from app.services.bill_calculator import (
    OFFICIAL_PROFILE_ID,
    TariffUnsupportedError,
    _load_tariff_config,
    calculate_bill,
)
from app.services.co2_calculator import calculate_co2
from app.services.nasa_power_service import DAYS_PER_MONTH, MONTH_NAMES
from app.services.solar_calculator import (
    _select_nominal_inverter_ac_kw,
    calculate_solar,
)

# Dated Q4 2026 Pakistan residential market benchmark assumptions (verified Nov 2026)
PRICE_BENCHMARK_DATE = "2026-11"
PRICE_BENCHMARK_NOTE = (
    "November 2026 planning prices. A site-specific installer quote can replace the itemized total."
)

PANEL_CATALOG: dict[str, dict] = {
    "economy": {
        "label": "Economy (Generic Tier-2/3)",
        "price_per_w": 38.0,
    },
    "standard": {
        "label": "Standard Tier-1 N-Type TOPCon (LONGi / JA / Jinko)",
        "price_per_w": 42.0,
    },
    "high-eff": {
        "label": "High-Efficiency Bifacial N-Type TOPCon",
        "price_per_w": 46.0,
    },
    "premium": {
        "label": "Premium Bankable Tier-1 (Canadian Solar / REC)",
        "price_per_w": 55.0,
    },
}

INVERTER_CATALOG: dict[str, dict] = {
    "local": {
        "label": "Local / Budget On-Grid (Inverex / Maxpower)",
        "price_per_ac_kw": 22_000.0,
    },
    "growatt": {
        "label": "Tier-1 On-Grid String (Growatt / Solis / GoodWe)",
        "price_per_ac_kw": 30_000.0,
    },
    "huawei": {
        "label": "Smart On-Grid Inverter (Huawei / Sungrow)",
        "price_per_ac_kw": 42_000.0,
    },
    "hybrid": {
        "label": "Tier-1 Hybrid Inverter (Battery-Ready, excl. batteries)",
        "price_per_ac_kw": 50_000.0,
    },
}

MOUNTING_CATALOG: dict[str, dict] = {
    "basic": {
        "label": "Basic Galvanized Steel (L2/L3)",
        "price_per_kwp": 10_000.0,
    },
    "anodized": {
        "label": "Standard panel supports with fitting",
        "price_per_kwp": 14_000.0,
    },
    "premium": {
        "label": "Heavy-duty steel supports with fitting (raised canopy allowance)",
        "price_per_kwp": 20_000.0,
    },
}

BOS_PER_KWP_PKR = 14_000.0       # DC/AC cables, breakers, SPD, conduit
EARTHING_FLAT_PKR = 18_000.0     # AC/DC earthing bores + lightning protection
LABOR_PER_KWP_PKR = 9_500.0      # Electrical installation and testing. Frame fitting is in mounting.
DEFAULT_ANNUAL_OM_PKR = 6_000.0  # Bi-weekly panel washing & routine inspection


def get_provider_support_matrix() -> list[ProviderCoverageEntry]:
    """Return documented 2026 provider verification status (checked 2026-11-26)."""
    return [
        ProviderCoverageEntry(
            provider="LESCO",
            name="Lahore Electric Supply Company (LESCO)",
            enabled=True,
            verified_scope=(
                "Verified for Residential Non-ToU A-1(a) (< 5 kW), billing months 2026-09 through 2026-11 "
                "(S.R.O. 46(I)/2026 dated 2026-01-13 + S.R.O. 279(I)/2026 dated 2026-02-12 + "
                "S.R.O. 1501(I)/2026 dated 2026-09-07; 17/17 boundaries verified against LESCO CalculateBill.asp)."
            ),
            source_urls=[
                "https://nepra.org.pk/tariff/Distribution%20LESCO.php",
                "https://nepra.org.pk/tariff/Tariff/Notifications/2026/02%20Feb/S.R.O.%20279(1)2026%20dated%2012-02-2026.pdf",
                "https://nepra.org.pk/tariff/Tariff/Notifications/2026/09%20Sep/SRO%201501(I)-2026%20Dated%2007-09-2026.pdf",
                "https://misreports.lesco.gov.pk:36247/Modules/BillCalcNew/BillCalc.asp",
            ],
            evidence_summary=(
                "Checked NEPRA LESCO portal on 2026-11-26: newest notifications through 2026-11-12 "
                "(S.R.O. 2100(I)/2026 ICP Industrial/Agri; S.R.O. 2094(I)/2026 Sep-2026 lagged FCA) "
                "show no Q3 CY 2026 QTA or residential base revision yet, so 2026-11 is the newest supported month."
            ),
        ),
        ProviderCoverageEntry(
            provider="IESCO",
            name="Islamabad Electric Supply Company (IESCO — Ex-WAPDA DISCO)",
            enabled=False,
            verified_scope="Not enabled — uniform S.R.O. 279(I)/2026 base slabs confirmed, but full bill tax/duty calculation unverified.",
            source_urls=[
                "https://iesco.com.pk/tariff-guide",
            ],
            evidence_summary=(
                "Checked iesco.com.pk/tariff-guide on 2026-11-26: publishes GoP uniform S.R.O. 279(I)/2026 "
                "residential A-1 variable & fixed charges, but offers no public synthetic bill estimator "
                "(only private reference-number lookup) and spans ICT, Punjab, and AJK Electricity Duty jurisdictions."
            ),
        ),
        ProviderCoverageEntry(
            provider="K-Electric",
            name="K-Electric Limited (KE — Karachi)",
            enabled=False,
            verified_scope="Not enabled — uniform S.R.O. 279(I)/2026 & Net Billing guidelines confirmed, but KE-specific taxes/MUCT/FCA unverified.",
            source_urls=[
                "https://ke.com.pk/tariff-structure/",
                "https://ke.com.pk/know-your-bill/",
                "https://ke.com.pk/new-connections/net-metering/",
            ],
            evidence_summary=(
                "Checked ke.com.pk on 2026-11-26: publishes S.R.O. 279(I)/2026, S.R.O. 251(I)/2026, "
                "S.R.O. 547(I)/2026, S.R.O. 1501(I)/2026, and KE Net Billing Guidelines (13 Apr 2026), "
                "but bills include separate KE monthly FCAs, Sindh Electricity Duty, and Karachi MUCT "
                "without a synthetic total-bill estimator cross-check."
            ),
        ),
    ]


def _compute_emi(total_capex_pkr: float, dp_pct: float, annual_rate_pct: float, months: int) -> EMISummary:
    down_payment = round(total_capex_pkr * (dp_pct / 100.0), 2)
    loan_amount = round(max(0.0, total_capex_pkr - down_payment), 2)
    r = (annual_rate_pct / 100.0) / 12.0
    if loan_amount <= 0:
        emi = 0.0
    elif r == 0:
        emi = loan_amount / months
    else:
        factor = math.pow(1.0 + r, months)
        emi = loan_amount * r * factor / (factor - 1.0)
    emi = round(emi, 2)
    total_payable = round(emi * months + down_payment, 2)
    total_interest = round(max(0.0, total_payable - total_capex_pkr), 2)
    return EMISummary(
        down_payment_pct=round(dp_pct, 2),
        down_payment_pkr=down_payment,
        loan_amount_pkr=loan_amount,
        annual_rate_pct=round(annual_rate_pct, 2),
        tenure_months=months,
        monthly_emi_pkr=emi,
        total_interest_pkr=total_interest,
        total_payable_pkr=total_payable,
    )


def _split_energy_flows(
    consumption_kwh: float,
    generation_kwh: float,
    self_use_fraction: float,
    self_use_denominator: str,
) -> tuple[float, float, float]:
    """
    Split monthly solar generation & household load with strict conservation:
      self_use + export == generation
      self_use + import == consumption
    """
    if generation_kwh <= 0.0 or consumption_kwh <= 0.0 or self_use_fraction <= 0.0:
        self_use = 0.0
    elif self_use_denominator == "generation":
        self_use = min(consumption_kwh, generation_kwh * self_use_fraction)
    else:  # "consumption"
        self_use = min(generation_kwh, consumption_kwh * self_use_fraction)

    self_use = round(max(0.0, min(self_use, generation_kwh, consumption_kwh)), 2)
    export_kwh = round(max(0.0, generation_kwh - self_use), 2)
    import_kwh = round(max(0.0, consumption_kwh - self_use), 2)
    return self_use, import_kwh, export_kwh


def _build_capex_items(
    *,
    capex_mode: str,
    installed_dc_kwp: float,
    feasible_panels: int,
    panel_watt: int,
    nominal_inverter_ac_kw: float,
    panel_tier: str,
    inverter_tier: str,
    mounting_type: str,
    include_net_metering_fee: bool,
    meter_connection_cost_pkr: Optional[float] = None,
    custom_capex_pkr: Optional[float],
    custom_capex_note: Optional[str],
    component_prices_pkr: Optional[dict[str, float]] = None,
    market_panel_id=None,
    market_battery=None,
) -> tuple[list[CapExLineItem], float, float, str, str, str]:
    """Return (items, total_capex, default_inverter_cost, panel_label, inverter_label, mounting_label)."""
    p_spec = PANEL_CATALOG[panel_tier]
    i_spec = INVERTER_CATALOG[inverter_tier]
    m_spec = MOUNTING_CATALOG[mounting_type]

    default_inv_cost = round(nominal_inverter_ac_kw * i_spec["price_per_ac_kw"], 2) if feasible_panels > 0 else 0.0

    if capex_mode == "user_supplied":
        if custom_capex_pkr is None:
            raise ValueError("custom_capex_pkr is required when capex_mode='user_supplied'.")
        total = round(float(custom_capex_pkr), 2)
        note = (custom_capex_note or "User-supplied turnkey installer quotation").strip()
        items = [
            CapExLineItem(
                key="user_supplied_capex",
                label=f"User-Supplied Turnkey CapEx ({note})",
                quantity_label=f"{feasible_panels} panels ({installed_dc_kwp:.3f} kWp DC)",
                unit_price_label="User quote",
                amount_pkr=total,
                category="user_quote",
            )
        ]
        return items, total, default_inv_cost, p_spec["label"], i_spec["label"], m_spec["label"]

    if feasible_panels == 0 or installed_dc_kwp <= 0:
        return [], 0.0, 0.0, p_spec["label"], i_spec["label"], m_spec["label"]

    panel_cost = round(installed_dc_kwp * 1000.0 * p_spec["price_per_w"], 2)
    inverter_cost = default_inv_cost
    mounting_cost = round(installed_dc_kwp * m_spec["price_per_kwp"], 2)
    bos_cost = round(installed_dc_kwp * BOS_PER_KWP_PKR, 2)
    earthing_cost = round(EARTHING_FLAT_PKR, 2)
    labor_cost = round(installed_dc_kwp * LABOR_PER_KWP_PKR, 2)
    if include_net_metering_fee and meter_connection_cost_pkr is None:
        raise ValueError("Enter the meter and connection amount from your utility notice.")

    items = [
        CapExLineItem(
            key="panels",
            label=f"Solar PV Modules — {p_spec['label']} ({panel_watt}W)",
            quantity_label=f"{feasible_panels} panels ({installed_dc_kwp:.3f} kWp)",
            unit_price_label=f"Rs. {p_spec['price_per_w']:.0f}/W",
            amount_pkr=panel_cost,
            category="panels",
        ),
        CapExLineItem(
            key="inverter",
            label=f"Inverter allowance — {i_spec['label']} ({nominal_inverter_ac_kw:g} kW AC)",
            quantity_label="1 unit",
            unit_price_label=f"Rs. {i_spec['price_per_ac_kw']:,.0f}/kW AC",
            amount_pkr=inverter_cost,
            category="inverter",
        ),
        CapExLineItem(
            key="mounting",
            label=f"Mounting Structure — {m_spec['label']}",
            quantity_label=f"{installed_dc_kwp:.3f} kWp",
            unit_price_label=f"Rs. {m_spec['price_per_kwp']:,.0f}/kWp",
            amount_pkr=mounting_cost,
            category="mounting_bos",
        ),
        CapExLineItem(
            key="bos",
            label="DC/AC Cabling, Breakers, SPD & Conduit (BOS)",
            quantity_label=f"{installed_dc_kwp:.3f} kWp",
            unit_price_label=f"Rs. {BOS_PER_KWP_PKR:,.0f}/kWp",
            amount_pkr=bos_cost,
            category="mounting_bos",
        ),
        CapExLineItem(
            key="earthing",
            label="AC/DC Earthing & Surge Protection",
            quantity_label="1 set",
            unit_price_label=f"Rs. {EARTHING_FLAT_PKR:,.0f} flat",
            amount_pkr=earthing_cost,
            category="install_misc",
        ),
        CapExLineItem(
            key="labor",
            label="Electrical installation and testing",
            quantity_label=f"{installed_dc_kwp:.3f} kWp",
            unit_price_label=f"Rs. {LABOR_PER_KWP_PKR:,.0f}/kWp",
            amount_pkr=labor_cost,
            category="install_misc",
        ),
    ]
    if market_panel_id:
        model = next((r for r in market_records("panels") if r["panel_id"] == market_panel_id), None)
        if model is None or int(model["rated_power_w"]) != panel_watt:
            raise ValueError("The selected market panel must match the plan wattage.")
        panel = items[0]
        panel.label = f"Panels — {model['brand']} {model['exact_model']}"
        if has_current_panel_price(model):
            unit_price = float(model["price_pkr_per_panel"])
            panel.amount_pkr = round(feasible_panels * unit_price, 2)
            panel.unit_price_label = f"Rs. {unit_price:,.0f} per panel ({model['local_price_source_name']}, {model['price_date']})"
        else:
            panel.unit_price_label += " (planning estimate, model quote required)"
    if market_battery:
        model = next((r for r in market_records("batteries") if r["battery_id"] == market_battery.battery_id), None)
        if model is None:
            raise ValueError("Unknown battery model.")
        unit_price = market_battery.user_unit_price_pkr
        if unit_price is None:
            if not model["hardware_price_pkr"]:
                raise ValueError("The selected battery needs a catalogue price or dealer quote.")
            unit_price = float(model["hardware_price_pkr"])
        price_basis = "dealer quote" if market_battery.user_unit_price_pkr is not None else model["price_date"]
        items.append(CapExLineItem(key="battery", category="battery",
            label=f"Battery hardware — {model['brand']} {model['exact_model']}",
            quantity_label=f"{market_battery.units} units",
            unit_price_label=f"Rs. {unit_price:,.0f} per unit ({price_basis})",
            amount_pkr=round(unit_price * market_battery.units, 2)))
        if market_battery.user_install_cost_pkr:
            items.append(CapExLineItem(key="battery_installation", category="battery",
                label="Battery installation and wiring", quantity_label="1 bank",
                unit_price_label="Dealer quote", amount_pkr=market_battery.user_install_cost_pkr))
    if include_net_metering_fee:
        items.append(
            CapExLineItem(
                key="net_metering_fee",
                label="Meter and connection charges supplied by homeowner",
                quantity_label="1 set",
                unit_price_label="Utility notice amount",
                amount_pkr=round(meter_connection_cost_pkr, 2),
                category="install_misc",
            )
        )

    for item in items:
        if component_prices_pkr and item.key in component_prices_pkr:
            item.amount_pkr = round(component_prices_pkr[item.key], 2)
            item.unit_price_label = "Your price" if item.amount_pkr else "Included elsewhere"
            if item.key == "inverter":
                item.label = f"Inverter — {nominal_inverter_ac_kw:g} kW AC"
                if item.amount_pkr:
                    inverter_cost = item.amount_pkr

    total = round(sum(it.amount_pkr for it in items), 2)
    return items, total, inverter_cost, p_spec["label"], i_spec["label"], m_spec["label"]


def _price_choices(inp: InstallationSettings) -> tuple[str, str, str, str]:
    capex_mode = (inp.capex_mode or "itemized").strip().lower()
    if capex_mode not in {"itemized", "user_supplied"}:
        raise ValueError("capex_mode must be 'itemized' or 'user_supplied'.")

    panel_tier = (inp.panel_tier or "standard").strip().lower()
    if panel_tier not in PANEL_CATALOG:
        raise ValueError(f"Unsupported panel_tier '{inp.panel_tier}'. Supported: {', '.join(PANEL_CATALOG.keys())}.")

    inverter_tier = (inp.inverter_tier or "growatt").strip().lower()
    if inverter_tier not in INVERTER_CATALOG:
        raise ValueError(f"Unsupported inverter_tier '{inp.inverter_tier}'. Supported: {', '.join(INVERTER_CATALOG.keys())}.")

    mounting_type = (inp.mounting_type or "anodized").strip().lower()
    if mounting_type not in MOUNTING_CATALOG:
        raise ValueError(f"Unsupported mounting_type '{inp.mounting_type}'. Supported: {', '.join(MOUNTING_CATALOG.keys())}.")

    return capex_mode, panel_tier, inverter_tier, mounting_type


def _price_array(inp, feasible_panels, nominal_inverter_ac_kw, capex_mode, panel_tier, inverter_tier, mounting_type):
    installed_dc_kwp = round(feasible_panels * inp.panel_watt / 1000, 3)
    return _build_capex_items(
        capex_mode=capex_mode,
        installed_dc_kwp=installed_dc_kwp,
        feasible_panels=feasible_panels,
        panel_watt=inp.panel_watt,
        nominal_inverter_ac_kw=nominal_inverter_ac_kw,
        panel_tier=panel_tier,
        inverter_tier=inverter_tier,
        mounting_type=mounting_type,
        include_net_metering_fee=inp.include_net_metering_fee,
        meter_connection_cost_pkr=inp.meter_connection_cost_pkr,
        custom_capex_pkr=inp.custom_capex_pkr,
        custom_capex_note=inp.custom_capex_note,
        component_prices_pkr=inp.component_prices_pkr,
        market_panel_id=inp.market_panel_id, market_battery=inp.market_battery,
    )


def installation_price(inp: InstallationPriceInput) -> InstallationPriceResult:
    dc_kwp = inp.panel_count * inp.panel_watt / 1000
    inverter_kw = _select_nominal_inverter_ac_kw(dc_kwp)[0] if inp.panel_count else 0
    items, total, *_ = _price_array(inp, inp.panel_count, inverter_kw, *_price_choices(inp))
    return InstallationPriceResult(
        nominal_inverter_ac_kw=inverter_kw,
        total_capex_pkr=total,
        capex_items=items,
        price_benchmark_date=PRICE_BENCHMARK_DATE,
        emi_summary=_compute_emi(total, inp.down_payment_pct, inp.loan_rate_pct, inp.loan_tenure_months),
    )


def calculate_cost_estimate(
    inp: CostEstimateInput,
    *,
    allow_live_nasa: Optional[bool] = None,
    db=None,
) -> CostEstimateResult:
    """
    Authoritative FR_05 / UC-07 cost, savings, payback, and lifecycle economics engine.
    """
    # 1. Validate explicit mode enums
    capex_mode, panel_tier, inverter_tier, mounting_type = _price_choices(inp)

    denom = (inp.self_use_denominator or "generation").strip().lower()
    if denom not in {"generation", "consumption"}:
        raise ValueError("self_use_denominator must be 'generation' or 'consumption'.")

    export_regime = (inp.export_regime or "no_export_credit").strip().lower()
    if export_regime not in {"no_export_credit", "user_entered_export_rate", "net_billing_2026"}:
        raise ValueError(
            "Choose a supported export credit method. "
            "Historical S.R.O. 1501 Para 23 accounting figures are not assumed as standing export rates."
        )

    if export_regime == "no_export_credit":
        export_rate = 0.0
        export_disclosure = (
            "No assumed export revenue (Rs. 0.00/kWh). Under NEPRA (Prosumer) Regulations, 2026 "
            "(S.R.O. 251(I)/2026 dated 2026-02-09; grandfathering amendment S.R.O. 547(I)/2026 dated 2026-04-02), "
            "export buyback depends on verified agreement date and prevailing notified NAEPP; "
            "April–June 2026 S.R.O. 1501(I)/2026 Para 23 accounting figures (Rs. 8.13 / Rs. 25.32) "
            "are NOT assumed as standing Nov 2026 export rates."
        )
    elif export_regime == "net_billing_2026":
        if inp.provider != "LESCO" or inp.billing_month not in {"2026-09", "2026-10", "2026-11"}:
            raise ValueError("Automatic export credit covers LESCO net billing for September–November 2026.")
        if inp.export_rate_pkr_per_kwh is not None:
            raise ValueError("Choose the agreement-rate option to enter a different export price.")
        # Regulation 14 values exports at NAEPP. CY 2026 power purchase price decision, para. 36.
        rate = _load_tariff_config().get("export_rates_pkr_per_kwh", {}).get(export_regime)
        if type(rate) not in (int, float) or not math.isfinite(rate) or rate < 0:
            raise ValueError("A valid 2026 net-billing export rate must be configured.")
        export_rate = round(float(rate), 4)
        rate_label = f"{export_rate:.4f}".rstrip("0").rstrip(".")
        export_disclosure = (
            "New 2026 net-billing agreement. CY 2026 national average energy purchase price "
            f"of Rs. {rate_label} per unit, under NEPRA Prosumer Regulation 14. "
            "Later years use the same export rate as a planning assumption."
        )
    else:
        if inp.export_rate_pkr_per_kwh is None:
            raise ValueError(
                "export_rate_pkr_per_kwh is required when export_regime='user_entered_export_rate'."
            )
        export_rate = round(float(inp.export_rate_pkr_per_kwh), 4)
        note_suffix = f" ({inp.export_regime_note.strip()})" if inp.export_regime_note else ""
        export_disclosure = (
            f"User-entered export scenario: Rs. {export_rate:.2f}/kWh{note_suffix}. "
            "This is a user-supplied scenario assumption — NOT a verified standing November 2026 "
            "NEPRA/DISCO export buyback tariff. Confirm your agreement regime and effective date with your DISCO."
        )

    # 2. Reuse authoritative FR_10 + FR_03 + FR_04 physics & roof-feasible generation
    solar = calculate_solar(
        city=inp.city,
        appliances=inp.appliances,
        manual_monthly_kwh=inp.manual_monthly_kwh,
        bill_history=inp.bill_history,
        sizing_target=inp.sizing_target,
        performance_ratio=inp.performance_ratio,
        safety_margin=inp.safety_margin,
        panel_watt=inp.panel_watt,
        use_demo_fallback=inp.use_demo_fallback,
        allow_live_nasa=allow_live_nasa,
        roof_area_sqft=inp.roof_area_sqft,
        roof_length_ft=inp.roof_length_ft,
        roof_width_ft=inp.roof_width_ft,
        roof_type=inp.roof_type,
        roof_orientation=inp.roof_orientation,
        roof_shading=inp.roof_shading,
        usable_area_ratio=inp.usable_area_ratio,
        panel_length_mm=inp.panel_length_mm,
        panel_width_mm=inp.panel_width_mm,
    )

    rf = solar.roof_feasibility
    if rf is not None:
        base_panels = rf.feasible_panels
        effective_pr = rf.effective_pr
        base_monthly = rf.feasible_monthly_breakdown
        is_roof_constrained = rf.is_roof_constrained
    else:
        base_panels = solar.panel_count
        effective_pr = solar.performance_ratio
        base_monthly = solar.monthly_breakdown
        is_roof_constrained = False

    # Optional explicit panel count override (still honors roof maximum if roof inputs given)
    if inp.override_panel_count is not None:
        requested_panels = int(inp.override_panel_count)
        if rf is not None and requested_panels > rf.max_panels_fit:
            raise ValueError(
                f"Requested {requested_panels} panels exceeds roof-feasible maximum of {rf.max_panels_fit} panels "
                f"on {rf.gross_area_sqft:g} ft² ({rf.roof_type} roof, GCR {rf.usable_area_ratio:.2f})."
            )
        feasible_panels = requested_panels
        installed_dc_kwp = round((feasible_panels * inp.panel_watt) / 1000.0, 3)
        # Re-scale monthly yields cleanly from the exact same POA & effective PR
        if rf is not None:
            derate = rf.roof_derating_factor
            base_pr = solar.performance_ratio
        else:
            derate = 1.0
            base_pr = solar.performance_ratio
        # Derive exact monthly yields using solar.monthly_breakdown POA (which is optimal reference)
        monthly_gen_kwh: list[float] = []
        monthly_load_kwh: list[float] = []
        for idx, pt in enumerate(solar.monthly_breakdown):
            days = DAYS_PER_MONTH[idx]
            y_kwh = round(pt.poa_kwh_m2_day * derate * days * installed_dc_kwp * base_pr, 2)
            l_kwh = pt.load_kwh if inp.bill_history else round(solar.daily_kwh * days, 2)
            monthly_gen_kwh.append(y_kwh)
            monthly_load_kwh.append(l_kwh)
    else:
        feasible_panels = base_panels
        installed_dc_kwp = round((feasible_panels * inp.panel_watt) / 1000.0, 3)
        monthly_gen_kwh = [round(pt.yield_kwh, 2) for pt in base_monthly]
        monthly_load_kwh = [round(pt.load_kwh, 2) for pt in base_monthly]

    if feasible_panels > 0:
        nominal_inverter_ac_kw, _, _ = _select_nominal_inverter_ac_kw(installed_dc_kwp)
    else:
        nominal_inverter_ac_kw = 0.0

    # 3. Validate official tariff coverage & resolve protection status (NEVER silently guess or fall back to legacy!)
    # Check provider, category, billing_month, load, and baseline protection via the authoritative bill_calculator
    norm_prot_req = (inp.protection_status or "unknown").strip().lower()
    if norm_prot_req not in {"unknown", "unprotected", "protected", "lifeline"}:
        raise TariffUnsupportedError(
            f"Invalid protection_status '{inp.protection_status}'. Expected 'unknown', 'unprotected', 'protected', or 'lifeline'."
        )

    # Probe month 0 & min/max pre-solar consumption through official bill_calculator first
    # so unsupported provider / category / billing_month / >=5kW / lifeline / non-inferred <=200 kWh
    # all raise the exact authoritative TariffUnsupportedError!
    from app.services.tariff_service import resolve_lesco_schedule

    min_pre_kwh = min(monthly_load_kwh)
    max_pre_kwh = max(monthly_load_kwh)

    # Validate provider/category/month/load and protection rules on both extremes
    probe_min = calculate_bill(
        units=min_pre_kwh,
        tariff_profile=OFFICIAL_PROFILE_ID,
        provider=inp.provider,
        tariff_category=inp.tariff_category,
        billing_month=inp.billing_month,
        sanctioned_load_kw=inp.sanctioned_load_kw,
        protection_status=norm_prot_req,
        db=db,
    )
    # Resolve once for this cost calculation so all 12x25 monthly calls are fast & consistent
    resolved_sched_tuple = resolve_lesco_schedule(inp.billing_month, db=db)

    if max_pre_kwh != min_pre_kwh:
        calculate_bill(
            units=max_pre_kwh,
            tariff_profile=OFFICIAL_PROFILE_ID,
            provider=inp.provider,
            tariff_category=inp.tariff_category,
            billing_month=inp.billing_month,
            sanctioned_load_kw=inp.sanctioned_load_kw,
            protection_status=norm_prot_req,
            schedule_override=resolved_sched_tuple,
        )

    # After validation succeeds:
    # - If user requested 'protected', every pre-solar month <= 200 kWh, so after-solar imports (<= pre) are also 'protected'.
    # - If user requested 'unprotected' OR 'unknown' (which passed only because every pre-solar month > 200 kWh),
    #   apply 'unprotected' to BOTH before and after solar (never assume instant 6-month Protected status after solar!).
    applied_prot = "protected" if norm_prot_req == "protected" else "unprotected"

    # 4. Compute CapEx (itemized or user-supplied)
    capex_items, total_capex_pkr, default_inv_cost, panel_label, inverter_label, mounting_label = _price_array(
        inp, feasible_panels, nominal_inverter_ac_kw, capex_mode, panel_tier, inverter_tier, mounting_type
    )
    cost_per_kwp = round(total_capex_pkr / installed_dc_kwp, 2) if installed_dc_kwp > 0 else 0.0
    cost_per_w = round(total_capex_pkr / (installed_dc_kwp * 1000.0), 2) if installed_dc_kwp > 0 else 0.0

    # 5. Monthly Year-1 energy flows & before/after official bills
    monthly_rows: list[MonthlyCostPoint] = []
    for idx in range(12):
        cons = monthly_load_kwh[idx]
        gen = monthly_gen_kwh[idx]
        self_use, imp, exp = _split_energy_flows(cons, gen, inp.self_use_fraction, denom)

        b_before = calculate_bill(
            units=cons,
            tariff_profile=OFFICIAL_PROFILE_ID,
            provider=inp.provider,
            tariff_category=inp.tariff_category,
            billing_month=inp.billing_month,
            sanctioned_load_kw=inp.sanctioned_load_kw,
            protection_status=applied_prot,
            schedule_override=resolved_sched_tuple,
        )
        b_after = calculate_bill(
            units=imp,
            tariff_profile=OFFICIAL_PROFILE_ID,
            provider=inp.provider,
            tariff_category=inp.tariff_category,
            billing_month=inp.billing_month,
            sanctioned_load_kw=inp.sanctioned_load_kw,
            protection_status=applied_prot,
            schedule_override=resolved_sched_tuple,
        )
        avoided = round(b_before.total_bill - b_after.total_bill, 2)
        exp_credit = round(exp * export_rate, 2)
        tot_util_sav = round(avoided + exp_credit, 2)

        monthly_rows.append(
            MonthlyCostPoint(
                month=MONTH_NAMES[idx],
                days=DAYS_PER_MONTH[idx],
                consumption_kwh=cons,
                generation_kwh=gen,
                self_use_kwh=self_use,
                import_kwh=imp,
                export_kwh=exp,
                bill_before_pkr=b_before.total_bill,
                fixed_charge_before_pkr=b_before.fixed_charge,
                slab_before=b_before.slab.label,
                bill_after_pkr=b_after.total_bill,
                fixed_charge_after_pkr=b_after.fixed_charge,
                slab_after=b_after.slab.label,
                avoided_bill_pkr=avoided,
                export_credit_pkr=exp_credit,
                total_utility_savings_pkr=tot_util_sav,
            )
        )

    ann_cons = round(sum(r.consumption_kwh for r in monthly_rows), 2)
    ann_gen = round(sum(r.generation_kwh for r in monthly_rows), 2)
    ann_self = round(sum(r.self_use_kwh for r in monthly_rows), 2)
    ann_imp = round(sum(r.import_kwh for r in monthly_rows), 2)
    ann_exp = round(sum(r.export_kwh for r in monthly_rows), 2)

    ann_bill_before = round(sum(r.bill_before_pkr for r in monthly_rows), 2)
    ann_bill_after = round(sum(r.bill_after_pkr for r in monthly_rows), 2)
    ann_fixed_before = round(sum(r.fixed_charge_before_pkr for r in monthly_rows), 2)
    ann_fixed_after = round(sum(r.fixed_charge_after_pkr for r in monthly_rows), 2)
    ann_avoided = round(sum(r.avoided_bill_pkr for r in monthly_rows), 2)
    ann_exp_credit = round(sum(r.export_credit_pkr for r in monthly_rows), 2)
    ann_gross_sav = round(ann_avoided + ann_exp_credit, 2)

    annual_om_pkr = (
        0.0
        if feasible_panels == 0
        else (round(float(inp.annual_om_pkr), 2) if inp.annual_om_pkr is not None else DEFAULT_ANNUAL_OM_PKR)
    )
    ann_net_sav_yr1 = round(ann_gross_sav - annual_om_pkr, 2)
    monthly_avg_net_sav_yr1 = round(ann_net_sav_yr1 / 12.0, 2)
    bill_reduction_pct = (
        round((ann_avoided / ann_bill_before) * 100.0, 1) if ann_bill_before > 0 else 0.0
    )

    realized_of_gen_pct = round((ann_self / ann_gen) * 100.0, 1) if ann_gen > 0 else 0.0
    realized_of_cons_pct = round((ann_self / ann_cons) * 100.0, 1) if ann_cons > 0 else 0.0

    # Simple payback (explicit no-payback handling)
    if total_capex_pkr <= 0:
        if ann_net_sav_yr1 <= 0:
            simple_payback_years = None
            payback_status = "no_payback"
            payback_label = "No payback (0 feasible generation / non-positive savings)"
        else:
            simple_payback_years = 0.0
            payback_status = "no_system_cost"
            payback_label = "Rs. 0 CapEx entered"
    elif ann_net_sav_yr1 <= 0:
        simple_payback_years = None
        payback_status = "no_payback"
        payback_label = "No payback (Year-1 net savings <= Rs. 0/yr)"
    else:
        simple_payback_years = round(total_capex_pkr / ann_net_sav_yr1, 2)
        if simple_payback_years > inp.analysis_years:
            payback_status = "exceeds_analysis_horizon"
            payback_label = f"{simple_payback_years:.2f} years (exceeds {inp.analysis_years}-yr horizon)"
        else:
            payback_status = "finite"
            payback_label = f"{simple_payback_years:.2f} years"

    # 6. Year-by-year lifecycle net savings (degradation + O&M + inverter replacement)
    deg_rate = inp.degradation_rate_pct_per_year / 100.0
    esc_rate = inp.tariff_escalation_pct_per_year / 100.0
    inv_repl_year = inp.inverter_replacement_year if feasible_panels > 0 else 0
    inv_repl_cost = (
        round(float(inp.inverter_replacement_cost_pkr), 2)
        if inp.inverter_replacement_cost_pkr is not None
        else (default_inv_cost if inv_repl_year > 0 else 0.0)
    )

    lifecycle_rows: list[LifecycleYearPoint] = []
    cum_net = -total_capex_pkr
    cum_payback_year: Optional[int] = None
    gross_10yr = 0.0
    net_10yr = -total_capex_pkr
    gross_life = 0.0
    total_om_life = 0.0
    total_repl_life = 0.0

    for y in range(1, inp.analysis_years + 1):
        deg_factor = math.pow(1.0 - deg_rate, y - 1)
        tariff_factor = math.pow(1.0 + esc_rate, y - 1)
        y_gen = 0.0
        y_avoided = 0.0
        y_exp_credit = 0.0

        for idx in range(12):
            cons = monthly_load_kwh[idx]
            gen_y = round(monthly_gen_kwh[idx] * deg_factor, 2)
            y_gen += gen_y
            if y == 1:
                # Exact match to Year-1 monthly table
                avoided_m = monthly_rows[idx].avoided_bill_pkr
                exp_m = monthly_rows[idx].export_credit_pkr
            else:
                _, imp_y, exp_y = _split_energy_flows(cons, gen_y, inp.self_use_fraction, denom)
                b_after_y = calculate_bill(
                    units=imp_y,
                    tariff_profile=OFFICIAL_PROFILE_ID,
                    provider=inp.provider,
                    tariff_category=inp.tariff_category,
                    billing_month=inp.billing_month,
                    sanctioned_load_kw=inp.sanctioned_load_kw,
                    protection_status=applied_prot,
                    schedule_override=resolved_sched_tuple,
                )
                avoided_m = round((monthly_rows[idx].bill_before_pkr - b_after_y.total_bill) * tariff_factor, 2)
                exp_m = round(exp_y * export_rate * tariff_factor, 2)
            y_avoided += avoided_m
            y_exp_credit += exp_m

        y_gen = round(y_gen, 2)
        y_avoided = round(y_avoided, 2)
        y_exp_credit = round(y_exp_credit, 2)
        y_om = round(annual_om_pkr, 2)
        y_repl = round(inv_repl_cost, 2) if (inv_repl_year > 0 and y == inv_repl_year) else 0.0
        y_net_cf = round(y_avoided + y_exp_credit - y_om - y_repl, 2)
        cum_net = round(cum_net + y_net_cf, 2)

        if cum_payback_year is None and total_capex_pkr > 0 and cum_net >= 0:
            cum_payback_year = y

        gross_life = round(gross_life + y_avoided + y_exp_credit, 2)
        total_om_life = round(total_om_life + y_om, 2)
        total_repl_life = round(total_repl_life + y_repl, 2)
        if y <= 10:
            gross_10yr = round(gross_10yr + y_avoided + y_exp_credit, 2)
            net_10yr = cum_net

        lifecycle_rows.append(
            LifecycleYearPoint(
                year=y,
                degradation_factor=round(deg_factor, 4),
                tariff_factor=round(tariff_factor, 4),
                generation_kwh=y_gen,
                avoided_bill_pkr=y_avoided,
                export_credit_pkr=y_exp_credit,
                om_cost_pkr=y_om,
                replacement_cost_pkr=y_repl,
                net_cashflow_pkr=y_net_cf,
                cumulative_net_pkr=cum_net,
            )
        )

    # 7. Reuse authoritative FR_08 CO2 calculation on the same feasible annual generation
    co2_impact = calculate_co2(
        annual_generation_kwh=ann_gen,
        annual_load_kwh=ann_cons,
        is_roof_constrained=is_roof_constrained,
    )

    # 8. EMI summary
    emi_summary = _compute_emi(
        total_capex_pkr=total_capex_pkr,
        dp_pct=inp.down_payment_pct,
        annual_rate_pct=inp.loan_rate_pct,
        months=inp.loan_tenure_months,
    )

    # 9. Build transparent tariff context & disclosures from the shared resolver
    sched, res_meta = resolved_sched_tuple
    is_operator_supplied = res_meta.get("source_origin") == "operator_supplied"
    if is_operator_supplied:
        source_dates = [
            f"Operator-Supplied Tariff Version '{res_meta.get('version_code')}' — "
            f"Effective {sched['effective_from']} to {sched['effective_to']} "
            f"(Source: {res_meta.get('source_reference')}; activated by {res_meta.get('activated_by_email') or 'operator'})",
        ]
        eff_dates_str = (
            f"Operator-supplied schedule '{res_meta.get('version_code')}' effective "
            f"{sched['effective_from']} through {sched['effective_to']} "
            f"(selected billing month: {inp.billing_month}; not the bundled GoP baseline)."
        )
        coverage_str = (
            f"LESCO Residential Non-ToU A-1(a) (< 5 kW) — Operator-Supplied version "
            f"'{res_meta.get('version_code')}' covering {sched['supported_billing_months'][0]} "
            f"through {sched['supported_billing_months'][-1]}."
        )
    else:
        source_dates = [
            "GoP S.R.O. 46(I)/2026 — Source Date: 2026-01-13 (Annex-V definitions, effective 2026-01-01)",
            "GoP S.R.O. 279(I)/2026 — Source Date: 2026-02-12 (Active A-1(a) variable & fixed charges, effective 2026-02-12)",
            "NEPRA S.R.O. 1501(I)/2026 — Source Date: 2026-09-07 (2nd Qtr CY 2026 QTA Rs. 0.5194/kWh, effective 2026-09-01 to 2026-11-30)",
        ]
        eff_dates_str = (
            f"Base schedule effective {sched['base_tariff_effective_from']}; "
            f"verified QTA effective {sched['effective_from']} through {sched['effective_to']} "
            f"(selected billing month: {inp.billing_month})."
        )
        coverage_str = (
            f"LESCO Residential Non-ToU A-1(a) (< 5 kW) for billing months "
            f"{sched['supported_billing_months'][0]} through {sched['supported_billing_months'][-1]}."
        )

    tariff_context = CostTariffContext(
        provider=sched["provider"],
        provider_name=sched["provider_name"],
        tariff_category=f"{sched['category_code']} ({'Protected' if applied_prot == 'protected' else 'Un-Protected'}, {inp.sanctioned_load_kw:g} kW)",
        billing_month=inp.billing_month,
        sanctioned_load_kw=inp.sanctioned_load_kw,
        protection_status_requested=norm_prot_req,
        protection_status_applied=applied_prot,
        tariff_version_code=res_meta.get("version_code"),
        tariff_source_origin=res_meta.get("source_origin", "bundled_official"),
        activated_by=res_meta.get("activated_by_email"),
        activated_at=res_meta.get("activated_at"),
        official_source_dates=source_dates,
        effective_dates=eff_dates_str,
        verified_coverage=coverage_str,
        annual_projection_note=(
            f"Single {'operator-supplied' if is_operator_supplied else 'verified'} tariff month ({inp.billing_month}) projected transparently across 12 months "
            f"with {inp.tariff_escalation_pct_per_year:.1f}%/yr assumed escalation. Future QTA cycles, "
            "lagged monthly FCA notifications (2-month lag), and GoP tariff revisions are NOT forecast."
        ),
        source_urls=list(sched["source_urls"]),
        provider_support_matrix=get_provider_support_matrix(),
    )

    if denom == "generation":
        self_use_formula = (
            f"self_use_kwh[m] = min(consumption_kwh[m], generation_kwh[m] × {inp.self_use_fraction:.2f}) "
            "[denominator = monthly solar generation]; export_kwh = generation - self_use; import_kwh = consumption - self_use."
        )
    else:
        self_use_formula = (
            f"self_use_kwh[m] = min(generation_kwh[m], consumption_kwh[m] × {inp.self_use_fraction:.2f}) "
            "[denominator = monthly household consumption]; export_kwh = generation - self_use; import_kwh = consumption - self_use."
        )

    assumptions = [
        f"Generation basis: {'Roof-constrained feasible array' if is_roof_constrained else 'Site solar array'} — {feasible_panels} × {inp.panel_watt}W = {installed_dc_kwp:.3f} kWp DC (nominal {nominal_inverter_ac_kw:g} kW AC inverter), effective PR {effective_pr:.3f}, annual yield {ann_gen:,.1f} kWh/yr.",
        f"Self-use conservation: {self_use_formula}",
        f"Non-bypassable fixed charges preserved: S.R.O. 279(I)/2026 sanctioned-load fixed charges ({inp.sanctioned_load_kw:g} kW) + 18% GST remain payable every month even at 0 kWh grid import (before: Rs. {ann_fixed_before:,.0f}/yr pre-tax; after: Rs. {ann_fixed_after:,.0f}/yr pre-tax).",
        f"Lifecycle model: {inp.analysis_years}-year nominal PKR horizon (0% discount rate), {inp.degradation_rate_pct_per_year:.2f}%/yr PV degradation, Rs. {annual_om_pkr:,.0f}/yr O&M, inverter replacement at Year {inv_repl_year if inv_repl_year > 0 else 'None'} (Rs. {inv_repl_cost:,.0f}), {inp.tariff_escalation_pct_per_year:.1f}%/yr tariff escalation.",
    ]
    if applied_prot == "protected":
        assumptions.append(
            "Protected mode note: LESCO Protected bills omit unverified Protected FC-Surcharge (verified official subtotal per S.R.O. 279(I)/2026)."
        )
    elif norm_prot_req == "unknown":
        assumptions.append(
            "Protection status note: Pre-solar load exceeds 200 kWh/month (unambiguously Un-Protected); after-solar months <= 200 kWh remain billed as Un-Protected because Protected status requires 6 consecutive qualifying months and is not inferred."
        )

    disclaimers = [
        PRICE_BENCHMARK_NOTE,
        export_disclosure,
        "Nominal PKR cashflow excludes time-value-of-money discounting (NPV/KIBOR), Section 235 Non-Filer income tax (7.5% on bills >= Rs. 25,000), lagged monthly FCA, and future NEPRA tariff revisions.",
    ]

    return CostEstimateResult(
        city=solar.city,
        load_source=solar.load_source,
        is_demo_fallback=solar.is_demo_fallback,
        irradiance_meta=solar.irradiance_meta,
        panel_watt=inp.panel_watt,
        required_panels=solar.panel_count,
        feasible_panels=feasible_panels,
        installed_dc_kwp=installed_dc_kwp,
        nominal_inverter_ac_kw=nominal_inverter_ac_kw,
        is_roof_constrained=is_roof_constrained,
        effective_pr=effective_pr,
        roof_feasibility=rf,
        co2_impact=co2_impact,
        capex_mode=capex_mode,
        price_benchmark_date=PRICE_BENCHMARK_DATE,
        price_benchmark_note=PRICE_BENCHMARK_NOTE,
        panel_tier=panel_tier,
        panel_tier_label=panel_label,
        inverter_tier=inverter_tier,
        inverter_tier_label=inverter_label,
        mounting_type=mounting_type,
        mounting_label=mounting_label,
        include_net_metering_fee=inp.include_net_metering_fee,
        capex_items=capex_items,
        total_capex_pkr=total_capex_pkr,
        cost_per_kwp_pkr=cost_per_kwp,
        cost_per_watt_pkr=cost_per_w,
        tariff_context=tariff_context,
        self_use_fraction=inp.self_use_fraction,
        self_use_denominator=denom,
        self_use_formula=self_use_formula,
        realized_self_use_of_generation_pct=realized_of_gen_pct,
        realized_self_use_of_consumption_pct=realized_of_cons_pct,
        export_regime=export_regime,
        export_rate_pkr_per_kwh=export_rate,
        export_policy_disclosure=export_disclosure,
        monthly=monthly_rows,
        annual_consumption_kwh=ann_cons,
        annual_generation_kwh=ann_gen,
        annual_self_use_kwh=ann_self,
        annual_import_kwh=ann_imp,
        annual_export_kwh=ann_exp,
        annual_bill_before_pkr=ann_bill_before,
        annual_bill_after_pkr=ann_bill_after,
        annual_fixed_charges_before_pkr=ann_fixed_before,
        annual_fixed_charges_after_pkr=ann_fixed_after,
        annual_avoided_bill_pkr=ann_avoided,
        annual_export_credit_pkr=ann_exp_credit,
        annual_gross_savings_pkr=ann_gross_sav,
        annual_om_pkr=annual_om_pkr,
        annual_net_savings_year1_pkr=ann_net_sav_yr1,
        monthly_avg_net_savings_year1_pkr=monthly_avg_net_sav_yr1,
        bill_reduction_pct=bill_reduction_pct,
        simple_payback_years=simple_payback_years,
        payback_status=payback_status,
        payback_label=payback_label,
        analysis_years=inp.analysis_years,
        degradation_rate_pct_per_year=inp.degradation_rate_pct_per_year,
        tariff_escalation_pct_per_year=inp.tariff_escalation_pct_per_year,
        inverter_replacement_year=inv_repl_year,
        inverter_replacement_cost_pkr=inv_repl_cost,
        gross_degraded_savings_10yr_pkr=gross_10yr,
        net_savings_10yr_pkr=round(net_10yr, 2),
        gross_degraded_savings_lifecycle_pkr=gross_life,
        total_om_lifecycle_pkr=total_om_life,
        total_replacements_lifecycle_pkr=total_repl_life,
        net_savings_lifecycle_pkr=cum_net,
        cumulative_payback_year=cum_payback_year,
        lifecycle_cashflow=lifecycle_rows,
        emi_summary=emi_summary,
        assumptions=assumptions,
        disclaimers=disclaimers,
    )
