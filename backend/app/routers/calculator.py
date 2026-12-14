# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — CALCULATOR ROUTES (Steps 2-5)
#
# POST /calculate/bill       → NEPRA bill breakdown
# POST /calculate/solar      → system sizing + full ROI
# POST /calculate/co2        → environmental impact
# POST /calculate/netmeter   → 12-month net metering earnings
# POST /calculate/full-report → all of the above in one call
# ═══════════════════════════════════════════════════════════
from fastapi import APIRouter, Depends, HTTPException
from app.database import get_optional_db
from app.schemas.calculator import (
    BillAmountInput, BillAmountEstimate, BillInput, BillBreakdown, ResidentialBaseInput, ResidentialBaseResult,
    SolarInput, SolarResult,
    RoofInput, RoofEndpointResult,
    CO2Input,   CO2Result,
    NetMeterInput, NetMeterResult,
    FullReportInput, FullReportResult,
    CostEstimateInput, CostEstimateResult, InstallationPriceInput, InstallationPriceResult,
    BatteryBackupInput, BatteryBackupResult,
    SystemComparisonInput, SystemComparisonResult,
)
from app.services.bill_calculator  import calculate_bill, calculate_residential_base, estimate_units_from_amount
from app.services.solar_calculator import calculate_solar
from app.services.co2_calculator   import calculate_co2
from app.services.netmeter_service import calculate_netmeter
from app.services.cost_calculator  import calculate_cost_estimate, installation_price
from app.services.battery_calculator import calculate_battery_backup
from app.services.system_comparison import compare_solar_systems
from app.services.market_catalogue import Catalogue, market_records

router = APIRouter(prefix="/calculate", tags=["Calculators"])


@router.get("/catalogue/{kind}")
def catalogue(kind: Catalogue):
    return market_records(kind)


