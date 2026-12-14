# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — GEMINI BILL SCANNER SERVICE (IMP-01)
#
# Ephemeral, backend-only multimodal extraction using the
# official Google GenAI Python SDK (`google-genai`).
#
# Privacy & Safety Rules:
#   - Validates MIME type, file magic bytes, and max size server-side.
#   - Keeps uploaded bytes strictly in memory (never saved to disk).
#   - Never logs uploaded bill contents, raw responses, or API keys.
#   - Represents unreadable, out-of-range, or conflicting fields as None.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import json
import logging
import math
import re
from typing import Optional

import httpx
from pydantic import ValidationError

from app.config import settings
from app.schemas.ai import BillScanResponse, GeminiBillExtraction, PrintedCharge, ScannedBillHistoryEntry

logger = logging.getLogger(__name__)

SUPPORTED_MIME_TYPES: tuple[str, ...] = (
    "image/jpeg",
    "image/png",
    "application/pdf",
)

_MONTH_ABBR_MAP: dict[str, int] = {
    "JAN": 1, "JANUARY": 1,
    "FEB": 2, "FEBRUARY": 2,
    "MAR": 3, "MARCH": 3,
    "APR": 4, "APRIL": 4,
    "MAY": 5,
    "JUN": 6, "JUNE": 6,
    "JUL": 7, "JULY": 7,
    "AUG": 8, "AUGUST": 8,
    "SEP": 9, "SEPT": 9, "SEPTEMBER": 9,
    "OCT": 10, "OCTOBER": 10,
    "NOV": 11, "NOVEMBER": 11,
    "DEC": 12, "DECEMBER": 12,
}

_EXTRACTION_PROMPT = (
    "You are extracting minimal billing fields from a Pakistani residential electricity bill "
    "(image or PDF) to pre-fill a solar planning form.\n"
    "Return ONLY valid JSON matching the schema with:\n"
    "- units_kwh: monthly electricity units consumed (kWh) as a non-negative number, or null if unreadable, missing, or conflicting.\n"
    "- actual_bill_pkr: total amount payable within due date in PKR as a non-negative number, or null if unreadable, missing, or conflicting.\n"
    "- provider: DISCO/utility name or code (e.g., LESCO, IESCO, GEPCO, MEPCO, FESCO, PESCO, HESCO, QESCO, SEPCO, KE), or null if unclear.\n"
    "- billing_month: billing month and year (e.g., OCT 2026), or null if unclear.\n"
    "- sanctioned_load_kw: read SAN LOAD, sanctioned load, approved load, or the customer LOAD field in kW. Omit MDI and meter readings.\n"
    "- printed_charges: copy only legible current-period charge names and their printed PKR amounts. Preserve negative credits. "
    "Exclude identifiers, quantities, rates, history, subtotals and payable totals. Never calculate a charge. Use [] if unclear.\n"
    "- billing_history: optional array of {month: 'YYYY-MM', units_kwh: number} ONLY if a clearly readable "
    "month-by-month consumption history table is printed on the bill (up to 12 months). Return [] if absent or unreadable.\n"
    "- notes: short list of warnings ONLY if a field is unreadable or conflicting.\n"
    "Rules:\n"
    "1. NEVER guess, interpolate, or fabricate numbers or months. If a value or history row is blurry, cropped, absent, or contradictory, omit it or return null.\n"
    "2. Return units_kwh = 0 in billing_history ONLY if 0 is explicitly printed for that month; never zero-fill missing months.\n"
    "3. NEVER include personal data (consumer name, address, reference number, meter number, or phone) in any field or note."
)


class BillScannerNotConfiguredError(RuntimeError):
    """Raised when GEMINI_API_KEY is not configured on the backend."""


class BillScannerValidationError(ValueError):
    """Raised when uploaded file type, magic bytes, or content is invalid."""


class BillScannerTooLargeError(ValueError):
    """Raised when uploaded file exceeds BILL_SCANNER_MAX_MB."""


