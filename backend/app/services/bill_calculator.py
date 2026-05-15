# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — NEPRA BILL CALCULATOR (Step 2)
#
# Implements the real Pakistani residential electricity bill
# calculation using NEPRA B-1 tariff (FY 2024-25).
#
# KEY RULE — BLOCK TARIFF:
#   If you consume 150 units, ALL 150 units are billed at the
#   Slab-2 rate (Rs 10.06), NOT 100 at Rs 7.74 + 50 at Rs 10.06.
#   This is how WAPDA/DISCOs actually bill consumers.
#
# CHARGES BREAKDOWN:
#   1. Energy Charge    = units × slab rate
#   2. Fuel Cost Adj.   = units × FCA (changes monthly, ~Rs 3.23)
#   3. Subtotal         = (1) + (2)
#   4. GST              = 17% of subtotal
#   5. Electricity Duty = 1.5% of energy charge only
#   6. NJ Surcharge     = 0.43% of energy charge
#   7. Meter Rent       = Rs 40 flat
#   8. TV License Fee   = Rs 35 flat (most DISCOs)
#   TOTAL BILL          = (1)+(2)+(4)+(5)+(6)+(7)+(8)
# ═══════════════════════════════════════════════════════════
from __future__ import annotations
from app.schemas.calculator import BillBreakdown, SlabInfo

# ── NEPRA Residential B-1 Tariff FY 2024-25 ─────────────────
# (units_max=None means no upper limit — highest slab)
SLABS: list[dict] = [
    { "id": "protected", "label": "Protected (≤50 units)",  "min": 0,   "max": 50,   "rate": 3.95  },
    { "id": "slab_1",    "label": "Slab 1 (1–100 units)",   "min": 1,   "max": 100,  "rate": 7.74  },
    { "id": "slab_2",    "label": "Slab 2 (101–200 units)", "min": 101, "max": 200,  "rate": 10.06 },
    { "id": "slab_3",    "label": "Slab 3 (201–300 units)", "min": 201, "max": 300,  "rate": 12.15 },
    { "id": "slab_4",    "label": "Slab 4 (301–700 units)", "min": 301, "max": 700,  "rate": 17.59 },
    { "id": "slab_5",    "label": "Slab 5 (>700 units)",    "min": 701, "max": None, "rate": 20.69 },
]

# Fixed charges
METER_RENT    = 40.0
TV_FEE        = 35.0
GST_RATE      = 0.17
ED_RATE       = 0.015   # Electricity Duty
NJ_RATE       = 0.0043  # NJ Surcharge


def _get_slab(units: float) -> dict:
    """
    Return the applicable tariff slab for the given monthly units.
    Pakistan uses BLOCK tariff — pick the slab where units fall.
    Protected slab only applies if consumer ALWAYS stays ≤50 units;
    we use ≤50 as the cutoff since we don't have 12-month history.
    """
    for slab in SLABS:
        upper = slab["max"]
        if upper is None or units <= upper:
            return slab
    return SLABS[-1]  # safety: highest slab


def _fmt_pkr(amount: float) -> str:
    """Format a Rupee amount in Pakistani style: Rs. 1,23,456."""
    amount = round(amount)
    s = str(abs(amount))
    # Pakistani grouping: last 3 digits, then groups of 2
    if len(s) <= 3:
        formatted = s
    else:
        formatted = s[-3:]
        s = s[:-3]
        while len(s) > 2:
            formatted = s[-2:] + "," + formatted
            s = s[:-2]
        formatted = s + "," + formatted
    return f"Rs. {formatted}"


def calculate_bill(
    units: float,
    fca_per_unit: float = 3.23,
    include_tv_fee: bool = True,
) -> BillBreakdown:
    """
    Calculate the complete monthly electricity bill for a Pakistani
    residential consumer under NEPRA B-1 block tariff.

    Args:
        units:          Monthly kWh consumption.
        fca_per_unit:   Fuel Cost Adjustment (Rs/unit) — changes monthly.
        include_tv_fee: Whether to add the Rs 35 TV license fee.

    Returns:
        BillBreakdown with all line items and totals.
    """
    units = round(units, 2)
    slab  = _get_slab(units)

    # ── 1. Energy charge (BLOCK — all units × slab rate) ────────
    energy_charge = round(units * slab["rate"], 2)

    # ── 2. Fuel Cost Adjustment ──────────────────────────────────
    fca = round(units * fca_per_unit, 2)

    # ── 3. Subtotal before tax ───────────────────────────────────
    subtotal = round(energy_charge + fca, 2)

    # ── 4. GST — 17% on (energy + FCA) ──────────────────────────
    gst = round(subtotal * GST_RATE, 2)

    # ── 5. Electricity Duty — 1.5% on energy charge only ────────
    electricity_duty = round(energy_charge * ED_RATE, 2)

    # ── 6. NJ Surcharge — 0.43% on energy charge ────────────────
    nj_surcharge = round(energy_charge * NJ_RATE, 2)

    # ── 7. Fixed charges ─────────────────────────────────────────
    meter_rent = METER_RENT
    tv_fee     = TV_FEE if include_tv_fee else 0.0

    # ── Grand Total ───────────────────────────────────────────────
    total_bill = round(
        energy_charge + fca + gst + electricity_duty + nj_surcharge + meter_rent + tv_fee,
        2
    )

    effective_rate = round(total_bill / units, 4) if units > 0 else 0.0

    return BillBreakdown(
        units                    = units,
        slab                     = SlabInfo(
            slab_id      = slab["id"],
            label        = slab["label"],
            rate_per_kwh = slab["rate"],
        ),
        energy_charge            = energy_charge,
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
    )