# ── Step 2: NEPRA / LESCO Bill Calculator ────────────────────
@router.post(
    "/bill",
    response_model = BillBreakdown,
    summary        = "Calculate official LESCO A-1(a) / A-1(b) ToU or legacy residential electricity bill",
    description    = """
Calculates a Pakistani residential electricity bill from centralized `tariff_slabs.json`:

- **Official Verified Non-ToU (`tariff_profile="lesco_a1a_sro279_2026"`)**:
  LESCO Residential Non-ToU `A-1(a)` (`< 5 kW`) for billing months `2026-09` to `2026-11`,
  notified under **GoP S.R.O. 279(I)/2026** (modifying **S.R.O. 46(I)/2026**) and **NEPRA S.R.O. 1501(I)/2026**
  (2nd Quarter CY 2026 QTA `Rs. 0.5194/kWh`), cross-verified against LESCO's official Bill Estimator.
  Never infers 6-month Protected eligibility from a single month (`<= 200 kWh` requires explicit `protection_status`).
- **Official Verified Time-of-Use (`tariff_profile="lesco_a1b_tou_sro279_2026"`)**:
  LESCO Residential Time-of-Use `A-1(b)` (`>= 5 kW`) for billing months `2026-09` to `2026-11`,
  using explicit Peak kWh (`Rs. 46.85/kWh`), Off-Peak kWh (`Rs. 34.53/kWh`), demand-based Fixed Charge
  (`max(50% sanctioned load, MDI) × Rs. 675/kW/month`), FC-Surcharge (`Rs. 3.23/kWh`), QTA (`Rs. 0.5194/kWh`),
  Punjab ED (`1.5%`), GST (`18%`), and Section 235 Filer/Non-Filer Advance Income Tax (`7.5%` if `>= Rs. 25,000`).
  Excludes lagged monthly FCA from the Ex-FPA total until tax-base handling is verified.
- **Legacy Compatibility Estimate (`tariff_profile="legacy_block_estimate"`)**:
  Preserved default when official schedule fields are omitted so existing solar/net-metering calculators remain unaffected.
""",
)
def bill_calculator(body: BillInput, db=Depends(get_optional_db)) -> BillBreakdown:
    try:
        is_tou_req = (
            (body.tariff_profile or "").strip() == "lesco_a1b_tou_sro279_2026"
            or (
                not body.tariff_profile
                and (
                    (body.tariff_category or "").strip().upper().replace(" ", "") in {"A-1B", "A-1(B)", "A1B", "A1(03)", "A-1B(03)"}
                    or body.peak_units is not None
                    or body.offpeak_units is not None
                )
            )
        )
        if not is_tou_req and (body.units is None or body.units <= 0):
            raise ValueError("Monthly electricity units (kWh) must be greater than 0.")
        return calculate_bill(
            units              = body.units,
            fca_per_unit       = body.fca_per_unit,
            include_tv_fee     = body.include_tv_fee,
            actual_bill_pkr    = body.actual_bill_pkr,
            tariff_profile     = body.tariff_profile,
            provider           = body.provider,
            tariff_category    = body.tariff_category,
            billing_month      = body.billing_month,
            sanctioned_load_kw = body.sanctioned_load_kw,
            protection_status  = body.protection_status,
            peak_units         = body.peak_units,
            offpeak_units      = body.offpeak_units,
            mdi_kw             = body.mdi_kw,
            filer_status       = body.filer_status,
            db                 = db,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.post("/bill/estimate-units", response_model=BillAmountEstimate)
def estimate_bill_units(body: BillAmountInput, db=Depends(get_optional_db)):
    try:
        return estimate_units_from_amount(body.amount_pkr, body.provider, body.billing_month, db)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/bill/base-charges", response_model=ResidentialBaseResult)
def residential_base_charges(body: ResidentialBaseInput) -> ResidentialBaseResult:
    try:
        return calculate_residential_base(body)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


# ── Step 3: Solar System Calculator (FR_10 + FR_03) ──────────
@router.post(
    "/solar",
    response_model = SolarResult,
    summary        = "Physics-backed whole-panel solar sizing using NASA POWER monthly POA climatology",
    description    = """
Calculates whole-panel solar PV sizing using NASA POWER optimal-tilt monthly Plane-of-Array
irradiance (`SI_TILTED_AVG_OPTIMAL`, kWh/m²/day) with 5s timeout, 30-day bounded cache,
and sourced snapshot fallback:

- **Monthly yield**: `POA_opt[m] × days[m] × installed_dc_kwp × PR` (default `PR = 0.76`)
- **Whole-panel sizing**: `ceil(required_dc_kwp × 1000 / panel_watt)` (default `585W`)
- **Separation of capacities**: Required DC `kWp` vs Installed Panel DC `kWp` vs Nominal AC Inverter `kW`
- **Lowest production month & monthly shortfall** under the same constant daily load assumption
- **Unknown cities** are rejected explicitly with HTTP 422.
""",
)
def solar_calculator(body: SolarInput) -> SolarResult:
    try:
        return calculate_solar(
            city               = body.city,
            appliances         = body.appliances,
            manual_monthly_kwh = body.manual_monthly_kwh,
            bill_history       = body.bill_history,
            sizing_target      = body.sizing_target,
            performance_ratio  = body.performance_ratio,
            efficiency         = body.efficiency,
            safety_margin      = body.safety_margin,
            panel_watt         = body.panel_watt,
            cost_per_kw        = body.cost_per_kw,
            use_demo_fallback  = body.use_demo_fallback,
            roof_area_sqft     = body.roof_area_sqft,
            roof_length_ft     = body.roof_length_ft,
            roof_width_ft      = body.roof_width_ft,
            roof_type          = body.roof_type,
            roof_orientation   = body.roof_orientation,
            roof_shading       = body.roof_shading,
            usable_area_ratio  = body.usable_area_ratio,
            panel_length_mm    = body.panel_length_mm,
            panel_width_mm     = body.panel_width_mm,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── FR_04: Roof Feasibility Planning ─────────────────────────
@router.post(
    "/roof",
    response_model = RoofEndpointResult,
    summary        = "Evaluate roof area fit, orientation/shading sensitivity, and roof-constrained yield & CO2",
    description    = """
Evaluates rooftop solar feasibility using referenced datasheet module dimensions (or explicit mm dimensions),
documented Ground Coverage Ratio (GCR: 0.60 flat concrete roof, 0.75 shed/pitched), labeled orientation &
shading sensitivity multipliers (applied once on top of base PR without double-counting), and the exact
same 365-day NASA POWER monthly yield model as `/calculate/solar`.
""",
)
def roof_calculator(body: RoofInput) -> RoofEndpointResult:
    try:
        if body.roof_area_sqft is None and body.roof_length_ft is None and body.roof_width_ft is None:
            raise ValueError("Provide either roof_area_sqft or both roof_length_ft and roof_width_ft.")
        solar = calculate_solar(
            city               = body.city,
            appliances         = body.appliances,
            manual_monthly_kwh = body.manual_monthly_kwh,
            performance_ratio  = body.performance_ratio,
            safety_margin      = body.safety_margin,
            panel_watt         = body.panel_watt,
            use_demo_fallback  = body.use_demo_fallback,
            roof_area_sqft     = body.roof_area_sqft,
            roof_length_ft     = body.roof_length_ft,
            roof_width_ft      = body.roof_width_ft,
            roof_type          = body.roof_type,
            roof_orientation   = body.orientation,
            roof_shading       = body.shading,
            usable_area_ratio  = body.usable_area_ratio,
            panel_length_mm    = body.panel_length_mm,
            panel_width_mm     = body.panel_width_mm,
        )
        assert solar.roof_feasibility is not None
        assert solar.co2_impact is not None
        return RoofEndpointResult(
            city=solar.city,
            required_dc_kwp=solar.required_dc_kwp,
            required_panels=solar.panel_count,
            annual_load_kwh=solar.annual_load_kwh,
            roof=solar.roof_feasibility,
            co2_impact=solar.co2_impact,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── Step 4: CO2 / Environmental Impact (FR_08) ───────────────
@router.post(
    "/co2",
    response_model = CO2Result,
    summary        = "Calculate CO2e avoided using verified Ember Pakistan generation-basis factor",
    description    = """
Calculates the annual environmental benefit of solar generation using the single backend source of truth:

- **Pakistan grid emission factor:** **0.336 kg CO₂e/kWh** (`336 gCO₂e/kWh`)
- **Source & scope:** Ember Yearly Electricity Data — Pakistan (2024 full-year **generation-basis** grid average; 2025 preliminary: `310 gCO₂e/kWh`).
- **Displaced grid-energy assumption:** When `annual_load_kwh` is provided alongside `annual_generation_kwh`, conservative displaced grid energy is capped at `min(annual_generation_kwh, annual_load_kwh)` so exported surplus is not automatically claimed as 1:1 grid displacement without dispatch evidence.
- **Indicative US EPA analogies:** Mature urban tree (`21.77 kg CO₂/yr`) and average US passenger vehicle (`4,600 kg CO₂/yr`), explicitly labeled as indicative.
""",
)
def co2_calculator(body: CO2Input) -> CO2Result:
    try:
        return calculate_co2(
            monthly_kwh=body.monthly_kwh,
            annual_generation_kwh=body.annual_generation_kwh,
            annual_load_kwh=body.annual_load_kwh,
            is_roof_constrained=body.is_roof_constrained,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── FR_05 / UC-07: Cost, Savings, Payback & Lifecycle Economics ─
@router.post("/cost/installation", response_model=InstallationPriceResult)
def price_selected_installation(body: InstallationPriceInput):
    """Price a sized array independently of the household electricity tariff."""
    try:
        return installation_price(body)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post(
    "/cost",
    response_model = CostEstimateResult,
    summary        = "Calculate itemized/user CapEx, official before/after bills, payback & 25-yr lifecycle net savings",
    description    = """
Authoritative FR_05 / UC-07 financial engine reusing:
- NASA POWER + FR_03/FR_04 roof-feasible 12-month generation
- Official LESCO A-1(a) bill calculator (S.R.O. 279(I)/2026 + S.R.O. 1501(I)/2026, preserving fixed charges)
- Strict monthly energy conservation (`self_use + export == generation`, `self_use + import == consumption`)
  with explicit self-use denominator (`generation` or `consumption`)
- Default Rs. 0/kWh export revenue (`no_export_credit`) or clearly labeled user-entered export scenarios
- Dated Q4 2026 itemized CapEx or user-supplied turnkey CapEx, simple payback / no-payback, and 25-year
  lifecycle net savings with PV degradation, annual O&M, and inverter replacement.
""",
)
def cost_calculator(body: CostEstimateInput, db=Depends(get_optional_db)) -> CostEstimateResult:
    try:
        return calculate_cost_estimate(body, db=db)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── FR_06: Battery Backup Planner ────────────────────────────
@router.post(
    "/battery",
    response_model = BatteryBackupResult,
    summary        = "Size backup battery bank from critical appliance active load and backup duration",
    description    = """
Authoritative FR_06 battery backup planner:
- Sizes pre-loss AC energy strictly from selected critical appliance active power × duty factor × requested backup hours.
- Evaluates sourced representative Pakistan battery configurations (51.2V/100Ah LFP, 48V/24V 12V/200Ah tall tubular lead-acid, 48V AGM/Gel) enforcing valid series-string unit multiples.
- Separates nameplate DC kWh vs usable AC kWh (DoD × discharge-path efficiency), continuous W/kW, and startup surge W vs VA (never conflated).
- Evaluates modeled continuous/surge adequacy only when matching inputs are provided and labels uncertainty without claiming verified equipment compatibility.
- Prices via dated Q4 2026 indicative ranges or user-supplied quotes; omits fabricated flat-tariff savings.
""",
)
def battery_calculator(body: BatteryBackupInput) -> BatteryBackupResult:
    try:
        return calculate_battery_backup(body)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# ── FR_07: Standalone Solar System Comparison ────────────────
@router.post(
    "/compare",
    response_model = SystemComparisonResult,
    summary        = "Compare 2 to 3 distinct solar system configurations side by side",
    description    = """
Authoritative FR_07 side-by-side comparison engine reusing:
- Shared NASA POWER monthly POA irradiance + PR (`solar_calculator.py`)
- Whole-panel DC kWp sizing with conceptual nominal AC inverter labeling
- Optional shared roof constraints (never inferred when omitted)
- Authoritative LESCO A-1(a) tariff, CapEx, simple payback / no-payback, and 25-year lifecycle net savings & ROI (`cost_calculator.py`)
- Graceful production-only comparison with explicit unavailable cost metrics when tariff coverage is unsupported.
""",
)
def system_comparison(body: SystemComparisonInput, db=Depends(get_optional_db)) -> SystemComparisonResult:
    try:
        return compare_solar_systems(body, db=db)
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

        co2 = solar.co2_impact or calculate_co2(
            annual_generation_kwh=solar.annual_yield_kwh,
            annual_load_kwh=solar.annual_load_kwh,
        )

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
