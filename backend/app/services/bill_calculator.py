# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — NEPRA / LESCO BILL CALCULATOR (FR_01 / UC-05)
#
# Single source of truth: loads official notified LESCO A-1(a)
# schedule and legacy compatibility slabs from
# backend/app/data/tariff_slabs.json.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import json
import math
from decimal import Decimal, ROUND_HALF_UP
from functools import lru_cache
from pathlib import Path
from typing import Optional

from app.schemas.calculator import (
    ActualBillComparison,
    BillBreakdown,
    BillLineItem,
    ResidentialBaseInput,
    ResidentialBaseResult,
    SlabInfo,
    TariffMetadata,
)

_TARIFF_FILE = Path(__file__).parent.parent / "data" / "tariff_slabs.json"

OFFICIAL_PROFILE_ID = "lesco_a1a_sro279_2026"
OFFICIAL_TOU_PROFILE_ID = "lesco_a1b_tou_sro279_2026"
LEGACY_PROFILE_ID = "legacy_block_estimate"

_SUPPORTED_A1A_CODES = {"A-1A", "A-1(A)", "A1A", "A1(01)", "A-1A(01)"}
_SUPPORTED_A1B_CODES = {"A-1B", "A-1(B)", "A1B", "A1(03)", "A-1B(03)"}


class TariffUnsupportedError(ValueError):
    """Raised when provider, category, load, protection history, or billing period is unsupported."""


@lru_cache(maxsize=1)
def _load_tariff_config() -> dict:
    """Load tariff_slabs.json once (UTF-8) as the single source of truth."""
    return json.loads(_TARIFF_FILE.read_text(encoding="utf-8"))


def legacy_fca_rate() -> float:
    rate = _load_tariff_config()["additional_charges"].get("fuel_cost_adjustment_per_kwh")
    if type(rate) not in (float, int) or not math.isfinite(rate):
        raise ValueError("Configure a finite legacy fuel adjustment rate.")
    return float(rate)


# Backwards-compatible export derived from tariff_slabs.json (imported by netmeter_service.py)
SLABS: list[dict] = [
    {
        "id":           s["id"],
        "label":        s["label"],
        "min":          s["min_units"],
        "max":          s["max_units"],
        "rate":         float(s["rate_per_kwh"]),
        "min_units":    s["min_units"],
        "max_units":    s["max_units"],
        "rate_per_kwh": float(s["rate_per_kwh"]),
    }
    for s in _load_tariff_config()["energy_slabs"]
]


