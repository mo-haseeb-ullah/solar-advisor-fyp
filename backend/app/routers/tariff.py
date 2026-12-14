# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — TARIFF REFERENCE ROUTES (Step 6)
#
# GET /tariff/slabs   → NEPRA residential slab table
# GET /tariff/cities  → all cities with PSH + DISCO name
# GET /tariff/fca     → current Fuel Cost Adjustment info
# ═══════════════════════════════════════════════════════════
import json
from pathlib import Path
from fastapi import APIRouter

router = APIRouter(prefix="/tariff", tags=["Tariff Reference"])

_DATA = Path(__file__).parent.parent / "data"


@router.get("/slabs", summary="NEPRA residential tariff slabs (FY 2024-25 baseline)")
def get_tariff_slabs():
    """
    Returns the configured NEPRA residential electricity tariff
    including energy slabs, fixed charges, taxes, and net metering rate.
    """
    return json.loads((_DATA / "tariff_slabs.json").read_text(encoding="utf-8"))


@router.get("/cities", summary="Pakistani cities with Peak Sun Hours and DISCO")
def get_cities():
    """
    Returns all supported cities with:
    - psh (Peak Sun Hours) — key for solar sizing
    - disco — the electricity distribution company serving that city
    """
    return json.loads((_DATA / "cities.json").read_text(encoding="utf-8"))


@router.get("/appliances-catalog", summary="Default appliance watt ratings catalog")
def get_appliances_catalog():
    """
    Reference catalog of common Pakistani household appliances
    with typical wattage, usage hours, and category.
    """
    return json.loads((_DATA / "appliances_catalog.json").read_text(encoding="utf-8"))


@router.get("/fca", summary="Current Fuel Cost Adjustment info")
def get_fca():
    """
    Returns the current FCA value used in bill calculations.
    In production this would be updated monthly from NEPRA notifications.
    """
    return {
        "fca_per_kwh": 3.23,
        "month": "2024-25 average",
        "source": "NEPRA monthly FCA notification",
        "note": "FCA changes every month. This is an approximate average for FY 2024-25.",
    }