class BillScannerExtractionError(RuntimeError):
    """Safe user-facing failure for the scan endpoint."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


def _matches_magic_bytes(data: bytes, mime_type: str) -> bool:
    if mime_type == "image/jpeg":
        return len(data) >= 3 and data[:3] == b"\xff\xd8\xff"
    if mime_type == "image/png":
        return len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n"
    if mime_type == "application/pdf":
        return len(data) >= 5 and data[:5] == b"%PDF-"
    return False


def validate_upload(data: bytes, content_type: Optional[str]) -> str:
    """
    Validate file size, declared MIME type, and leading magic bytes.
    Returns normalized MIME type or raises a specific validation error.
    """
    mime = (content_type or "").split(";")[0].strip().lower()
    if mime == "image/jpg":
        mime = "image/jpeg"

    if mime not in SUPPORTED_MIME_TYPES:
        raise BillScannerValidationError(
            "Unsupported file type. Upload a JPEG, PNG, or PDF electricity bill."
        )

    if not data:
        raise BillScannerValidationError("Uploaded file is empty.")

    max_bytes = max(1, int(settings.BILL_SCANNER_MAX_MB)) * 1024 * 1024
    if len(data) > max_bytes:
        raise BillScannerTooLargeError(
            f"File exceeds the maximum allowed size of {settings.BILL_SCANNER_MAX_MB} MB."
        )

    if not _matches_magic_bytes(data, mime):
        raise BillScannerValidationError(
            "File contents do not match the declared JPEG, PNG, or PDF format."
        )

    return mime


def _invoke_gemini(file_bytes: bytes, mime_type: str, model_name: str, api_key: str) -> str:
    """
    Call the official Google GenAI SDK with ephemeral in-memory bytes.
    Separated into a small helper for deterministic unit mocking.
    """
    try:
        from google import genai
        from google.genai import types
    except ImportError as exc:
        raise BillScannerNotConfiguredError(
            "google-genai SDK is not installed on this server."
        ) from exc

    client = genai.Client(api_key=api_key)
    response = client.models.generate_content(
        model=model_name,
        contents=[
            types.Part.from_bytes(data=file_bytes, mime_type=mime_type),
            _EXTRACTION_PROMPT,
        ],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=GeminiBillExtraction,
            temperature=0.0,
        ),
    )
    text = getattr(response, "text", None)
    if not text or not isinstance(text, str):
        raise BillScannerExtractionError("The scanner returned no bill details. Try a clear photo or the original PDF.")
    return text


def _sanitize_positive_float(val: Optional[float], *, upper_bound: float) -> Optional[float]:
    if val is None:
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or num <= 0 or num > upper_bound:
        return None
    return round(num, 2)


def _sanitize_non_negative_float(val: Optional[float], *, upper_bound: float) -> Optional[float]:
    if val is None:
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or num < 0 or num > upper_bound:
        return None
    return round(num, 2)


def _normalize_month_ym(raw: Optional[str]) -> Optional[str]:
    """Normalize 'YYYY-MM', 'OCT 2026', 'Oct-26', '10/2026' into strict 'YYYY-MM'."""
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip().upper()
    m_iso = re.match(r"^(\d{4})[-/](\d{1,2})$", text)
    if m_iso:
        year, mon = int(m_iso.group(1)), int(m_iso.group(2))
        if 2000 <= year <= 2100 and 1 <= mon <= 12:
            return f"{year:04d}-{mon:02d}"
        return None
    m_txt = re.match(r"^([A-Z]{3,9})[\s\-/]+(\d{2,4})$", text)
    if m_txt:
        mon = _MONTH_ABBR_MAP.get(m_txt.group(1))
        yr_raw = int(m_txt.group(2))
        year = (2000 + yr_raw) if yr_raw < 100 else yr_raw
        if mon and 2000 <= year <= 2100:
            return f"{year:04d}-{mon:02d}"
        return None
    m_num = re.match(r"^(\d{1,2})[-/](\d{4})$", text)
    if m_num:
        mon, year = int(m_num.group(1)), int(m_num.group(2))
        if 2000 <= year <= 2100 and 1 <= mon <= 12:
            return f"{year:04d}-{mon:02d}"
    return None


def _sanitize_billing_history(
    raw_entries: list[ScannedBillHistoryEntry],
    warnings: list[str],
) -> list[ScannedBillHistoryEntry]:
    """Keep only valid, non-conflicting dated history entries (max 12), sorted chronologically."""
    if not raw_entries:
        return []
    by_month: dict[str, Optional[float]] = {}
    dropped_invalid = 0
    dropped_conflict = 0

    for entry in raw_entries:
        ym = _normalize_month_ym(getattr(entry, "month", None))
        val = _sanitize_non_negative_float(getattr(entry, "units_kwh", None), upper_bound=100_000.0)
        if ym is None or val is None:
            dropped_invalid += 1
            continue
        if ym in by_month:
            if by_month[ym] is not None and abs(by_month[ym] - val) > 0.01:
                by_month[ym] = None  # Conflicting values for same month -> drop rather than guess
                dropped_conflict += 1
            continue
        by_month[ym] = val

    valid_items = [
        ScannedBillHistoryEntry(month=ym, units_kwh=val)
        for ym, val in sorted(by_month.items())
        if val is not None
    ]
    if len(valid_items) > 12:
        valid_items = valid_items[-12:]
        warnings.append("Scanned bill history exceeded 12 months; kept the 12 most recent readable months for review.")
    if dropped_invalid:
        warnings.append(f"Skipped {dropped_invalid} unreadable bill history row(s); review and add manually if needed.")
    if dropped_conflict:
        warnings.append(f"Skipped {dropped_conflict} conflicting duplicate bill history month(s) rather than guessing.")
    return valid_items


def _clean_short_text(val: Optional[str], *, max_len: int = 40) -> Optional[str]:
    if not val or not isinstance(val, str):
        return None
    cleaned = " ".join(val.strip().split())
    if not cleaned:
        return None
    return cleaned[:max_len]


def scan_bill_bytes(file_bytes: bytes, content_type: Optional[str]) -> BillScanResponse:
    """
    Validate an uploaded bill file in memory and extract structured fields via Gemini.
    Unreadable, missing, or out-of-range fields are returned as None and listed in missing_fields.
    """
    mime_type = validate_upload(file_bytes, content_type)

    api_key = (settings.GEMINI_API_KEY or "").strip()
    if not api_key:
        raise BillScannerNotConfiguredError(
            "AI Bill Scanner is not configured on this server (GEMINI_API_KEY is not set). "
            "Use manual entry below to analyze your bill."
        )

    model_name = (settings.GEMINI_MODEL or "gemini-3.5-flash-lite").strip()

    try:
        raw_json = _invoke_gemini(file_bytes, mime_type, model_name, api_key)
    except (BillScannerNotConfiguredError, BillScannerExtractionError):
        raise
    except Exception as exc:
        code = getattr(exc, "code", None)
        logger.warning("Bill scan request failed (type=%s, status=%s)", type(exc).__name__, code if isinstance(code, int) else "unknown")
        if code == 429:
            raise BillScannerExtractionError("The scanner has reached its usage limit. Try again later or choose Enter manually.", 429) from exc
        if code in (401, 403, 404):
            raise BillScannerExtractionError("The scanner needs attention from the site administrator. You can enter the bill manually.", 503) from exc
        if code in (408, 504) or isinstance(exc, (TimeoutError, httpx.TimeoutException)):
            raise BillScannerExtractionError("The scan timed out. Try again.", 504) from exc
        if code in (500, 502, 503) or isinstance(exc, httpx.NetworkError):
            raise BillScannerExtractionError("The scanning service is temporarily unavailable. Try again later.", 503) from exc
        raise BillScannerExtractionError("The scan request failed. Try again or choose Enter manually.") from exc

    try:
        payload = json.loads(raw_json)
        extracted = GeminiBillExtraction.model_validate(payload)
    except ValidationError as exc:
        # Recover independent fields when a single amount or history row is unreadable.
        if not isinstance(payload, dict):
            raise BillScannerExtractionError("The scanner returned an unreadable result. Try again or enter the bill manually.") from exc
        for error in exc.errors(include_input=False):
            field, *path = error["loc"]
            rows = payload.get(field)
            if path and isinstance(rows, list) and isinstance(path[0], int):
                rows[path[0]] = None
            else:
                payload.pop(field, None)
        for field in ("billing_history", "printed_charges", "notes"):
            if isinstance(payload.get(field), list):
                payload[field] = [row for row in payload[field] if row is not None]
        extracted = GeminiBillExtraction.model_validate(payload)
    except (TypeError, ValueError) as exc:
        raise BillScannerExtractionError("The scanner returned an incomplete result. Try again or enter the bill manually.") from exc

    warnings: list[str] = [
        _clean_short_text(n, max_len=160)
        for n in (extracted.notes or [])
        if _clean_short_text(n, max_len=160)
    ]

    units = _sanitize_non_negative_float(extracted.units_kwh, upper_bound=100_000.0)
    if extracted.units_kwh is not None and units is None:
        warnings.append("Extracted monthly units (kWh) were out of valid range and cleared for manual entry.")

    actual_pkr = _sanitize_non_negative_float(extracted.actual_bill_pkr, upper_bound=50_000_000.0)
    if extracted.actual_bill_pkr is not None and actual_pkr is None:
        warnings.append("Extracted billed amount (PKR) was out of valid range and cleared for manual entry.")

    history = _sanitize_billing_history(list(extracted.billing_history or []), warnings)

    missing_fields: list[str] = []
    if units is None:
        missing_fields.append("units_kwh")
    if actual_pkr is None:
        missing_fields.append("actual_bill_pkr")

    if missing_fields:
        warnings.append(
            "Some bill fields could not be read reliably ("
            + ", ".join(missing_fields)
            + "). Review and fill them manually before calculating."
        )

    printed_charges = []
    for charge in extracted.printed_charges:
        label = _clean_short_text(charge.label, max_len=90)
        if label and math.isfinite(charge.amount_pkr) and abs(charge.amount_pkr) <= 50_000_000:
            printed_charges.append(PrintedCharge(label=label, amount_pkr=round(charge.amount_pkr, 2)))

    return BillScanResponse(
        units_kwh       = units,
        actual_bill_pkr = actual_pkr,
        provider        = _clean_short_text(extracted.provider, max_len=40),
        billing_month   = _clean_short_text(extracted.billing_month, max_len=30),
        sanctioned_load_kw = _sanitize_positive_float(extracted.sanctioned_load_kw, upper_bound=100_000),
        printed_charges = printed_charges,
        billing_history = history,
        missing_fields  = missing_fields,
        warnings        = warnings,
        model           = model_name,
        ephemeral       = True,
        requires_review = True,
    )
