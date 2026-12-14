# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — NASA POWER CLIMATOLOGY DATA PROVIDER (FR_10)
#
# Separated data-provider layer for solar irradiance climatology.
# Queries NASA POWER temporal/climatology/point API for verified
# optimal-tilt Plane-of-Array (POA) irradiance:
#   - SI_TILTED_AVG_OPTIMAL      (kWh/m^2/day, 12 months + ANN)
#   - SI_TILTED_AVG_OPTIMAL_ANG  (degrees, optimal South tilt)
#   - ALLSKY_SFC_SW_DWN          (kWh/m^2/day, horizontal GHI)
#   - T2M                        (deg C, 2m air temperature)
#
# Guarantees:
#   1. Explicit 5-second HTTP timeout (never hangs request threads).
#   2. Bounded in-memory LRU + TTL cache (max 64 entries, 30-day TTL).
#   3. Sourced snapshot fallback from backend/app/data/cities.json.
#   4. Explicit retrieval_status distinction:
#        - "nasa_power_live"
#        - "nasa_power_cached"
#        - "nasa_snapshot_fallback"
#   5. Unknown cities raise UnknownCityError (never silently defaulted).
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import json
import math
import os
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Optional

import httpx

NASA_POWER_CLIMATOLOGY_URL = "https://power.larc.nasa.gov/api/temporal/climatology/point"
NASA_POWER_PARAMETERS = "ALLSKY_SFC_SW_DWN,SI_EF_TILTED_SURFACE,T2M"
NASA_POWER_TIMEOUT_SECONDS = 5.0
CACHE_MAX_ENTRIES = 64
CACHE_TTL_SECONDS = 30 * 24 * 3600  # 30 days

MONTH_NAMES: tuple[str, ...] = (
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
)
MONTH_KEYS: tuple[str, ...] = (
    "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
    "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
)
DAYS_PER_MONTH: tuple[int, ...] = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)

_CITIES_PATH = Path(__file__).parent.parent / "data" / "cities.json"
_CITIES: dict[str, dict] = {
    c["name"]: c for c in json.loads(_CITIES_PATH.read_text(encoding="utf-8"))
}
_CITIES_LOWER: dict[str, str] = {name.lower(): name for name in _CITIES}


class UnknownCityError(ValueError):
    """Raised when a requested city is not in the supported Pakistan city registry."""


@dataclass(frozen=True)
class IrradianceProfile:
    city: str
    province: str
    disco: str
    latitude: float
    longitude: float
    retrieval_status: str  # "nasa_power_live" | "nasa_power_cached" | "nasa_snapshot_fallback"
    dataset: str
    api_version: str
    climatology_range: str
    parameter: str
    units: str
    optimal_tilt_deg: float
    optimal_orientation: str
    poa_optimal_annual: float
    poa_optimal_monthly: tuple[float, ...]
    ghi_annual: float
    t2m_annual_c: Optional[float] = None
    snapshot_date: Optional[str] = None
    fallback_reason: Optional[str] = None

    @property
    def annual_poa_kwh_m2(self) -> float:
        """Exact 365-day annual Plane-of-Array irradiation (kWh/m^2/year)."""
        return sum(
            poa * days
            for poa, days in zip(self.poa_optimal_monthly, DAYS_PER_MONTH)
        )


# Bounded LRU + TTL cache: key = canonical city name -> (expires_at_epoch, IrradianceProfile)
_CACHE_LOCK = threading.Lock()
_IRRADIANCE_CACHE: OrderedDict[str, tuple[float, IrradianceProfile]] = OrderedDict()


def list_supported_cities() -> list[str]:
    """Return sorted list of supported city names."""
    return sorted(_CITIES.keys())


def clear_irradiance_cache() -> None:
    """Clear the bounded in-memory NASA POWER cache (primarily for tests)."""
    with _CACHE_LOCK:
        _IRRADIANCE_CACHE.clear()


def get_cache_stats() -> dict[str, int]:
    """Return bounded cache occupancy and limits."""
    with _CACHE_LOCK:
        return {
            "entries": len(_IRRADIANCE_CACHE),
            "max_entries": CACHE_MAX_ENTRIES,
            "ttl_seconds": CACHE_TTL_SECONDS,
        }


def _resolve_city_entry(city: str) -> tuple[str, dict]:
    clean = (city or "").strip()
    if not clean:
        raise UnknownCityError(
            "City is required. Supported cities: " + ", ".join(list_supported_cities())
        )
    canonical = _CITIES_LOWER.get(clean.lower())
    if not canonical:
        raise UnknownCityError(
            f"Unsupported city '{clean}'. Supported cities: " + ", ".join(list_supported_cities())
        )
    return canonical, _CITIES[canonical]


