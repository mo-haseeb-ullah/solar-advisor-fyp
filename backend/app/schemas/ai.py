# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — AI BILL SCANNER SCHEMAS (IMP-01)
# Structured output schemas for ephemeral bill extraction.
# Only necessary numeric/context fields are returned — no PII.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

from typing import Optional
from pydantic import BaseModel, Field


class ScannedBillHistoryEntry(BaseModel):
    """Single month-unit pair optionally extracted from a printed bill history table."""

    month: str = Field(
        description="Billing month in YYYY-MM format (e.g., '2026-07'). Omit if unreadable.",
    )
    units_kwh: float = Field(
        ge=0,
        description="Units consumed in that month (kWh, >= 0). Return 0 only if explicitly printed as 0.",
    )


class PrintedCharge(BaseModel):
    label: str = Field(description="Printed charge or adjustment name, excluding identifiers.")
    amount_pkr: float = Field(description="PKR amount printed for this charge; preserve any credit sign.")


class GeminiBillExtraction(BaseModel):
    """Structured JSON schema requested from Gemini multimodal model."""

    units_kwh: Optional[float] = Field(
        default=None,
        description=(
            "Monthly electricity units consumed in kWh. "
            "Return null if unreadable, missing, or conflicting."
        ),
    )
    actual_bill_pkr: Optional[float] = Field(
        default=None,
        description=(
            "Current bill payable within due date in PKR. "
            "Return null if unreadable, missing, or conflicting."
        ),
    )
    provider: Optional[str] = Field(
        default=None,
        description="Electricity provider or DISCO code/name (e.g., LESCO, IESCO, KE). Null if unclear.",
    )
    billing_month: Optional[str] = Field(
        default=None,
        description="Billing month and year (e.g., OCT 2026). Null if unclear.",
    )
    sanctioned_load_kw: Optional[float] = Field(default=None, description="Approved load printed in kW, or null.")
    printed_charges: list[PrintedCharge] = Field(default_factory=list, description="Legible charge lines from the current bill only.")
    billing_history: list[ScannedBillHistoryEntry] = Field(
        default_factory=list,
        description=(
            "Optional prior monthly unit history ONLY if a readable month-by-month units table "
            "is explicitly printed on the bill. Return [] if absent or unreadable. NEVER invent months."
        ),
    )
    notes: list[str] = Field(
        default_factory=list,
        description=(
            "Brief notes about unreadable or conflicting bill fields. "
            "Do NOT include consumer names, addresses, phone numbers, or reference/account numbers."
        ),
    )


class BillScanResponse(BaseModel):
    """API response returned to Bill Analyzer for user review before calculation."""

    units_kwh:       Optional[float]                = None
    actual_bill_pkr: Optional[float]                = None
    provider:        Optional[str]                  = None
    billing_month:   Optional[str]                  = None
    sanctioned_load_kw: Optional[float] = None
    printed_charges: list[PrintedCharge] = Field(default_factory=list)
    billing_history: list[ScannedBillHistoryEntry]  = Field(default_factory=list)
    missing_fields:  list[str]                      = Field(default_factory=list)
    warnings:        list[str]                      = Field(default_factory=list)
    model:           str
    ephemeral:       bool                           = True
    requires_review: bool                           = True


class BillScannerStatus(BaseModel):
    """Non-secret configuration status for the optional AI Bill Scanner."""

    configured:           bool
    model:                str
    max_file_mb:          int
    supported_mime_types: list[str]
