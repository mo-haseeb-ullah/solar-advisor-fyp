# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — CALCULATOR ROUTES (Steps 2-5)
#
# POST /calculate/bill       → NEPRA bill breakdown
# POST /calculate/solar      → system sizing + full ROI
# POST /calculate/co2        → environmental impact
# POST /calculate/netmeter   → 12-month net metering earnings
# POST /calculate/full-report → all of the above in one call
# ═══════════════════════════════════════════════════════════
from fastapi import APIRouter, HTTPException
from app.schemas.calculator import (
    BillInput, BillBreakdown,
    SolarInput, SolarResult,
    CO2Input,   CO2Result,
    NetMeterInput, NetMeterResult,
    FullReportInput, FullReportResult,
)
from app.services.bill_calculator  import calculate_bill
from app.services.solar_calculator import calculate_solar
from app.services.co2_calculator   import calculate_co2
from app.services.netmeter_service import calculate_netmeter

router = APIRouter(prefix="/calculate", tags=["Calculators"])


# ── Step 2: NEPRA Bill Calculator ────────────────────────────
@router.post(
    "/bill",
    response_model = BillBreakdown,
    summary        = "Calculate full NEPRA electricity bill",
    description    = """
Calculate a Pakistani residential electricity bill using NEPRA B-1
**block tariff** (FY 2024-25).

**Block tariff rule**: All units billed at the rate of the highest
slab crossed. E.g., 250 units → all 250 at Rs 12.15/kWh (Slab 3).

**Charges included**:
- Energy charge (units × slab rate)
- Fuel Cost Adjustment (FCA)
- GST 17%
- Electricity Duty 1.5%
- NJ Surcharge 0.43%
- Meter Rent (Rs 40)
- TV License Fee (Rs 35, optional)
""",
)
def bill_calculator(body: BillInput) -> BillBreakdown:
    try:
        return calculate_bill(
            units           = body.units,
            fca_per_unit    = body.fca_per_unit,
            include_tv_fee  = body.include_tv_fee,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── Step 3: Solar System Calculator ──────────────────────────
@router.post(
    "/solar",
    response_model = SolarResult,
    summary        = "Size a solar system + calculate full ROI",
    description    = """
Calculates the recommended solar system size and complete financial
analysis for a Pakistani household.

**Formula**:
`required_kW = (daily_load × safety_margin) / (PSH × efficiency)`

**Output includes**:
- System size (kW), panel count, roof area needed
- Monthly and annual savings
- Payback period, 10-yr and 25-yr ROI
- Bill before vs after solar comparison
""",
)
def solar_calculator(body: SolarInput) -> SolarResult:
    try:
        return calculate_solar(
            city               = body.city,
            appliances         = body.appliances,
            manual_monthly_kwh = body.manual_monthly_kwh,
            efficiency         = body.efficiency,
            safety_margin      = body.safety_margin,
            panel_watt         = body.panel_watt,
            cost_per_kw        = body.cost_per_kw,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── Step 4: CO2 / Environmental Impact ───────────────────────
@router.post(
    "/co2",
    response_model = CO2Result,
    summary        = "Calculate CO2 avoided and environmental equivalents",
    description    = """
Calculates the annual environmental benefit of switching to solar.

**Constants used**:
- Pakistan grid emission factor: **0.46 kg CO₂/kWh** (NEPRA 2023)
- One tree absorbs: **21.77 kg CO₂/year**
- Average car emits: **4,600 kg CO₂/year**
""",
)
def co2_calculator(body: CO2Input) -> CO2Result:
    try:
        return calculate_co2(body.monthly_kwh)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── Step 5: Net Metering ──────────────────────────────────────
@router.post(
    "/netmeter",
    response_model = NetMeterResult,
    summary        = "12-month net metering earnings forecast",
    description    = """
Calculates monthly solar generation vs household consumption and
estimates NEPRA buy-back income for surplus units exported to the grid.

**NEPRA buy-back rate**: Rs 19.32/kWh (FY 2024-25, all DISCOs)

**Per month**:
- Generated = system_kW × PSH × efficiency × seasonal irradiance factor
- Consumed  = monthly_kWh × seasonal load factor
- Surplus   = max(0, generated − consumed) → exported → income
- Saving    = self-consumed solar × avoided grid rate
""",
)
def netmeter_calculator(body: NetMeterInput) -> NetMeterResult:
    try:
        return calculate_netmeter(body)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── Full Report (all-in-one call for PDF generation) ─────────
@router.post(
    "/full-report",
    response_model = FullReportResult,
    summary        = "Run all calculators in one request (for PDF report)",
    description    = """
Convenience endpoint that runs all four calculators in one call.
Used by the frontend PDF report generator to get all data at once.
""",
)
def full_report(body: FullReportInput) -> FullReportResult:
    try:
        solar = calculate_solar(
            city               = body.city,
            appliances         = body.appliances,
            manual_monthly_kwh = body.monthly_kwh,
            efficiency         = body.efficiency,
            safety_margin      = body.safety_margin,
            panel_watt         = body.panel_watt,
            cost_per_kw        = body.cost_per_kw,
            fca_per_unit       = body.fca_per_unit,
        )

        monthly_kwh = solar.monthly_kwh
        system_kw   = body.system_kw or solar.system_kw

        bill_before = calculate_bill(monthly_kwh,          body.fca_per_unit)
        grid_after  = max(monthly_kwh - solar.daily_generation * 30, 1.0)
        bill_after  = calculate_bill(grid_after,           body.fca_per_unit)

        co2 = calculate_co2(monthly_kwh)

        nm  = calculate_netmeter(NetMeterInput(
            system_kw   = system_kw,
            city        = body.city,
            monthly_kwh = monthly_kwh,
            efficiency  = body.efficiency,
        ))

        return FullReportResult(
            solar       = solar,
            bill_before = bill_before,
            bill_after  = bill_after,
            co2         = co2,
            netmeter    = nm,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))
