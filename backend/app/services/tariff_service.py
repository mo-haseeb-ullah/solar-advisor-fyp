# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — AUTHORITATIVE TARIFF VERSIONING SERVICE
#
# Single source of truth for:
#   1. Reading the immutable bundled official LESCO A-1(a) baseline
#      (tariff_slabs.json — S.R.O. 279(I)/2026 + S.R.O. 1501(I)/2026).
#   2. Deterministically resolving the active schedule for a requested
#      billing_month (active operator-supplied DB version first, else
#      preserved bundled official baseline, else TariffUnsupportedError).
#   3. Validating, previewing, and atomically activating effective-dated
#      operator-supplied tariff versions with conflict/duplicate guards.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import calendar
import copy
from datetime import datetime, timezone
import hashlib
import json
import math
import re
from typing import Optional

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.tariff_version import TariffVersion
from app.schemas.admin import (
    AdminTariffOverviewResponse,
    BundledBaselineSummary,
    TariffConflictDetail,
    TariffPreviewResponse,
    TariffVersionDraftRequest,
    TariffVersionOut,
)

OFFICIAL_PROFILE_ID = "lesco_a1a_sro279_2026"
OFFICIAL_TOU_PROFILE_ID = "lesco_a1b_tou_sro279_2026"
_SUPPORTED_A1A_CODES = {"A-1A", "A-1(A)", "A1A", "A1(01)", "A-1A(01)"}
_VERSION_CODE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$")
_MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


class TariffValidationError(ValueError):
    """Raised when an operator-supplied tariff draft fails validation."""


class TariffConflictError(ValueError):
    """Raised when activating a duplicate or conflicting tariff version."""

    def __init__(self, message: str, conflicts: Optional[TariffConflictDetail] = None):
        super().__init__(message)
        self.conflicts = conflicts


def _month_to_index(ym: str) -> int:
    year, month = int(ym[:4]), int(ym[5:7])
    return year * 12 + (month - 1)


def _index_to_month(idx: int) -> str:
    year, month_zero = divmod(idx, 12)
    return f"{year:04d}-{month_zero + 1:02d}"


def expand_billing_months(start_ym: str, end_ym: str) -> list[str]:
    start_i = _month_to_index(start_ym)
    end_i = _month_to_index(end_ym)
    return [_index_to_month(i) for i in range(start_i, end_i + 1)]


def month_start_date(ym: str) -> str:
    return f"{ym}-01"


def month_end_date(ym: str) -> str:
    year, month = int(ym[:4]), int(ym[5:7])
    last_day = calendar.monthrange(year, month)[1]
    return f"{year:04d}-{month:02d}-{last_day:02d}"


def get_bundled_lesco_baseline() -> dict:
    """Return a fresh deep copy of the immutable bundled official LESCO A-1(a) schedule."""
    from app.services.bill_calculator import _load_tariff_config

    cfg = _load_tariff_config()
    return copy.deepcopy(cfg["official_schedules"][OFFICIAL_PROFILE_ID])


def get_bundled_lesco_a1b_tou_baseline() -> dict:
    """Return a fresh deep copy of the immutable bundled official LESCO A-1(b) ToU schedule."""
    from app.services.bill_calculator import _load_tariff_config

    cfg = _load_tariff_config()
    return copy.deepcopy(cfg["official_schedules"][OFFICIAL_TOU_PROFILE_ID])


def resolve_lesco_tou_schedule(billing_month: str) -> tuple[dict, dict]:
    """
    Deterministically resolve the bundled official LESCO A-1(b) ToU schedule for `billing_month`.
    Admin operator-supplied versioning remains scoped to A-1(a) in Phase 2, so A-1(b) ToU
    strictly accepts only primary-verified bundled months (2026-09 .. 2026-11).
    """
    from app.services.bill_calculator import TariffUnsupportedError

    baseline = get_bundled_lesco_a1b_tou_baseline()
    supported_months = list(baseline["supported_billing_months"])
    if billing_month in supported_months:
        return baseline, {
            "source_origin": "bundled_official",
            "version_code": OFFICIAL_TOU_PROFILE_ID,
            "effective_from_month": supported_months[0],
            "effective_to_month": supported_months[-1],
            "source_reference": baseline["notification_summary"],
            "source_notes": None,
            "activated_by_email": None,
            "activated_at": None,
        }

    raise TariffUnsupportedError(
        f"Unsupported billing month '{billing_month}' for LESCO A-1(b) ToU. "
        f"Official primary-verified coverage is {supported_months[0]} through {supported_months[-1]} "
        "(S.R.O. 279(I)/2026 + S.R.O. 1501(I)/2026)."
    )


