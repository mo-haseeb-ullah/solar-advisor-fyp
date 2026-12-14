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
from app.services.bill_calculator import _load_tariff_config, legacy_fca_rate

router = APIRouter(prefix="/tariff", tags=["Tariff Reference"])

_DATA = Path(__file__).parent.parent / "data"


@router.get("/slabs", summary="NEPRA residential tariff slabs (FY 2024-25 baseline)")
def get_tariff_slabs():
    """
    Returns the configured NEPRA residential electricity tariff
    including energy slabs, fixed charges, taxes, and net metering rate.
    """
    return _load_tariff_config()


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


@router.get("/fca", summary="Legacy fuel adjustment assumption")
def get_fca():
    """
    Returns the fuel adjustment used for legacy estimates.
    In production this would be updated monthly from NEPRA notifications.
    """
    return {
        "fca_per_kwh": legacy_fca_rate(),
        "month": "2024-25 average",
        "source": "Configured legacy estimate",
        "note": "FCA changes every month. This default applies only to the FY 2024-25 baseline.",
    }
