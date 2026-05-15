# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — CO2 ENVIRONMENTAL IMPACT (Step 4)
#
# Pakistan Grid Emission Factor: 0.46 kg CO2/kWh
# Source: NEPRA State of Industry Report 2023
#
# One tree absorbs: ~21.77 kg CO2/year
# Source: US Forest Service / EPA estimate
#
# Average petrol car emits: ~4,600 kg CO2/year
# Source: EPA (adjusted for Pakistani driving patterns)
# ═══════════════════════════════════════════════════════════
from app.schemas.calculator import CO2Input, CO2Result

# Pakistan-specific constants
GRID_EMISSION_FACTOR   = 0.46    # kg CO2 per kWh
TREE_ABSORPTION_KG_YR  = 21.77   # kg CO2 absorbed per tree per year
CAR_EMISSION_KG_YR     = 4_600.0 # kg CO2 emitted per average car per year


def calculate_co2(monthly_kwh: float) -> CO2Result:
    """
    Calculate the annual environmental impact of going solar.

    Args:
        monthly_kwh: Monthly electricity consumption in kWh.

    Returns:
        CO2Result with CO2 avoided, trees equivalent, cars off road.
    """
    annual_kwh          = round(monthly_kwh * 12, 2)
    kg_co2_per_year     = round(annual_kwh * GRID_EMISSION_FACTOR, 2)
    tonnes_co2_per_year = round(kg_co2_per_year / 1000, 3)
    trees_equivalent    = int(kg_co2_per_year / TREE_ABSORPTION_KG_YR)
    cars_off_road       = round(kg_co2_per_year / CAR_EMISSION_KG_YR, 2)

    return CO2Result(
        annual_kwh          = annual_kwh,
        kg_co2_per_year     = kg_co2_per_year,
        tonnes_co2_per_year = tonnes_co2_per_year,
        trees_equivalent    = trees_equivalent,
        cars_off_road       = cars_off_road,
        kg_formatted        = f"{kg_co2_per_year:,.0f} kg CO₂/year",
        trees_label         = f"Equivalent to planting {trees_equivalent:,} trees",
        cars_label          = f"Equivalent to taking {cars_off_road:.1f} cars off the road",
    )