def _cache_get(city: str) -> Optional[IrradianceProfile]:
    now = time.time()
    with _CACHE_LOCK:
        entry = _IRRADIANCE_CACHE.get(city)
        if entry is None:
            return None
        expires_at, profile = entry
        if expires_at <= now:
            _IRRADIANCE_CACHE.pop(city, None)
            return None
        _IRRADIANCE_CACHE.move_to_end(city)
        return replace(profile, retrieval_status="nasa_power_cached", fallback_reason=None)


def _cache_put(city: str, profile: IrradianceProfile, ttl_seconds: int = CACHE_TTL_SECONDS) -> None:
    expires_at = time.time() + ttl_seconds
    with _CACHE_LOCK:
        _IRRADIANCE_CACHE[city] = (expires_at, profile)
        _IRRADIANCE_CACHE.move_to_end(city)
        while len(_IRRADIANCE_CACHE) > CACHE_MAX_ENTRIES:
            _IRRADIANCE_CACHE.popitem(last=False)


def _validate_monthly_series(raw_map: dict, param_name: str) -> tuple[float, ...]:
    values: list[float] = []
    for mk in MONTH_KEYS:
        val = raw_map.get(mk)
        if val is None or not isinstance(val, (int, float)):
            raise ValueError(f"NASA POWER missing {param_name}[{mk}]")
        fval = float(val)
        if not math.isfinite(fval) or fval <= 0.0 or fval <= -900.0:
            raise ValueError(f"NASA POWER invalid {param_name}[{mk}]={fval}")
        values.append(round(fval, 4))
    return tuple(values)


def _parse_nasa_response(canonical: str, entry: dict, payload: dict) -> IrradianceProfile:
    props = payload.get("properties") or {}
    params = props.get("parameter") or {}
    header = payload.get("header") or {}

    poa_map = params.get("SI_TILTED_AVG_OPTIMAL")
    if not isinstance(poa_map, dict):
        raise ValueError("NASA POWER response missing SI_TILTED_AVG_OPTIMAL")

    poa_monthly = _validate_monthly_series(poa_map, "SI_TILTED_AVG_OPTIMAL")
    poa_ann = poa_map.get("ANN")
    if isinstance(poa_ann, (int, float)) and math.isfinite(poa_ann) and poa_ann > 0:
        poa_annual = round(float(poa_ann), 4)
    else:
        poa_annual = round(
            sum(v * d for v, d in zip(poa_monthly, DAYS_PER_MONTH)) / 365.0, 4
        )

    ang_map = params.get("SI_TILTED_AVG_OPTIMAL_ANG") or {}
    raw_tilt = ang_map.get("ANN")
    if isinstance(raw_tilt, (int, float)) and math.isfinite(raw_tilt) and 0.0 <= raw_tilt <= 90.0:
        optimal_tilt = round(float(raw_tilt), 2)
    else:
        optimal_tilt = float(entry["nasa_climatology"]["optimal_tilt_deg"])

    ort_map = params.get("SI_TILTED_AVG_OPTIMAL_ANG_ORT") or {}
    optimal_orientation = str(ort_map.get("ANN") or "S")

    ghi_map = params.get("ALLSKY_SFC_SW_DWN") or {}
    raw_ghi = ghi_map.get("ANN")
    ghi_annual = (
        round(float(raw_ghi), 4)
        if isinstance(raw_ghi, (int, float)) and math.isfinite(raw_ghi) and raw_ghi > 0
        else float(entry["nasa_climatology"]["ghi_annual"])
    )

    t2m_map = params.get("T2M") or {}
    raw_t2m = t2m_map.get("ANN")
    t2m_annual = (
        round(float(raw_t2m), 2)
        if isinstance(raw_t2m, (int, float)) and math.isfinite(raw_t2m) and raw_t2m > -900.0
        else entry["nasa_climatology"].get("t2m_annual_c")
    )

    api_meta = header.get("api") or {}
    api_version = str(api_meta.get("version") or entry["nasa_climatology"].get("api_version", "v2"))
    clim_range = str(header.get("range") or entry["nasa_climatology"].get("range", ""))

    return IrradianceProfile(
        city=canonical,
        province=str(entry.get("province", "")),
        disco=str(entry.get("disco", "")),
        latitude=float(entry["lat"]),
        longitude=float(entry["lon"]),
        retrieval_status="nasa_power_live",
        dataset="NASA POWER RE Climatology",
        api_version=api_version,
        climatology_range=clim_range,
        parameter="SI_TILTED_AVG_OPTIMAL",
        units="kWh/m^2/day",
        optimal_tilt_deg=optimal_tilt,
        optimal_orientation=optimal_orientation,
        poa_optimal_annual=poa_annual,
        poa_optimal_monthly=poa_monthly,
        ghi_annual=ghi_annual,
        t2m_annual_c=t2m_annual,
        snapshot_date=entry["nasa_climatology"].get("snapshot_date"),
        fallback_reason=None,
    )