def _canonical_schedule_from_draft(
    draft: TariffVersionDraftRequest,
    baseline: dict,
) -> tuple[dict, str]:
    """
    Validate a TariffVersionDraftRequest against the canonical LESCO A-1(a)
    slab structure and return (canonical_schedule_json, payload_hash).
    """
    norm_provider = (draft.provider or "").strip().upper()
    if norm_provider != "LESCO":
        raise TariffValidationError(
            f"Unsupported provider '{draft.provider}'. Admin tariff management currently supports only LESCO."
        )

    norm_cat = (draft.tariff_category or "").strip().upper().replace(" ", "")
    if norm_cat not in _SUPPORTED_A1A_CODES:
        raise TariffValidationError(
            f"Unsupported tariff_category '{draft.tariff_category}'. Only Residential Non-ToU A-1(a) (< 5 kW) is supported."
        )

    code = (draft.version_code or "").strip()
    if not _VERSION_CODE_RE.match(code):
        raise TariffValidationError(
            "version_code must be 3–64 characters starting with an alphanumeric character "
            "(allowed: letters, digits, '.', '_', '-')."
        )
    if code.lower() == OFFICIAL_PROFILE_ID.lower():
        raise TariffValidationError(
            f"version_code '{code}' is reserved for the bundled official baseline."
        )

    from_m = (draft.effective_from_month or "").strip()
    to_m = (draft.effective_to_month or "").strip()
    if not _MONTH_RE.match(from_m) or not _MONTH_RE.match(to_m):
        raise TariffValidationError("effective_from_month and effective_to_month must be YYYY-MM.")
    if from_m > to_m:
        raise TariffValidationError(
            f"effective_from_month ({from_m}) must be less than or equal to effective_to_month ({to_m})."
        )
    span_months = _month_to_index(to_m) - _month_to_index(from_m) + 1
    if span_months > 24:
        raise TariffValidationError("Effective period span cannot exceed 24 months per version.")

    source_ref = (draft.source_reference or "").strip()
    if len(source_ref) < 3:
        raise TariffValidationError("source_reference must be at least 3 characters describing the tariff source.")

    cleaned_urls: list[str] = []
    for raw_url in draft.source_urls or []:
        u = (raw_url or "").strip()
        if not u:
            continue
        if not (u.startswith("http://") or u.startswith("https://")) or any(ch.isspace() for ch in u):
            raise TariffValidationError(f"Invalid source URL '{raw_url}'. Only http:// or https:// URLs are allowed.")
        cleaned_urls.append(u)

    # Validate protected slabs against canonical LESCO A-1(a) boundaries
    base_prot = baseline["protected_slabs"]
    expected_prot_ids = [s["id"] for s in base_prot]
    got_prot_ids = [s.id for s in draft.protected_slabs]
    if got_prot_ids != expected_prot_ids:
        raise TariffValidationError(
            f"protected_slabs must match canonical IDs in order: {expected_prot_ids}."
        )

    prot_out: list[dict] = []
    for base_slab, inp_slab in zip(base_prot, draft.protected_slabs):
        if not (math.isfinite(inp_slab.rate_per_kwh) and 0 < inp_slab.rate_per_kwh <= 200.0):
            raise TariffValidationError(f"Invalid rate_per_kwh for slab '{inp_slab.id}'.")
        if not (math.isfinite(inp_slab.fixed_per_kw_month) and 0 <= inp_slab.fixed_per_kw_month <= 10000.0):
            raise TariffValidationError(f"Invalid fixed_per_kw_month for slab '{inp_slab.id}'.")
        row = copy.deepcopy(base_slab)
        row["rate_per_kwh"] = round(float(inp_slab.rate_per_kwh), 4)
        row["fixed_per_kw_month"] = round(float(inp_slab.fixed_per_kw_month), 2)
        prot_out.append(row)
    # Keep 1-previous-slab benefit rate synchronized with protected_1_100
    prot_out[1]["previous_slab_rate_per_kwh"] = prot_out[0]["rate_per_kwh"]
    prot_out[1]["previous_slab_cap_units"] = 100

    # Validate unprotected slabs against canonical LESCO A-1(a) boundaries
    base_unprot = baseline["unprotected_slabs"]
    expected_unprot_ids = [s["id"] for s in base_unprot]
    got_unprot_ids = [s.id for s in draft.unprotected_slabs]
    if got_unprot_ids != expected_unprot_ids:
        raise TariffValidationError(
            f"unprotected_slabs must match canonical IDs in order: {expected_unprot_ids}."
        )

    unprot_out: list[dict] = []
    for base_slab, inp_slab in zip(base_unprot, draft.unprotected_slabs):
        if not (math.isfinite(inp_slab.rate_per_kwh) and 0 < inp_slab.rate_per_kwh <= 200.0):
            raise TariffValidationError(f"Invalid rate_per_kwh for slab '{inp_slab.id}'.")
        if not (math.isfinite(inp_slab.fixed_per_kw_month) and 0 <= inp_slab.fixed_per_kw_month <= 10000.0):
            raise TariffValidationError(f"Invalid fixed_per_kw_month for slab '{inp_slab.id}'.")
        row = copy.deepcopy(base_slab)
        row["rate_per_kwh"] = round(float(inp_slab.rate_per_kwh), 4)
        row["fixed_per_kw_month"] = round(float(inp_slab.fixed_per_kw_month), 2)
        unprot_out.append(row)

    c = draft.charges_and_taxes
    for field_name, val in (
        ("fc_surcharge_unprotected_per_kwh", c.fc_surcharge_unprotected_per_kwh),
        ("qta_per_kwh", c.qta_per_kwh),
        ("electricity_duty_percent", c.electricity_duty_percent),
        ("gst_percent", c.gst_percent),
    ):
        if not math.isfinite(val):
            raise TariffValidationError(f"Invalid non-finite value for {field_name}.")

    charges_out = copy.deepcopy(baseline["charges_and_taxes"])
    charges_out["fc_surcharge_unprotected_per_kwh"] = round(float(c.fc_surcharge_unprotected_per_kwh), 4)
    charges_out["qta_per_kwh"] = round(float(c.qta_per_kwh), 4)
    charges_out["qta_sro"] = (c.qta_sro or "Operator-supplied QTA").strip()
    charges_out["electricity_duty_percent"] = round(float(c.electricity_duty_percent), 4)
    charges_out["gst_percent"] = round(float(c.gst_percent), 4)

    schedule_json = {
        "protected_slabs": prot_out,
        "unprotected_slabs": unprot_out,
        "charges_and_taxes": charges_out,
    }
    hash_input = json.dumps(
        {
            "profile_id": OFFICIAL_PROFILE_ID,
            "effective_from_month": from_m,
            "effective_to_month": to_m,
            "schedule_json": schedule_json,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    payload_hash = hashlib.sha256(hash_input.encode("utf-8")).hexdigest()
    return schedule_json, payload_hash


def build_schedule_dict_from_operator_data(
    *,
    baseline: dict,
    version_code: str,
    effective_from_month: str,
    effective_to_month: str,
    source_reference: str,
    source_notes: Optional[str],
    source_urls: list[str],
    schedule_json: dict,
    activated_by_email: str,
    activated_at_iso: str,
) -> tuple[dict, dict]:
    """Merge an operator-supplied schedule onto the immutable LESCO A-1(a) skeleton."""
    sched = copy.deepcopy(baseline)
    eff_from = month_start_date(effective_from_month)
    eff_to = month_end_date(effective_to_month)
    months = expand_billing_months(effective_from_month, effective_to_month)

    sched["effective_from"] = eff_from
    sched["effective_to"] = eff_to
    sched["supported_billing_months"] = months
    sched["effective_period_label"] = f"Operator-Supplied Schedule ({version_code}: {effective_from_month} to {effective_to_month})"
    sched["notification_summary"] = f"Operator-Supplied ({version_code}): {source_reference}"
    sched["regulator_vs_notified_note"] = (
        f"Operator-supplied tariff version '{version_code}' (activated by {activated_by_email} at {activated_at_iso}). "
        "This schedule was entered through the Admin Panel and is NOT the bundled GoP/NEPRA official baseline; "
        "verify against current NEPRA/LESCO Gazette notifications."
    )
    sched["source_urls"] = list(source_urls)
    sched["protected_slabs"] = copy.deepcopy(schedule_json["protected_slabs"])
    sched["unprotected_slabs"] = copy.deepcopy(schedule_json["unprotected_slabs"])
    sched["charges_and_taxes"] = copy.deepcopy(schedule_json["charges_and_taxes"])

    resolution_meta = {
        "source_origin": "operator_supplied",
        "version_code": version_code,
        "effective_from_month": effective_from_month,
        "effective_to_month": effective_to_month,
        "source_reference": source_reference,
        "source_notes": source_notes,
        "activated_by_email": activated_by_email,
        "activated_at": activated_at_iso,
    }
    return sched, resolution_meta


def resolve_lesco_schedule(
    billing_month: str,
    db: Optional[Session] = None,
) -> tuple[dict, dict]:
    """
    Deterministically resolve the LESCO A-1(a) schedule for `billing_month` (YYYY-MM).
      1. Active operator-supplied DB version whose [effective_from_month, effective_to_month]
         contains `billing_month` (ordered deterministically by effective_from_month DESC,
         activated_at DESC, id DESC).
      2. Preserved bundled official baseline (tariff_slabs.json) if `billing_month` is in
         its `supported_billing_months` (2026-09 .. 2026-11).
      3. Otherwise raises TariffUnsupportedError listing all supported months.
    """
    from app.services.bill_calculator import TariffUnsupportedError

    baseline = get_bundled_lesco_baseline()
    active_rows: list[TariffVersion] = []

    if db is not None:
        try:
            active_rows = (
                db.query(TariffVersion)
                .filter(
                    TariffVersion.profile_id == OFFICIAL_PROFILE_ID,
                    TariffVersion.status == "active",
                )
                .order_by(
                    TariffVersion.effective_from_month.desc(),
                    TariffVersion.activated_at.desc(),
                    TariffVersion.id.desc(),
                )
                .all()
            )
        except SQLAlchemyError:
            active_rows = []

    for row in active_rows:
        if row.effective_from_month <= billing_month <= row.effective_to_month:
            act_iso = (
                row.activated_at.replace(tzinfo=timezone.utc).isoformat()
                if row.activated_at and row.activated_at.tzinfo is None
                else (row.activated_at.isoformat() if row.activated_at else "")
            )
            return build_schedule_dict_from_operator_data(
                baseline=baseline,
                version_code=row.version_code,
                effective_from_month=row.effective_from_month,
                effective_to_month=row.effective_to_month,
                source_reference=row.source_reference,
                source_notes=row.source_notes,
                source_urls=list(row.source_urls_json or []),
                schedule_json=row.schedule_json,
                activated_by_email=row.activated_by_email,
                activated_at_iso=act_iso,
            )

    supported_baseline_months = list(baseline["supported_billing_months"])
    if billing_month in supported_baseline_months:
        return baseline, {
            "source_origin": "bundled_official",
            "version_code": OFFICIAL_PROFILE_ID,
            "effective_from_month": supported_baseline_months[0],
            "effective_to_month": supported_baseline_months[-1],
            "source_reference": baseline["notification_summary"],
            "source_notes": None,
            "activated_by_email": None,
            "activated_at": None,
        }

    # Build informative list of all supported months (bundled + active operator versions)
    all_months = set(supported_baseline_months)
    for row in active_rows:
        all_months.update(expand_billing_months(row.effective_from_month, row.effective_to_month))
    sorted_months = sorted(all_months)
    raise TariffUnsupportedError(
        f"Unsupported billing month '{billing_month}'. Official primary-verified LESCO A-1(a) baseline coverage "
        f"is {supported_baseline_months[0]} through {supported_baseline_months[-1]} (S.R.O. 279(I)/2026 + S.R.O. 1501(I)/2026); "
        f"currently supported months: {', '.join(sorted_months)}."
    )


def find_activation_conflicts(
    db: Session,
    *,
    version_code: str,
    effective_from_month: str,
    effective_to_month: str,
    payload_hash: str,
) -> tuple[TariffConflictDetail, list[TariffVersion]]:
    """Detect duplicate version_code, identical active payload, or overlapping active versions."""
    messages: list[str] = []

    dup_code = (
        db.query(TariffVersion)
        .filter(TariffVersion.version_code == version_code)
        .first()
        is not None
    )
    if dup_code:
        messages.append(f"Version code '{version_code}' already exists in activation history.")

    active_rows = (
        db.query(TariffVersion)
        .filter(
            TariffVersion.profile_id == OFFICIAL_PROFILE_ID,
            TariffVersion.status == "active",
        )
        .order_by(TariffVersion.effective_from_month.asc(), TariffVersion.id.asc())
        .all()
    )

    dup_payload = False
    overlapping: list[TariffVersion] = []
    for row in active_rows:
        if (
            row.payload_hash == payload_hash
            and row.effective_from_month == effective_from_month
            and row.effective_to_month == effective_to_month
        ):
            dup_payload = True
            messages.append(
                f"Identical active tariff schedule already exists as '{row.version_code}' "
                f"for {row.effective_from_month}..{row.effective_to_month}."
            )
        if row.effective_from_month <= effective_to_month and row.effective_to_month >= effective_from_month:
            overlapping.append(row)

    if overlapping and not dup_payload:
        overlap_labels = [
            f"{r.version_code} ({r.effective_from_month}..{r.effective_to_month})" for r in overlapping
        ]
        messages.append(
            "Overlaps active operator-supplied version(s): "
            + ", ".join(overlap_labels)
            + ". Enable 'Supersede overlapping active versions' to replace them atomically."
        )

    detail = TariffConflictDetail(
        has_conflict=bool(dup_code or dup_payload or overlapping),
        duplicate_version_code=dup_code,
        duplicate_active_payload=dup_payload,
        overlapping_active_versions=[r.version_code for r in overlapping],
        messages=messages,
    )
    return detail, overlapping


def _serialize_version(row: TariffVersion) -> TariffVersionOut:
    act_iso = (
        row.activated_at.replace(tzinfo=timezone.utc).isoformat()
        if row.activated_at and row.activated_at.tzinfo is None
        else (row.activated_at.isoformat() if row.activated_at else "")
    )
    sup_iso = None
    if row.superseded_at:
        sup_iso = (
            row.superseded_at.replace(tzinfo=timezone.utc).isoformat()
            if row.superseded_at.tzinfo is None
            else row.superseded_at.isoformat()
        )
    sched = row.schedule_json or {}
    return TariffVersionOut(
        id=row.id,
        profile_id=row.profile_id,
        version_code=row.version_code,
        provider=row.provider,
        tariff_category=row.tariff_category,
        effective_from_month=row.effective_from_month,
        effective_to_month=row.effective_to_month,
        effective_from=row.effective_from,
        effective_to=row.effective_to,
        status=row.status,
        source_origin=row.source_origin,
        source_reference=row.source_reference,
        source_notes=row.source_notes,
        source_urls=list(row.source_urls_json or []),
        change_summary=row.change_summary,
        activated_by_email=row.activated_by_email,
        activated_at=act_iso,
        superseded_at=sup_iso,
        superseded_by_version_id=row.superseded_by_version_id,
        protected_slabs=list(sched.get("protected_slabs", [])),
        unprotected_slabs=list(sched.get("unprotected_slabs", [])),
        charges_and_taxes=dict(sched.get("charges_and_taxes", {})),
    )


def get_admin_tariff_overview(db: Session) -> AdminTariffOverviewResponse:
    baseline = get_bundled_lesco_baseline()
    bundled = BundledBaselineSummary(
        profile_id=OFFICIAL_PROFILE_ID,
        provider=baseline["provider"],
        provider_name=baseline["provider_name"],
        category_code=baseline["category_code"],
        category_label=baseline["category_label"],
        source_origin="bundled_official",
        base_tariff_effective_from=baseline["base_tariff_effective_from"],
        effective_from=baseline["effective_from"],
        effective_to=baseline["effective_to"],
        supported_billing_months=list(baseline["supported_billing_months"]),
        effective_period_label=baseline["effective_period_label"],
        notification_summary=baseline["notification_summary"],
        source_urls=list(baseline["source_urls"]),
        protected_slabs=list(baseline["protected_slabs"]),
        unprotected_slabs=list(baseline["unprotected_slabs"]),
        charges_and_taxes=dict(baseline["charges_and_taxes"]),
    )

    rows = (
        db.query(TariffVersion)
        .filter(TariffVersion.profile_id == OFFICIAL_PROFILE_ID)
        .order_by(TariffVersion.activated_at.desc(), TariffVersion.id.desc())
        .all()
    )
    history = [_serialize_version(r) for r in rows]
    active = [v for v in history if v.status == "active"]
    return AdminTariffOverviewResponse(
        bundled_baseline=bundled,
        active_operator_versions=active,
        history=history,
    )


def preview_tariff_version(
    db: Session,
    draft: TariffVersionDraftRequest,
    *,
    operator_email: str,
) -> TariffPreviewResponse:
    """Validate draft, detect conflicts, and compute before/after sample bill without writing to DB."""
    from app.services.bill_calculator import TariffUnsupportedError, calculate_bill

    baseline = get_bundled_lesco_baseline()
    schedule_json, payload_hash = _canonical_schedule_from_draft(draft, baseline)

    sample_month = (draft.sample_billing_month or draft.effective_from_month).strip()
    if not (draft.effective_from_month <= sample_month <= draft.effective_to_month):
        raise TariffValidationError(
            f"sample_billing_month ({sample_month}) must fall within "
            f"{draft.effective_from_month}..{draft.effective_to_month}."
        )

    conflicts, _ = find_activation_conflicts(
        db,
        version_code=draft.version_code.strip(),
        effective_from_month=draft.effective_from_month,
        effective_to_month=draft.effective_to_month,
        payload_hash=payload_hash,
    )

    # Current bill using live resolver (may be None if sample_month is newly added coverage)
    current_bill = None
    current_origin = None
    current_code = None
    try:
        current_bill = calculate_bill(
            units=draft.sample_units,
            tariff_profile=OFFICIAL_PROFILE_ID,
            provider="LESCO",
            tariff_category="A-1a",
            billing_month=sample_month,
            sanctioned_load_kw=draft.sample_load_kw,
            protection_status=draft.sample_protection,
            db=db,
        )
        if current_bill.tariff_meta:
            current_origin = current_bill.tariff_meta.tariff_source_origin
            current_code = current_bill.tariff_meta.tariff_version_code
    except TariffUnsupportedError:
        current_bill = None

    # Proposed bill using the unpersisted draft schedule
    preview_sched, preview_meta = build_schedule_dict_from_operator_data(
        baseline=baseline,
        version_code=draft.version_code.strip(),
        effective_from_month=draft.effective_from_month,
        effective_to_month=draft.effective_to_month,
        source_reference=draft.source_reference.strip(),
        source_notes=(draft.source_notes or "").strip() or None,
        source_urls=[u.strip() for u in (draft.source_urls or []) if u and u.strip()],
        schedule_json=schedule_json,
        activated_by_email=operator_email,
        activated_at_iso="preview-not-activated",
    )
    proposed_bill = calculate_bill(
        units=draft.sample_units,
        tariff_profile=OFFICIAL_PROFILE_ID,
        provider="LESCO",
        tariff_category="A-1a",
        billing_month=sample_month,
        sanctioned_load_kw=draft.sample_load_kw,
        protection_status=draft.sample_protection,
        schedule_override=(preview_sched, preview_meta),
    )

    delta_pkr = None
    delta_pct = None
    if current_bill is not None:
        delta_pkr = round(proposed_bill.total_bill - current_bill.total_bill, 2)
        if current_bill.total_bill > 0:
            delta_pct = round((delta_pkr / current_bill.total_bill) * 100.0, 2)

    return TariffPreviewResponse(
        valid=True,
        sample_billing_month=sample_month,
        sample_units=draft.sample_units,
        sample_load_kw=draft.sample_load_kw,
        sample_protection=draft.sample_protection,
        current_source_origin=current_origin,
        current_version_code=current_code,
        current_bill=current_bill,
        proposed_bill=proposed_bill,
        delta_pkr=delta_pkr,
        delta_pct=delta_pct,
        conflicts=conflicts,
    )


def activate_tariff_version(
    db: Session,
    draft: TariffVersionDraftRequest,
    *,
    admin_user,
) -> TariffVersionOut:
    """Validate, check conflicts, and atomically activate a new effective-dated tariff version."""
    baseline = get_bundled_lesco_baseline()
    schedule_json, payload_hash = _canonical_schedule_from_draft(draft, baseline)

    code = draft.version_code.strip()
    conflicts, overlapping = find_activation_conflicts(
        db,
        version_code=code,
        effective_from_month=draft.effective_from_month,
        effective_to_month=draft.effective_to_month,
        payload_hash=payload_hash,
    )

    if conflicts.duplicate_version_code:
        raise TariffConflictError(
            f"Duplicate version_code '{code}'. Choose a unique version code.",
            conflicts=conflicts,
        )
    if conflicts.duplicate_active_payload:
        raise TariffConflictError(
            "An identical active tariff version already covers this exact period.",
            conflicts=conflicts,
        )
    if overlapping and not draft.supersede_overlapping:
        raise TariffConflictError(
            "Conflicting active tariff version(s) overlap this effective period: "
            + ", ".join(conflicts.overlapping_active_versions)
            + ". Set supersede_overlapping=true to explicitly replace them.",
            conflicts=conflicts,
        )

    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    cleaned_urls = [u.strip() for u in (draft.source_urls or []) if u and u.strip()]

    new_row = TariffVersion(
        profile_id=OFFICIAL_PROFILE_ID,
        version_code=code,
        provider="LESCO",
        tariff_category="A-1(a)",
        effective_from_month=draft.effective_from_month,
        effective_to_month=draft.effective_to_month,
        effective_from=month_start_date(draft.effective_from_month),
        effective_to=month_end_date(draft.effective_to_month),
        status="active",
        source_origin="operator_supplied",
        source_reference=draft.source_reference.strip(),
        source_notes=(draft.source_notes or "").strip() or None,
        source_urls_json=cleaned_urls,
        change_summary=(draft.change_summary or "").strip() or None,
        schedule_json=schedule_json,
        payload_hash=payload_hash,
        activated_by_user_id=getattr(admin_user, "id", None),
        activated_by_email=getattr(admin_user, "email", "unknown"),
        activated_at=now_utc,
    )
    db.add(new_row)
    db.flush()

    if overlapping and draft.supersede_overlapping:
        for old_row in overlapping:
            old_row.status = "superseded"
            old_row.superseded_at = now_utc
            old_row.superseded_by_version_id = new_row.id

    db.commit()
    db.refresh(new_row)
    return _serialize_version(new_row)
