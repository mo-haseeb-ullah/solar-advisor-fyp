"""Dated Pakistan market records and household battery comparisons."""
import csv
import math
from functools import lru_cache
from pathlib import Path
from typing import Literal

Catalogue = Literal["panels", "batteries", "financing"]
DATA = Path(__file__).resolve().parents[1] / "data"


@lru_cache(maxsize=3)
def market_records(kind: Catalogue) -> list[dict[str, str]]:
    with (DATA / f"market_{kind}.csv").open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
        if kind == "batteries":
            for row in rows:
                row["category_default"] = BATTERY_DEFAULTS.get(row["battery_id"], ("", ""))[1]
        return rows


def has_current_panel_price(row: dict) -> bool:
    return bool(row["price_pkr_per_panel"] and row["price_date"]
                and row["local_availability_status"] != "stale_listing"
                and row["evidence_status"] != "verified_datasheet_price_stale_or_unverified")


BATTERY_DEFAULTS = {
    "bat-dyness-dl5p0c-pro-5p12kwh": (48, "lithium"),
    "bat-knox-powerwall-3p1-2p56kwh": (24, "lithium"),
    "bat-exide-tr2500-230ah": (12, "tubular"),
    "bat-narada-12ndt150-150ah": (12, "vrla"),
    "bat-daewoo-dib225-200ah": (12, "deep-cycle"),
}


def battery_starting_options(energy_kwh: float, load_kw: float, bus: int) -> list[dict]:
    options = []
    for model_id, (voltage, kind) in BATTERY_DEFAULTS.items():
        if kind == "tubular" or (kind == "lithium" and voltage == bus):
            estimate = battery_comparison(model_id, energy_kwh, load_kw, bus)
            if estimate.get("hardware_pkr") is not None:
                options.append(dict(battery_id=model_id, name=estimate["name"], bus=bus, units=estimate["units"],
                                    hardware_pkr=estimate["hardware_pkr"]))
    return options


def battery_comparison(model_id: str, energy_kwh: float, load_kw: float, bus: int | None) -> dict:
    row = next((r for r in market_records("batteries") if r["battery_id"] == model_id), None)
    if row is None:
        raise ValueError("Unknown catalogue battery.")
    lithium = row["chemistry"] == "LFP"
    voltage = float(row["nominal_voltage_v"])
    if not row["usable_energy_kwh_dc"]:
        return {"message": "Usable capacity is missing from the catalogue. Confirm it with your dealer to estimate runtime."}
    if voltage > 60:
        return {"message": "This high-voltage system requires its own inverter and stack sizing."}
    if not lithium and not bus:
        return {
            "message": "The inverter voltage determines how many batteries go in each string. Select it to see runtime and the bank price.",
            "requires_inverter_voltage": True,
        }
    voltage_class = {51.2: 48, 25.6: 24, 12.8: 12}.get(voltage, voltage)
    if lithium and bus and bus != voltage_class:
        return {"message": "This model has a different voltage class from the selected inverter."}
    group = 1 if lithium else int(bus / voltage)
    if group < 1 or (not lithium and group * voltage != bus):
        return {"message": "This combination is outside the supported voltage classes."}
    efficiency = 0.92 if lithium else 0.86 if "VRLA" in row["chemistry"] else 0.85
    unit_energy = float(row["usable_energy_kwh_dc"]) * efficiency
    groups = math.ceil(energy_kwh / (group * unit_energy))
    continuous_kw = float(row["continuous_discharge_kw"] or 0)
    current_limit_kw = voltage * float(row["max_discharge_current_a"] or 0) / 1000
    for limit_kw in (continuous_kw, current_limit_kw):
        if limit_kw > 0:
            groups = max(groups, math.ceil(load_kw / (group * limit_kw * efficiency)))
    count = group * groups
    if model_id == "bat-dyness-ar1p2-1p28kwh" and count > 4:
        return {"message": "This target needs more than the four batteries supported in this 12 V bank. Choose a larger battery or adjust the target."}
    return {
        "name": row["brand"].split(" (")[0] + " " + row["exact_model"],
        "series_units": group, "parallel_groups": groups,
        "bus_voltage_v": bus if bus is not None else int(voltage_class),
        "usable_ac_kwh": count * unit_energy,
        "units": count, "hours": round(count * unit_energy / load_kw, 2),
        "hardware_pkr": count * float(row["hardware_price_pkr"]) if row["hardware_price_pkr"] else None,
        "efficiency_pct": round(efficiency * 100),
    }