def _snapshot_profile(canonical: str, entry: dict, reason: str) -> IrradianceProfile:
    snap = entry.get("nasa_climatology")
    if not isinstance(snap, dict) or len(snap.get("poa_optimal_monthly", [])) != 12:
        raise RuntimeError(f"Missing sourced NASA climatology snapshot for {canonical}")

    return IrradianceProfile(
        city=canonical,
        province=str(entry.get("province", "")),
        disco=str(entry.get("disco", "")),
        latitude=float(entry["lat"]),
        longitude=float(entry["lon"]),
        retrieval_status="nasa_snapshot_fallback",
        dataset=str(snap.get("dataset", "NASA POWER RE Climatology")),
        api_version=str(snap.get("api_version", "v2.10.2")),
        climatology_range=str(snap.get("range", "")),
        parameter=str(snap.get("parameter", "SI_TILTED_AVG_OPTIMAL")),
        units=str(snap.get("units", "kWh/m^2/day")),
        optimal_tilt_deg=float(snap["optimal_tilt_deg"]),
        optimal_orientation=str(snap.get("optimal_orientation", "S")),
        poa_optimal_annual=float(snap["poa_optimal_annual"]),
        poa_optimal_monthly=tuple(float(v) for v in snap["poa_optimal_monthly"]),
        ghi_annual=float(snap["ghi_annual"]),
        t2m_annual_c=snap.get("t2m_annual_c"),
        snapshot_date=snap.get("snapshot_date"),
        fallback_reason=reason,
    )


def _fetch_live_nasa_power(lat: float, lon: float, timeout: float = NASA_POWER_TIMEOUT_SECONDS) -> dict:
    """Perform a bounded HTTP GET against the NASA POWER Climatology point API."""
    params = {
        "parameters": NASA_POWER_PARAMETERS,
        "community": "RE",
        "longitude": f"{lon:.4f}",
        "latitude": f"{lat:.4f}",
        "format": "JSON",
    }
    response = httpx.get(
        NASA_POWER_CLIMATOLOGY_URL,
        params=params,
        timeout=timeout,
        headers={"User-Agent": "SolarAdvisorFYP/2.0 (UOL-FYP)"},
    )
    response.raise_for_status()
    return response.json()


def _live_fetch_enabled_by_env() -> bool:
    raw = os.getenv("SOLAR_ADVISOR_NASA_LIVE", "1").strip().lower()
    return raw not in {"0", "false", "no", "off"}


def get_city_irradiance(
    city: str,
    allow_live: Optional[bool] = None,
    timeout: float = NASA_POWER_TIMEOUT_SECONDS,
) -> IrradianceProfile:
    """
    Retrieve 12-month optimal-tilt POA irradiance climatology for a supported Pakistani city.

    Order of resolution:
      1. Validate city against supported registry (UnknownCityError if unsupported).
      2. Bounded in-memory LRU/TTL cache hit -> retrieval_status="nasa_power_cached".
      3. Live NASA POWER API fetch (5s timeout) -> stores in cache, returns "nasa_power_live".
      4. Sourced snapshot fallback from cities.json -> returns "nasa_snapshot_fallback".
    """
    canonical, entry = _resolve_city_entry(city)

    cached = _cache_get(canonical)
    if cached is not None:
        return cached

    should_fetch_live = _live_fetch_enabled_by_env() if allow_live is None else bool(allow_live)
    if not should_fetch_live:
        return _snapshot_profile(
            canonical,
            entry,
            reason="Live NASA POWER fetch disabled; using sourced local NASA climatology snapshot.",
        )

    try:
        payload = _fetch_live_nasa_power(float(entry["lat"]), float(entry["lon"]), timeout=timeout)
        profile = _parse_nasa_response(canonical, entry, payload)
        _cache_put(canonical, profile)
        return profile
    except Exception as exc:
        reason = f"NASA POWER live fetch failed ({type(exc).__name__}: {exc}); using sourced local snapshot."
        return _snapshot_profile(canonical, entry, reason=reason)
