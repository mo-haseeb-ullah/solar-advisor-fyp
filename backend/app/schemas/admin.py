# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — ADMIN TARIFF MANAGEMENT SCHEMAS (IMP-02)
# Pydantic v2 contracts for previewing, activating, and
# auditing effective-dated LESCO A-1(a) tariff versions.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

from typing import Optional
from pydantic import BaseModel, Field

from app.schemas.calculator import BillBreakdown


class AdminSlabInput(BaseModel):
    id:                 str   = Field(..., min_length=3, max_length=64)
    rate_per_kwh:       float = Field(..., gt=0, le=200.0)
    fixed_per_kw_month: float = Field(..., ge=0, le=10000.0)


class AdminChargesInput(BaseModel):
    fc_surcharge_unprotected_per_kwh: float = Field(..., ge=0.0, le=20.0)
    qta_per_kwh:                      float = Field(..., ge=-20.0, le=50.0)
    qta_sro:                          str   = Field(default="Operator-supplied QTA", min_length=2, max_length=200)
    electricity_duty_percent:         float = Field(..., ge=0.0, le=25.0)
    gst_percent:                      float = Field(..., ge=0.0, le=35.0)


class TariffVersionDraftRequest(BaseModel):
    version_code:          str                   = Field(..., min_length=3, max_length=64, examples=["lesco-a1a-2026-11-op1"])
    provider:              str                   = Field(default="LESCO")
    tariff_category:       str                   = Field(default="A-1(a)")
    effective_from_month:  str                   = Field(..., pattern=r"^\d{4}-(0[1-9]|1[0-2])$", examples=["2026-11"])
    effective_to_month:    str                   = Field(..., pattern=r"^\d{4}-(0[1-9]|1[0-2])$", examples=["2026-11"])
    source_reference:      str                   = Field(..., min_length=3, max_length=300)
    source_notes:          Optional[str]         = Field(default=None, max_length=1000)
    source_urls:           list[str]             = Field(default_factory=list, max_length=10)
    change_summary:        Optional[str]         = Field(default=None, max_length=300)
    protected_slabs:       list[AdminSlabInput]  = Field(..., min_length=2, max_length=2)
    unprotected_slabs:     list[AdminSlabInput]  = Field(..., min_length=8, max_length=8)
    charges_and_taxes:     AdminChargesInput
    supersede_overlapping: bool                  = Field(default=False)
    # Optional sample parameters used during preview
    sample_units:          float                 = Field(default=450.0, gt=0, le=10000)
    sample_load_kw:        float                 = Field(default=1.0, gt=0, lt=5.0)
    sample_billing_month:  Optional[str]         = Field(default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    sample_protection:     str                   = Field(default="unprotected")


class TariffConflictDetail(BaseModel):
    has_conflict:                bool      = False
    duplicate_version_code:      bool      = False
    duplicate_active_payload:    bool      = False
    overlapping_active_versions: list[str] = []
    messages:                    list[str] = []


class TariffVersionOut(BaseModel):
    id:                       int
    profile_id:               str
    version_code:             str
    provider:                 str
    tariff_category:          str
    effective_from_month:     str
    effective_to_month:       str
    effective_from:           str
    effective_to:             str
    status:                   str
    source_origin:            str
    source_reference:         str
    source_notes:             Optional[str] = None
    source_urls:              list[str]     = []
    change_summary:           Optional[str] = None
    activated_by_email:       str
    activated_at:             str
    superseded_at:            Optional[str] = None
    superseded_by_version_id: Optional[int] = None
    protected_slabs:          list[dict]    = []
    unprotected_slabs:        list[dict]    = []
    charges_and_taxes:        dict          = {}


class BundledBaselineSummary(BaseModel):
    profile_id:               str
    provider:                 str
    provider_name:            str
    category_code:            str
    category_label:           str
    source_origin:            str = "bundled_official"
    base_tariff_effective_from: str
    effective_from:           str
    effective_to:             str
    supported_billing_months: list[str]
    effective_period_label:   str
    notification_summary:     str
    source_urls:              list[str]
    protected_slabs:          list[dict]
    unprotected_slabs:        list[dict]
    charges_and_taxes:        dict


class AdminTariffOverviewResponse(BaseModel):
    bundled_baseline:         BundledBaselineSummary
    active_operator_versions: list[TariffVersionOut]
    history:                  list[TariffVersionOut]


class TariffPreviewResponse(BaseModel):
    valid:                 bool
    sample_billing_month:  str
    sample_units:          float
    sample_load_kw:        float
    sample_protection:     str
    current_source_origin: Optional[str]           = None
    current_version_code:  Optional[str]           = None
    current_bill:          Optional[BillBreakdown] = None
    proposed_bill:         BillBreakdown
    delta_pkr:             Optional[float]         = None
    delta_pct:             Optional[float]         = None
    conflicts:             TariffConflictDetail