def _round_paisa(val: float | Decimal) -> float:
    return float(Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _round_rupee(val: float | Decimal) -> float:
    return float(Decimal(str(val)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _get_slab(units: float, slabs: list[dict]) -> dict:
    """Pick the first slab whose max_units covers `units` (None = no upper limit)."""
    for slab in slabs:
        upper = slab.get("max_units")
        if upper is None or units <= upper:
            return slab
    return slabs[-1]


def calculate_residential_base(body: ResidentialBaseInput) -> ResidentialBaseResult:
    """Uniform residential energy and fixed charges only (SRO 279, Annex A-1 and C).
    Published base rates are shared; LESCO operator overrides and taxes are utility-specific.
    """
    tou = body.sanctioned_load_kw >= 5
    profile = OFFICIAL_TOU_PROFILE_ID if tou else OFFICIAL_PROFILE_ID
    schedule = _load_tariff_config()["official_schedules"][profile]
    if body.billing_month not in schedule["supported_billing_months"]:
        raise ValueError("Choose a billing month from September to November 2026.")
    load = Decimal(str(body.sanctioned_load_kw))
    items = []

    def add(key, label, quantity, rate, unit):
        amount = Decimal(str(quantity)) * Decimal(str(rate))
        items.append(BillLineItem(key=key, label=label, basis=f"{quantity:g} {unit} × Rs. {rate:g}", amount=_round_paisa(amount)))

    if tou:
        if body.peak_units is None or body.offpeak_units is None or body.mdi_kw is None:
            raise ValueError("Enter peak units, off-peak units and measured demand (MDI) from the bill.")
        if body.protection_status in {"protected", "lifeline"}:
            raise ValueError("This category is unavailable for time-of-use connections.")
        for key, label, units, rate in (
            ("peak", "Peak energy", body.peak_units, schedule["peak_rate_per_kwh"]),
            ("offpeak", "Off-peak energy", body.offpeak_units, schedule["offpeak_rate_per_kwh"]),
        ):
            add(key, label, units, rate, "kWh")
        demand = max(load * Decimal(str(schedule["fixed_min_load_ratio"])), Decimal(str(body.mdi_kw)))
        add("fixed", "Fixed charge on billing demand", demand, schedule["fixed_per_kw_month"], "kW")
    else:
        units = body.units
        if units is None or units <= 0:
            raise ValueError("Enter positive monthly units for a standard residential connection.")
        if body.protection_status == "lifeline":
            raise ValueError("Lifeline billing is outside this estimate.")
        protected = body.protection_status == "protected"
        if units <= 200 and body.protection_status == "unknown":
            raise ValueError("Confirm the protection status shown on your bill.")
        if units > 200 and protected:
            raise ValueError("Protected rates require 200 units or fewer.")
        slab = _get_slab(units, schedule["protected_slabs" if protected else "unprotected_slabs"])
        cap = slab.get("previous_slab_cap_units", 0)
        if cap:
            add("previous", "First slab energy", cap, slab["previous_slab_rate_per_kwh"], "kWh")
        add("energy", "Energy charge", units - cap, slab["rate_per_kwh"], "kWh")
        add("fixed", "Fixed charge", load, slab["fixed_per_kw_month"], "kW")

    sources = {
        "IESCO": "https://www.iesco.com.pk/index.php/tariff-guide",
        "K-Electric": "https://ke.com.pk/wp-content/uploads/2026/02/SRO-279I-dated-Feb-12-2026-2.pdf",
    }
    return ResidentialBaseResult(provider=body.provider, billing_month=body.billing_month, line_items=items,
                                 base_subtotal_pkr=_round_paisa(sum(Decimal(str(item.amount)) for item in items)),
                                 source_url=sources[body.provider])


def _fmt_pkr(amount: float) -> str:
    """Format a Rupee amount in Pakistani style: Rs. 1,23,456."""
    sign = "-" if amount < 0 else ""
    rounded = int(_round_rupee(abs(amount)))
    s = str(rounded)
    if len(s) <= 3:
        formatted = s
    else:
        formatted = s[-3:]
        s = s[:-3]
        while len(s) > 2:
            formatted = s[-2:] + "," + formatted
            s = s[:-2]
        formatted = s + "," + formatted
    return f"{sign}Rs. {formatted}"


def _build_actual_comparison(
    units: float,
    total_bill: float,
    actual_bill_pkr: Optional[float],
) -> Optional[ActualBillComparison]:
    if actual_bill_pkr is None:
        return None
    actual_val = _round_paisa(actual_bill_pkr)
    actual_rate = round(actual_val / units, 4) if units > 0 else 0.0
    variance = _round_paisa(actual_val - total_bill)
    variance_pct = round((variance / total_bill) * 100.0, 2) if total_bill > 0 else 0.0
    prefix = "+" if variance > 0 else ""
    return ActualBillComparison(
        actual_bill_pkr       = actual_val,
        actual_bill_formatted = _fmt_pkr(actual_val),
        actual_effective_rate = actual_rate,
        actual_rate_formatted = f"Rs. {actual_rate:.2f}/kWh",
        variance_pkr          = variance,
        variance_formatted    = f"{prefix}{_fmt_pkr(variance)}",
        variance_pct          = variance_pct,
    )


def _calculate_legacy_bill(
    units: float,
    fca_per_unit: Optional[float] = None,
    include_tv_fee: bool = True,
    actual_bill_pkr: Optional[float] = None,
) -> BillBreakdown:
    """Preserved FY 2024-25 block-estimate path for solar/netmeter/full-report & legacy callers."""
    cfg = _load_tariff_config()
    slabs = cfg["energy_slabs"]
    charges = cfg["additional_charges"]
    if fca_per_unit is None:
        fca_per_unit = legacy_fca_rate()

    units = round(units, 2)
    slab = _get_slab(units, slabs)
    rate_per_kwh = float(slab["rate_per_kwh"])

    gst_rate = float(charges["gst_percent"]) / 100.0
    ed_rate = float(charges["electricity_duty_percent"]) / 100.0
    nj_rate = float(charges["nj_surcharge_percent"]) / 100.0
    meter_rent = float(charges["meter_rent_flat"])
    tv_fee = float(charges["tv_fee_flat"]) if include_tv_fee else 0.0

    energy_charge = round(units * rate_per_kwh, 2)
    fca = round(units * fca_per_unit, 2)
    subtotal = round(energy_charge + fca, 2)
    gst = round(subtotal * gst_rate, 2)
    electricity_duty = round(energy_charge * ed_rate, 2)
    nj_surcharge = round(energy_charge * nj_rate, 2)
    total_bill = round(
        energy_charge + fca + gst + electricity_duty + nj_surcharge + meter_rent + tv_fee,
        2,
    )
    effective_rate = round(total_bill / units, 4) if units > 0 else 0.0

    line_items = [
        BillLineItem(
            key="energy_charge",
            label="Energy Charge",
            basis=f"{units:g} kWh × Rs. {rate_per_kwh:.2f}/kWh ({slab['label']})",
            amount=energy_charge,
        ),
        BillLineItem(
            key="fuel_cost_adjustment",
            label="Fuel Cost Adjustment (FCA)",
            basis=f"{units:g} kWh × Rs. {fca_per_unit:g}/kWh (legacy baseline)",
            amount=fca,
        ),
        BillLineItem(
            key="subtotal",
            label="Subtotal (Before Tax)",
            basis="Energy Charge + FCA",
            amount=subtotal,
            is_subtotal=True,
        ),
        BillLineItem(
            key="gst",
            label="General Sales Tax (GST)",
            basis=f"Legacy {gst_rate * 100:g}% on Subtotal",
            amount=gst,
        ),
        BillLineItem(
            key="electricity_duty",
            label="Electricity Duty",
            basis="1.5% on Energy Charge",
            amount=electricity_duty,
        ),
        BillLineItem(
            key="nj_surcharge",
            label="NJ Surcharge",
            basis="0.43% on Energy Charge (dated baseline)",
            amount=nj_surcharge,
        ),
        BillLineItem(
            key="meter_rent",
            label="Meter Rent",
            basis="Flat monthly charge",
            amount=meter_rent,
        ),
        BillLineItem(
            key="tv_fee",
            label="TV License Fee",
            basis="Included (Rs. 35 flat)" if tv_fee > 0 else "Excluded",
            amount=tv_fee,
        ),
    ]

    tariff_meta = TariffMetadata(
        tariff_profile      = LEGACY_PROFILE_ID,
        coverage_status     = "indicative_legacy_estimate",
        tariff_version_code = LEGACY_PROFILE_ID,
        tariff_source_origin= "legacy_baseline",
        provider_scope      = cfg.get("provider_scope", "XWDISCOs Residential"),
        tariff_category     = cfg.get("tariff_category", "Residential A-1a"),
        effective_period    = cfg.get("effective_period", cfg.get("fiscal_year", "Dated baseline")),
        source              = cfg.get("source", "NEPRA Tariff Schedule"),
        is_estimate         = bool(cfg.get("is_estimate", True)),
        assumptions         = list(cfg.get("assumptions", [])),
        missing_adjustments = list(cfg.get("missing_adjustments", [])),
    )

    return BillBreakdown(
        units                    = units,
        slab                     = SlabInfo(
            slab_id      = slab["id"],
            label        = slab["label"],
            rate_per_kwh = rate_per_kwh,
        ),
        energy_charge            = energy_charge,
        fixed_charge             = 0.0,
        fc_surcharge             = 0.0,
        qta_amount               = 0.0,
        fuel_cost_adjustment     = fca,
        subtotal                 = subtotal,
        gst                      = gst,
        electricity_duty         = electricity_duty,
        nj_surcharge             = nj_surcharge,
        meter_rent               = meter_rent,
        tv_fee                   = tv_fee,
        total_bill               = total_bill,
        effective_rate           = effective_rate,
        total_bill_formatted     = _fmt_pkr(total_bill),
        effective_rate_formatted = f"Rs. {effective_rate:.2f}/kWh",
        line_items               = line_items,
        actual_comparison        = _build_actual_comparison(units, total_bill, actual_bill_pkr),
        tariff_meta              = tariff_meta,
    )


def _calculate_lesco_official_bill(
    units: float,
    provider: Optional[str],
    tariff_category: Optional[str],
    billing_month: Optional[str],
    sanctioned_load_kw: Optional[float],
    protection_status: Optional[str],
    actual_bill_pkr: Optional[float],
    db=None,
    schedule_override: Optional[tuple[dict, dict]] = None,
) -> BillBreakdown:
    """
    Calculate LESCO A-1(a) Residential Non-ToU (< 5 kW) bill through the
    shared effective-dated tariff resolver:
      - Active operator-supplied version for `billing_month` (when activated via Admin Panel)
      - Otherwise preserved bundled official Gazette schedule (S.R.O. 279(I)/2026 +
        S.R.O. 1501(I)/2026 for 2026-09 through 2026-11).
    """
    from app.services.tariff_service import resolve_lesco_schedule

    norm_provider = (provider or "LESCO").strip().upper()
    if norm_provider != "LESCO":
        raise TariffUnsupportedError(
            f"Unsupported provider '{provider}'. Only LESCO (Lahore Electric Supply Company) "
            "is primary-source verified in the official schedule; other DISCOs and K-Electric "
            "have separate tariff schedules and provincial Electricity Duty rules."
        )

    raw_cat = (tariff_category or "A-1a").strip().upper().replace(" ", "")
    if raw_cat not in _SUPPORTED_A1A_CODES:
        raise TariffUnsupportedError(
            f"Unsupported tariff category '{tariff_category}'. Only LESCO Residential Non-ToU "
            "category A-1(a) (Sanctioned Load < 5 kW) is supported; Time-of-Use A-1(b) (>= 5 kW) "
            "requires separate Peak/Off-Peak meter readings and MDI."
        )

    norm_month = (billing_month or "2026-10").strip()
    if schedule_override is not None:
        sched, res_meta = schedule_override
    else:
        sched, res_meta = resolve_lesco_schedule(norm_month, db=db)

    is_operator_supplied = res_meta.get("source_origin") == "operator_supplied"

    load_kw = 1.0 if sanctioned_load_kw is None else round(float(sanctioned_load_kw), 3)
    if load_kw <= 0:
        raise TariffUnsupportedError("Sanctioned load must be greater than 0 kW for LESCO Tariff A-1(a).")
    if load_kw >= float(sched["sanctioned_load_max_exclusive_kw"]):
        raise TariffUnsupportedError(
            f"Sanctioned load {load_kw:g} kW is >= 5 kW. Under S.R.O. 46(I)/2026 (Annex-V Part-II, A-1 Clauses 2-4), "
            "residential connections of 5 kW and above are billed under Time-of-Use Tariff A-1(b) "
            "(Peak/Off-Peak + max(50% load, MDI)), which is outside single-register A-1(a)."
        )

    if units < 0:
        raise TariffUnsupportedError("Monthly electricity units cannot be negative.")
    units = _round_paisa(units)
    norm_prot = (protection_status or "unknown").strip().lower()
    if norm_prot not in {"unknown", "unprotected", "protected", "lifeline"}:
        raise TariffUnsupportedError(
            f"Invalid protection_status '{protection_status}'. Expected 'unknown', 'unprotected', 'protected', or 'lifeline'."
        )

    if norm_prot == "lifeline":
        raise TariffUnsupportedError(
            "Lifeline residential sub-category (single-phase <= 1 kW and 12-month history <= 100 kWh) "
            "has distinct surcharge/tax exemptions that are not cross-verifiable in LESCO's official estimator "
            "and is not supported here. Select 'protected' or 'unprotected' if eligible."
        )

    if units <= 200 and norm_prot == "unknown":
        raise TariffUnsupportedError(
            f"Cannot infer Protected vs. Un-Protected status from a single month's consumption ({units:g} kWh <= 200 kWh). "
            "Under S.R.O. 46(I)/2026 (Annex-V Part-II, A-1), Protected status requires <= 200 kWh/month consistently "
            "for the past 6 consecutive months. Please explicitly select protection_status='unprotected' or 'protected'."
        )

    if norm_prot == "protected" and units > 200:
        raise TariffUnsupportedError(
            f"Monthly consumption of {units:g} kWh exceeds 200 kWh and is ineligible for Protected residential tariff "
            "(S.R.O. 46(I)/2026, Annex-V Part-II, A-1). Select 'unprotected' or 'unknown'."
        )

    # Resolve effective protection class (for >200 kWh, 'unknown' is unambiguously 'unprotected')
    effective_class = "protected" if norm_prot == "protected" else "unprotected"
    taxes = sched["charges_and_taxes"]
    qta_rate = Decimal(str(taxes["qta_per_kwh"]))
    ed_pct = Decimal(str(taxes["electricity_duty_percent"])) / Decimal("100")
    gst_pct = Decimal(str(taxes["gst_percent"])) / Decimal("100")
    d_units = Decimal(str(units))
    d_load = Decimal(str(load_kw))

    if effective_class == "protected":
        slab = _get_slab(units, sched["protected_slabs"])
        rate_per_kwh = float(slab["rate_per_kwh"])
        prev_rate = slab.get("previous_slab_rate_per_kwh")
        prev_cap = int(slab.get("previous_slab_cap_units") or 0)
        if units == 0:
            energy_charge = 0.0
            energy_basis = "0 kWh imported (zero variable energy charge; monthly fixed charge still applies under S.R.O. 279(I)/2026)"
        elif prev_rate is not None and units > prev_cap:
            d_cap = Decimal(str(prev_cap))
            energy_charge = _round_paisa(
                (d_cap * Decimal(str(prev_rate))) + ((d_units - d_cap) * Decimal(str(rate_per_kwh)))
            )
            energy_basis = (
                f"1-previous-slab benefit (S.R.O. 279(I)/2026 p. 15): "
                f"100 kWh × Rs. {float(prev_rate):.2f} + {(units - prev_cap):g} kWh × Rs. {rate_per_kwh:.2f}"
            )
        else:
            energy_charge = _round_paisa(d_units * Decimal(str(rate_per_kwh)))
            energy_basis = f"{units:g} kWh × Rs. {rate_per_kwh:.2f}/kWh ({slab['label']})"

        fixed_rate = float(slab["fixed_per_kw_month"])
        fixed_charge = _round_paisa(d_load * Decimal(str(fixed_rate)))
        # Do not silently assume unverified Protected FC-Surcharge; omit and disclose explicitly.
        fc_surcharge = 0.0
        coverage_status = "operator_activated_subtotal" if is_operator_supplied else "verified_official_subtotal"
        is_estimate = True
    else:
        slab = _get_slab(units, sched["unprotected_slabs"])
        rate_per_kwh = float(slab["rate_per_kwh"])
        if units == 0:
            energy_charge = 0.0
            energy_basis = "0 kWh imported (zero variable energy charge; monthly fixed charge still applies under S.R.O. 279(I)/2026)"
        else:
            energy_charge = _round_paisa(d_units * Decimal(str(rate_per_kwh)))
            energy_basis = f"All {units:g} kWh × Rs. {rate_per_kwh:.2f}/kWh ({slab['label']}; no previous-slab benefit)"
        fixed_rate = float(slab["fixed_per_kw_month"])
        fixed_charge = _round_paisa(d_load * Decimal(str(fixed_rate)))
        fc_rate = Decimal(str(taxes["fc_surcharge_unprotected_per_kwh"]))
        fc_surcharge = _round_paisa(d_units * fc_rate)
        coverage_status = "operator_activated_schedule" if is_operator_supplied else "verified_official_schedule"
        is_estimate = True if is_operator_supplied else False

    qta_amount = _round_paisa(d_units * qta_rate)
    subtotal = _round_paisa(
        Decimal(str(energy_charge))
        + Decimal(str(fixed_charge))
        + Decimal(str(fc_surcharge))
        + Decimal(str(qta_amount))
    )
    # Verified on LESCO CalculateBill.asp: 1.5% Punjab ED applies to (Variable Energy + QTA)
    electricity_duty = _round_paisa(
        (Decimal(str(energy_charge)) + Decimal(str(qta_amount))) * ed_pct
    )
    # Verified on LESCO CalculateBill.asp: 18% GST applies to (Subtotal + ED), rounded to nearest Rupee
    gst_taxable_base = Decimal(str(subtotal)) + Decimal(str(electricity_duty))
    gst = _round_rupee(gst_taxable_base * gst_pct)

    # Final payable within due date rounded to nearest whole Rupee
    total_bill = _round_rupee(gst_taxable_base + Decimal(str(gst)))
    effective_rate = round(total_bill / units, 4) if units > 0 else 0.0

    fca_info = (sched.get("lagged_fca_by_billing_month") or {}).get(norm_month)
    ed_pct_disp = float(taxes["electricity_duty_percent"])
    gst_pct_disp = float(taxes["gst_percent"])

    line_items = [
        BillLineItem(
            key="energy_charge",
            label="Variable Energy Charge (Operator-Supplied)" if is_operator_supplied else "Variable Energy Charge (GoP Notified)",
            basis=energy_basis,
            amount=energy_charge,
        ),
        BillLineItem(
            key="fixed_charge",
            label="Monthly Fixed Charge",
            basis=f"{load_kw:g} kW sanctioned load × Rs. {fixed_rate:.2f}/kW/month ({'Operator-Supplied' if is_operator_supplied else 'S.R.O. 279(I)/2026 Col. B'})",
            amount=fixed_charge,
        ),
    ]
    if effective_class == "unprotected":
        line_items.append(
            BillLineItem(
                key="fc_surcharge",
                label="Financing Cost Surcharge (FC-Surcharge)",
                basis=f"{units:g} kWh × Rs. {float(taxes['fc_surcharge_unprotected_per_kwh']):.2f}/kWh (PHL/DSS)",
                amount=fc_surcharge,
            )
        )
    else:
        line_items.append(
            BillLineItem(
                key="fc_surcharge",
                label="Financing Cost Surcharge (Protected — Omitted)",
                basis="Omitted from verified Protected subtotal (not cross-verified in LESCO estimator)",
                amount=0.0,
            )
        )

    line_items.extend([
        BillLineItem(
            key="qta_amount",
            label="Quarterly Tariff Adjustment (AQTA / Q-Trf-Adj)",
            basis=f"{units:g} kWh × Rs. {float(qta_rate):.4f}/kWh ({taxes['qta_sro']})",
            amount=qta_amount,
        ),
        BillLineItem(
            key="subtotal",
            label="Pre-Tax Charges Subtotal" if is_operator_supplied else "Pre-Tax Verified Charges Subtotal",
            basis="Variable Energy + Fixed Charge + FC-Surcharge + AQTA",
            amount=subtotal,
            is_subtotal=True,
        ),
        BillLineItem(
            key="electricity_duty",
            label=f"Electricity Duty (Punjab {ed_pct_disp:g}%)",
            basis=f"{ed_pct_disp:g}% on (Variable Energy + AQTA)",
            amount=electricity_duty,
        ),
        BillLineItem(
            key="gst",
            label=f"General Sales Tax (GST {gst_pct_disp:g}%)",
            basis=f"{gst_pct_disp:g}% on (Pre-Tax Charges + Electricity Duty), rounded to nearest Rupee",
            amount=gst,
        ),
    ])

    assumptions = [
        f"Provider & Category: {sched['provider_name']} — {sched['category_label']}, Billing Month {norm_month}.",
        (
            f"Consumer class: Confirmed 6-month Protected (<= 200 kWh/month for past 6 months) with 1-previous-slab benefit."
            if effective_class == "protected"
            else (
                f"Consumer class: Un-Protected (auto-determined because {units:g} kWh > 200 kWh)."
                if norm_prot == "unknown"
                else "Consumer class: Confirmed Un-Protected (all units billed at single crossed slab rate; no previous-slab benefit)."
            )
        ),
        f"Sanctioned load applied: {load_kw:g} kW (< 5 kW Non-ToU). Minimum monthly customer charge (Rs. 75 single-phase / Rs. 150 three-phase) is waived where monthly Fixed Charges apply (S.R.O. 279(I)/2026 p. 15).",
        f"Rounding: paisa-level ROUND_HALF_UP (0.01) on variable, fixed, FC-Surcharge, AQTA, and {ed_pct_disp:g}% ED; nearest-Rupee ROUND_HALF_UP on {gst_pct_disp:g}% GST and Payable Within Due Date (matching LESCO CalculateBill.asp). PTV fee = Rs. 0 (abolished July 2025).",
    ]
    if is_operator_supplied:
        assumptions.insert(
            0,
            f"Operator-supplied tariff version '{res_meta.get('version_code')}' (effective {res_meta.get('effective_from_month')}..{res_meta.get('effective_to_month')}) "
            f"activated via Admin Panel by {res_meta.get('activated_by_email') or 'operator'} "
            f"(source: {res_meta.get('source_reference')}). This is an operator-supplied rate schedule, not the bundled official GoP baseline.",
        )

    if fca_info:
        fca_missing = (
            f"Lagged Fuel Charges Adjustment (FCA / FPA): Under {fca_info['sro']}, billing month {norm_month} "
            f"applies Rs. {fca_info['rate_per_kwh']:.4f}/kWh to units consumed in {fca_info['reference_consumption_month']} "
            "(prior-month units are not known from a single month's kWh; also excluded by LESCO's official Bill Estimator)."
        )
    else:
        fca_missing = (
            f"Lagged Fuel Charges Adjustment (FCA / FPA): Monthly NEPRA FCA for billing month {norm_month} "
            "applies to prior-month consumption and is not modeled from a single month's kWh."
        )

    missing_adjustments = [
        fca_missing,
        "Section 235 Non-Filer Advance Income Tax (7.5% when monthly bill >= Rs. 25,000 for consumers not on FBR Active Taxpayers List).",
        "Consumer-specific meter/service rent (if applicable), arrears, installments, or after-due-date Late Payment Surcharge (LPS).",
    ]
    if effective_class == "protected":
        missing_adjustments.insert(
            0,
            "Protected Financing Cost Surcharge (FC-Surcharge): omitted (Rs. 0) from this verified Protected subtotal because LESCO's estimator flags Protected values as distinct and the Protected DSS rate is not printed in S.R.O. 279(I)/2026.",
        )

    tariff_meta = TariffMetadata(
        tariff_profile             = OFFICIAL_PROFILE_ID,
        coverage_status            = coverage_status,
        tariff_version_code        = res_meta.get("version_code"),
        tariff_source_origin       = res_meta.get("source_origin", "bundled_official"),
        activated_by               = res_meta.get("activated_by_email"),
        activated_at               = res_meta.get("activated_at"),
        provider_scope             = sched["provider_name"],
        tariff_category            = f"{sched['category_code']} ({'Protected' if effective_class == 'protected' else 'Un-Protected'}, {load_kw:g} kW)",
        effective_period           = f"{norm_month} · {sched['effective_period_label']}",
        effective_interval         = (
            f"{sched['effective_from']} to {sched['effective_to']} (operator-supplied version {res_meta.get('version_code')})"
            if is_operator_supplied
            else f"{sched['effective_from']} to {sched['effective_to']} (base schedule w.e.f. {sched['base_tariff_effective_from']})"
        ),
        notification_ref           = sched["notification_summary"],
        regulator_vs_notified_note = sched["regulator_vs_notified_note"],
        source                     = sched["notification_summary"],
        source_urls                = list(sched["source_urls"]),
        is_estimate                = is_estimate,
        assumptions                = assumptions,
        missing_adjustments        = missing_adjustments,
    )

    return BillBreakdown(
        units                    = units,
        slab                     = SlabInfo(
            slab_id      = slab["id"],
            label        = slab["label"],
            rate_per_kwh = rate_per_kwh,
        ),
        energy_charge            = energy_charge,
        fixed_charge             = fixed_charge,
        fc_surcharge             = fc_surcharge,
        qta_amount               = qta_amount,
        fuel_cost_adjustment     = 0.0,
        subtotal                 = subtotal,
        gst                      = gst,
        electricity_duty         = electricity_duty,
        nj_surcharge             = 0.0,
        meter_rent               = 0.0,
        tv_fee                   = 0.0,
        total_bill               = total_bill,
        effective_rate           = effective_rate,
        total_bill_formatted     = _fmt_pkr(total_bill),
        effective_rate_formatted = f"Rs. {effective_rate:.2f}/kWh",
        line_items               = line_items,
        actual_comparison        = _build_actual_comparison(units, total_bill, actual_bill_pkr),
        tariff_meta              = tariff_meta,
    )


def _calculate_lesco_a1b_tou_bill(
    *,
    units: Optional[float],
    peak_units: Optional[float],
    offpeak_units: Optional[float],
    provider: Optional[str],
    tariff_category: Optional[str],
    billing_month: Optional[str],
    sanctioned_load_kw: Optional[float],
    mdi_kw: Optional[float],
    filer_status: Optional[str],
    protection_status: Optional[str],
    actual_bill_pkr: Optional[float],
) -> BillBreakdown:
    """
    Calculate LESCO A-1(b) Residential Time-of-Use (>= 5 kW) bill from the
    primary-verified bundled official schedule (S.R.O. 279(I)/2026 + S.R.O. 46(I)/2026
    Annex-V + S.R.O. 1501(I)/2026 for billing months 2026-09 through 2026-11).
    Excludes lagged monthly FCA from the payable total until its tax-base handling is verified.
    """
    from app.services.tariff_service import resolve_lesco_tou_schedule

    norm_provider = (provider or "LESCO").strip().upper()
    if norm_provider != "LESCO":
        raise TariffUnsupportedError(
            f"Unsupported provider '{provider}'. Only LESCO (Lahore Electric Supply Company) "
            "is primary-source verified for Residential Time-of-Use A-1(b); IESCO and K-Electric "
            "remain unsupported for full payable bill calculation."
        )

    raw_cat = (tariff_category or "A-1b").strip().upper().replace(" ", "")
    if raw_cat not in _SUPPORTED_A1B_CODES:
        raise TariffUnsupportedError(
            f"Unsupported tariff category '{tariff_category}' for profile '{OFFICIAL_TOU_PROFILE_ID}'. "
            "Expected Residential Time-of-Use category A-1(b) (Sanctioned Load >= 5 kW)."
        )

    norm_prot = (protection_status or "").strip().lower()
    if norm_prot in {"protected", "lifeline"}:
        raise TariffUnsupportedError(
            f"Protection status '{protection_status}' is not applicable to LESCO A-1(b) Time-of-Use (>= 5 kW). "
            "Under S.R.O. 46(I)/2026 (Annex-V Part-II) and S.R.O. 279(I)/2026 (p. 15), A-1(b) ToU has no "
            "Protected or Lifeline tiers; all units are billed at flat Peak/Off-Peak rates."
        )

    norm_month = (billing_month or "2026-11").strip()
    sched, res_meta = resolve_lesco_tou_schedule(norm_month)

    if sanctioned_load_kw is None:
        raise TariffUnsupportedError(
            "Sanctioned load (kW) is required for LESCO A-1(b) Time-of-Use (>= 5 kW). "
            "Use the utility sanctioned load printed on your LESCO bill (distinct from solar inverter capacity)."
        )
    load_kw = round(float(sanctioned_load_kw), 3)
    min_load_kw = float(sched["sanctioned_load_min_kw"])
    if load_kw < min_load_kw:
        raise TariffUnsupportedError(
            f"Sanctioned load {load_kw:g} kW is below {min_load_kw:g} kW. Under S.R.O. 46(I)/2026 "
            "(Annex-V Part-II, A-1 Clauses 2–4), residential connections < 5 kW are billed under Non-ToU "
            "Tariff A-1(a), while connections >= 5 kW use Time-of-Use Tariff A-1(b)."
        )

    if peak_units is None or offpeak_units is None:
        raise TariffUnsupportedError(
            "Both peak_units and offpeak_units (kWh) must be entered explicitly for LESCO A-1(b) ToU. "
            "Solar Advisor never infers Peak/Off-Peak split from a single monthly kWh total."
        )
    if float(peak_units) < 0 or float(offpeak_units) < 0:
        raise TariffUnsupportedError("Peak and Off-Peak units (kWh) cannot be negative.")

    peak_kwh = _round_paisa(peak_units)
    offpeak_kwh = _round_paisa(offpeak_units)
    total_units = _round_paisa(Decimal(str(peak_kwh)) + Decimal(str(offpeak_kwh)))

    if units is not None and abs(float(units) - total_units) > 0.01:
        raise TariffUnsupportedError(
            f"Total units ({float(units):g} kWh) must equal peak_units ({peak_kwh:g} kWh) + "
            f"offpeak_units ({offpeak_kwh:g} kWh) = {total_units:g} kWh."
        )

    measured_mdi_kw = 0.0 if mdi_kw is None else round(float(mdi_kw), 3)
    if measured_mdi_kw < 0:
        raise TariffUnsupportedError("Measured MDI (kW) cannot be negative.")

    norm_filer = "filer" if filer_status is None else filer_status.strip().lower()
    if norm_filer not in {"filer", "non_filer"}:
        raise TariffUnsupportedError(
            f"Invalid filer_status '{filer_status}'. Expected 'filer' (FBR ATL Active) or 'non_filer'."
        )

    d_peak = Decimal(str(peak_kwh))
    d_offpeak = Decimal(str(offpeak_kwh))
    d_total = Decimal(str(total_units))
    d_load = Decimal(str(load_kw))
    d_mdi = Decimal(str(measured_mdi_kw))

    peak_rate = Decimal(str(sched["peak_rate_per_kwh"]))
    offpeak_rate = Decimal(str(sched["offpeak_rate_per_kwh"]))
    fixed_rate = Decimal(str(sched["fixed_per_kw_month"]))
    min_ratio = Decimal(str(sched["fixed_min_load_ratio"]))

    taxes = sched["charges_and_taxes"]
    fc_rate = Decimal(str(taxes["fc_surcharge_per_kwh"]))
    qta_rate = Decimal(str(taxes["qta_per_kwh"]))
    ed_pct = Decimal(str(taxes["electricity_duty_percent"])) / Decimal("100")
    gst_pct = Decimal(str(taxes["gst_percent"])) / Decimal("100")
    ait_pct = Decimal(str(taxes["non_filer_ait_percent"])) / Decimal("100")
    ait_threshold = Decimal(str(taxes["non_filer_ait_threshold_pkr"]))

    # Billing demand = max(50% of sanctioned load, actual measured MDI) — S.R.O. 279(I)/2026 p. 15 fn. 5
    half_load_kw = d_load * min_ratio
    billing_demand_dec = max(half_load_kw, d_mdi)
    billing_demand_kw = round(float(billing_demand_dec), 3)
    demand_driver = (
        f"Measured MDI ({measured_mdi_kw:g} kW > 50% of {load_kw:g} kW = {float(half_load_kw):g} kW)"
        if d_mdi > half_load_kw
        else f"50% of {load_kw:g} kW sanctioned load ({float(half_load_kw):g} kW >= {measured_mdi_kw:g} kW MDI)"
    )

    peak_energy_charge = _round_paisa(d_peak * peak_rate)
    offpeak_energy_charge = _round_paisa(d_offpeak * offpeak_rate)
    energy_charge = _round_paisa(Decimal(str(peak_energy_charge)) + Decimal(str(offpeak_energy_charge)))

    # Verified against LESCO CalculateBill.asp (selConn=3): Fixed Charge rounded to nearest Rupee
    fixed_charge = _round_rupee(billing_demand_dec * fixed_rate)
    fc_surcharge = _round_paisa(d_total * fc_rate)
    qta_amount = _round_paisa(d_total * qta_rate)

    subtotal = _round_paisa(
        Decimal(str(energy_charge))
        + Decimal(str(fixed_charge))
        + Decimal(str(fc_surcharge))
        + Decimal(str(qta_amount))
    )
    # Verified on LESCO CalculateBill.asp: 1.5% Punjab ED applies to (Variable Energy + AQTA)
    electricity_duty = _round_paisa(
        (Decimal(str(energy_charge)) + Decimal(str(qta_amount))) * ed_pct
    )
    # Verified on LESCO CalculateBill.asp: 18% GST applies to (Pre-Tax Subtotal + ED), rounded to nearest Rupee
    gst_taxable_base = Decimal(str(subtotal)) + Decimal(str(electricity_duty))
    gst = _round_rupee(gst_taxable_base * gst_pct)

    pre_itax_exact = gst_taxable_base + Decimal(str(gst))
    pre_itax_display = _round_paisa(pre_itax_exact)

    # Verified on LESCO CalculateBill.asp: Sec. 235 Non-Filer AIT = 7.5% on (Pre-Tax + ED + GST) when >= Rs. 25,000
    if norm_filer == "non_filer" and pre_itax_exact >= ait_threshold:
        advance_income_tax = _round_rupee(pre_itax_exact * ait_pct)
        ait_basis = (
            f"Non-Filer 7.5% on Rs. {pre_itax_display:,.2f} (>= Rs. {float(ait_threshold):,.0f} threshold), "
            "rounded to nearest Rupee (Income Tax Ord. Sec. 235)"
        )
    elif norm_filer == "non_filer":
        advance_income_tax = 0.0
        ait_basis = (
            f"Non-Filer 0% (pre-AIT bill Rs. {pre_itax_display:,.2f} is below Rs. {float(ait_threshold):,.0f} threshold)"
        )
    else:
        advance_income_tax = 0.0
        ait_basis = "FBR ATL Active Filer (0% residential Section 235 Advance Income Tax)"

    total_bill = _round_rupee(pre_itax_exact + Decimal(str(advance_income_tax)))
    effective_rate = round(total_bill / total_units, 4) if total_units > 0 else 0.0
    effective_rate_formatted = (
        f"Rs. {effective_rate:.2f}/kWh" if total_units > 0 else "Fixed floor (0 kWh imported)"
    )
    blended_var_rate = round(energy_charge / total_units, 4) if total_units > 0 else 0.0

    ed_pct_disp = float(taxes["electricity_duty_percent"])
    gst_pct_disp = float(taxes["gst_percent"])

    line_items = [
        BillLineItem(
            key="peak_energy_charge",
            label="Peak Energy Charge (GoP Notified)",
            basis=f"{peak_kwh:g} kWh × Rs. {float(peak_rate):.2f}/kWh (S.R.O. 279(I)/2026 Annex-A-1 Col. D)",
            amount=peak_energy_charge,
        ),
        BillLineItem(
            key="offpeak_energy_charge",
            label="Off-Peak Energy Charge (GoP Notified)",
            basis=f"{offpeak_kwh:g} kWh × Rs. {float(offpeak_rate):.2f}/kWh (S.R.O. 279(I)/2026 Annex-A-1 Col. D)",
            amount=offpeak_energy_charge,
        ),
        BillLineItem(
            key="energy_charge",
            label="Total Variable Energy Charge",
            basis=f"Peak + Off-Peak ({total_units:g} kWh total; flat ToU rates, no slabs)",
            amount=energy_charge,
            is_subtotal=True,
        ),
        BillLineItem(
            key="fixed_charge",
            label="Monthly Fixed Charge (Demand-Based)",
            basis=(
                f"{billing_demand_kw:g} kW billing demand [{demand_driver}] × "
                f"Rs. {float(fixed_rate):.2f}/kW/month, rounded to nearest Rupee (S.R.O. 279(I)/2026 Col. B fn. 5)"
            ),
            amount=fixed_charge,
        ),
        BillLineItem(
            key="fc_surcharge",
            label="Financing Cost Surcharge (FC-Surcharge)",
            basis=f"{total_units:g} kWh × Rs. {float(fc_rate):.2f}/kWh (PHL/DSS)",
            amount=fc_surcharge,
        ),
        BillLineItem(
            key="qta_amount",
            label="Quarterly Tariff Adjustment (AQTA / Q-Trf-Adj)",
            basis=f"{total_units:g} kWh × Rs. {float(qta_rate):.4f}/kWh ({taxes['qta_sro']})",
            amount=qta_amount,
        ),
        BillLineItem(
            key="subtotal",
            label="Pre-Tax Verified Charges Subtotal",
            basis="Variable Energy + Fixed Charge + FC-Surcharge + AQTA",
            amount=subtotal,
            is_subtotal=True,
        ),
        BillLineItem(
            key="electricity_duty",
            label=f"Electricity Duty (Punjab {ed_pct_disp:g}%)",
            basis=f"{ed_pct_disp:g}% on (Variable Energy + AQTA)",
            amount=electricity_duty,
        ),
        BillLineItem(
            key="gst",
            label=f"General Sales Tax (GST {gst_pct_disp:g}%)",
            basis=f"{gst_pct_disp:g}% on (Pre-Tax Charges + Electricity Duty), rounded to nearest Rupee",
            amount=gst,
        ),
        BillLineItem(
            key="pre_itax_subtotal",
            label="Subtotal Before Sec. 235 Income Tax",
            basis="Pre-Tax Verified Charges + Electricity Duty + GST",
            amount=pre_itax_display,
            is_subtotal=True,
        ),
        BillLineItem(
            key="advance_income_tax",
            label="Advance Income Tax (Sec. 235)",
            basis=ait_basis,
            amount=advance_income_tax,
        ),
    ]

    peak_hours = sched.get("peak_hours_by_season") or {}
    peak_schedule_str = "; ".join(f"{k}: {v}" for k, v in peak_hours.items())

    assumptions = [
        f"Provider & Category: {sched['provider_name']} — {sched['category_label']}, Billing Month {norm_month} (Ex-FPA).",
        f"Inputs applied: Peak {peak_kwh:g} kWh, Off-Peak {offpeak_kwh:g} kWh ({total_units:g} kWh total), Utility Sanctioned Load {load_kw:g} kW (distinct from solar inverter capacity), Measured MDI {measured_mdi_kw:g} kW -> Billing Demand {billing_demand_kw:g} kW ({demand_driver}).",
        f"Tax filing status: {'FBR ATL Active Filer (0% Sec. 235 AIT)' if norm_filer == 'filer' else 'Non-Filer (7.5% Sec. 235 AIT on Pre-Tax + ED + GST when >= Rs. 25,000)'}.",
        f"LESCO 4-season Peak hours (S.R.O. 46(I)/2026 Annex-V Part-I Clause 10, PDF p. 43): {peak_schedule_str}.",
        f"Rounding: paisa-level ROUND_HALF_UP (0.01) on Peak/Off-Peak Energy, FC-Surcharge, AQTA, and {ed_pct_disp:g}% Punjab ED; nearest-Rupee ROUND_HALF_UP on Fixed Charge, {gst_pct_disp:g}% GST, Sec. 235 AIT, and Payable Within Due Date (0.00 PKR diff vs LESCO CalculateBill.asp). PTV fee = Rs. 0 (abolished July 2025).",
    ]

    fca_info = (sched.get("lagged_fca_by_billing_month") or {}).get(norm_month)
    if fca_info:
        fca_missing = (
            f"Lagged Monthly Fuel Charges Adjustment (FCA / FPA) — EXCLUDED from total: Under {fca_info['sro']}, "
            f"billing month {norm_month} notifies +Rs. {fca_info['rate_per_kwh']:.4f}/kWh billed on prior-month "
            f"{fca_info['reference_consumption_month']} units (T-2 basis, Para 4(d)). Excluded from this Ex-FPA total "
            "until lagged-FCA tax-base handling (ED/GST/AIT) is verified against an official sample bill template."
        )
    else:
        fca_missing = (
            f"Lagged Monthly Fuel Charges Adjustment (FCA / FPA) — EXCLUDED from total: Monthly NEPRA FCA for {norm_month} "
            "applies to T-2 prior-month units and is excluded until its tax-base handling is verified."
        )

    missing_adjustments = [
        fca_missing,
        "Consumer-specific meter/service rent (if applicable), arrears, installments, or after-due-date Late Payment Surcharge (LPS).",
        "Net-metering / net-billing export credits are outside this manual grid-import bill verifier.",
    ]

    tariff_meta = TariffMetadata(
        tariff_profile             = OFFICIAL_TOU_PROFILE_ID,
        coverage_status            = "verified_official_schedule",
        tariff_version_code        = res_meta.get("version_code"),
        tariff_source_origin       = res_meta.get("source_origin", "bundled_official"),
        activated_by               = None,
        activated_at               = None,
        provider_scope             = sched["provider_name"],
        tariff_category            = f"{sched['category_code']} ToU ({load_kw:g} kW load, {billing_demand_kw:g} kW demand, {'Non-Filer' if norm_filer == 'non_filer' else 'Filer'})",
        effective_period           = f"{norm_month} · {sched['effective_period_label']}",
        effective_interval         = (
            f"{sched['effective_from']} to {sched['effective_to']} "
            f"(base schedule notified {sched['base_tariff_notification_date']}, w.e.f. {sched['base_tariff_effective_from']})"
        ),
        notification_ref           = sched["notification_summary"],
        regulator_vs_notified_note = sched["regulator_vs_notified_note"],
        source                     = sched["notification_summary"],
        source_urls                = list(sched["source_urls"]),
        is_estimate                = False,
        assumptions                = assumptions,
        missing_adjustments        = missing_adjustments,
    )

    return BillBreakdown(
        units                    = total_units,
        slab                     = SlabInfo(
            slab_id      = "tou_a1b_flat",
            label        = f"A-1(b) ToU (Peak Rs. {float(peak_rate):.2f} / Off-Peak Rs. {float(offpeak_rate):.2f})",
            rate_per_kwh = blended_var_rate,
        ),
        energy_charge            = energy_charge,
        fixed_charge             = fixed_charge,
        fc_surcharge             = fc_surcharge,
        qta_amount               = qta_amount,
        fuel_cost_adjustment     = 0.0,
        subtotal                 = subtotal,
        gst                      = gst,
        electricity_duty         = electricity_duty,
        nj_surcharge             = 0.0,
        meter_rent               = 0.0,
        tv_fee                   = 0.0,
        advance_income_tax       = advance_income_tax,
        total_bill               = total_bill,
        effective_rate           = effective_rate,
        peak_units               = peak_kwh,
        offpeak_units            = offpeak_kwh,
        peak_energy_charge       = peak_energy_charge,
        offpeak_energy_charge    = offpeak_energy_charge,
        sanctioned_load_kw       = load_kw,
        mdi_kw                   = measured_mdi_kw,
        billing_demand_kw        = billing_demand_kw,
        filer_status             = norm_filer,
        total_bill_formatted     = _fmt_pkr(total_bill),
        effective_rate_formatted = effective_rate_formatted,
        line_items               = line_items,
        actual_comparison        = _build_actual_comparison(total_units, total_bill, actual_bill_pkr),
        tariff_meta              = tariff_meta,
    )


def estimate_units_from_amount(amount: float, provider: str, month: str, db=None) -> dict:
    """Invert the supported LESCO subtotal under alternative residential assumptions."""
    from app.services.tariff_service import resolve_lesco_schedule

    if provider != "LESCO":
        raise TariffUnsupportedError("Bill-amount estimates currently cover LESCO only. Try sizing with appliances.")
    schedule = resolve_lesco_schedule(month, db=db)
    estimates = []
    for protection, cap in (("protected", 200), ("unprotected", 3000)):
        for load_kw in (1, float(schedule[0]["sanctioned_load_max_exclusive_kw"]) - 0.001):
            def bill_at(units):
                return _calculate_lesco_official_bill(
                    units, provider, "A-1a", month, load_kw, protection, None,
                    schedule_override=schedule,
                ).total_bill

            if not bill_at(1) <= amount <= bill_at(cap):
                continue
            low, high = 1, cap
            while low < high:
                mid = (low + high) // 2
                if bill_at(mid) < amount:
                    low = mid + 1
                else:
                    high = mid
            estimates.extend([max(1, low - 1), low])
    if not estimates:
        raise TariffUnsupportedError("This amount is outside the supported bill scenarios. Use your billed units or appliances.")
    return {"low_kwh": min(estimates), "high_kwh": max(estimates)}


def calculate_bill(
    units: Optional[float] = None,
    fca_per_unit: Optional[float] = None,
    include_tv_fee: bool = True,
    actual_bill_pkr: Optional[float] = None,
    *,
    tariff_profile: Optional[str] = None,
    provider: Optional[str] = None,
    tariff_category: Optional[str] = None,
    billing_month: Optional[str] = None,
    sanctioned_load_kw: Optional[float] = None,
    protection_status: Optional[str] = None,
    peak_units: Optional[float] = None,
    offpeak_units: Optional[float] = None,
    mdi_kw: Optional[float] = None,
    filer_status: Optional[str] = None,
    db=None,
    schedule_override: Optional[tuple[dict, dict]] = None,
) -> BillBreakdown:
    """
    Calculate a residential electricity bill.
    - Defaults to `legacy_block_estimate` when no official schedule parameters are supplied,
      preserving backward compatibility for solar_calculator, netmeter_service, and legacy callers.
    - Executes primary-verified `lesco_a1a_sro279_2026` (or an active admin-activated version
      for the requested billing month via the shared resolver) when requested explicitly or
      when A-1(a) official context parameters are provided.
    - Executes primary-verified `lesco_a1b_tou_sro279_2026` when requested explicitly or when
      A-1(b) ToU context parameters are provided (without an explicit A-1(a) profile lock).
    """
    norm_cat = (tariff_category or "").strip().upper().replace(" ", "")
    has_tou_context = (
        norm_cat in _SUPPORTED_A1B_CODES
        or peak_units is not None
        or offpeak_units is not None
        or mdi_kw is not None
        or filer_status is not None
    )
    has_official_context = any(
        v is not None
        for v in (provider, tariff_category, billing_month, sanctioned_load_kw, protection_status)
    )
    if tariff_profile:
        resolved_profile = tariff_profile.strip()
    elif has_tou_context:
        resolved_profile = OFFICIAL_TOU_PROFILE_ID
    elif has_official_context:
        resolved_profile = OFFICIAL_PROFILE_ID
    else:
        resolved_profile = LEGACY_PROFILE_ID

    if resolved_profile == LEGACY_PROFILE_ID:
        if units is None or units <= 0:
            raise TariffUnsupportedError("Monthly electricity units must be greater than 0 kWh.")
        return _calculate_legacy_bill(
            units=units,
            fca_per_unit=fca_per_unit,
            include_tv_fee=include_tv_fee,
            actual_bill_pkr=actual_bill_pkr,
        )

    if resolved_profile == OFFICIAL_PROFILE_ID:
        if units is None:
            raise TariffUnsupportedError("Monthly electricity units (kWh) are required for LESCO A-1(a).")
        return _calculate_lesco_official_bill(
            units=units,
            provider=provider,
            tariff_category=tariff_category,
            billing_month=billing_month,
            sanctioned_load_kw=sanctioned_load_kw,
            protection_status=protection_status,
            actual_bill_pkr=actual_bill_pkr,
            db=db,
            schedule_override=schedule_override,
        )

    if resolved_profile == OFFICIAL_TOU_PROFILE_ID:
        return _calculate_lesco_a1b_tou_bill(
            units=units,
            peak_units=peak_units,
            offpeak_units=offpeak_units,
            provider=provider,
            tariff_category=tariff_category,
            billing_month=billing_month,
            sanctioned_load_kw=sanctioned_load_kw,
            mdi_kw=mdi_kw,
            filer_status=filer_status,
            protection_status=protection_status,
            actual_bill_pkr=actual_bill_pkr,
        )

    raise TariffUnsupportedError(
        f"Unsupported tariff_profile '{resolved_profile}'. Supported profiles: "
        f"'{OFFICIAL_PROFILE_ID}', '{OFFICIAL_TOU_PROFILE_ID}', and '{LEGACY_PROFILE_ID}'."
    )
