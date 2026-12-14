# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — AI BILL SCANNER ROUTES (IMP-01)
#
# GET  /ai/bill-scanner/status — non-secret configuration state
# POST /ai/scan-bill           — ephemeral bill extraction
# ═══════════════════════════════════════════════════════════
import hashlib, os, time
from starlette.concurrency import run_in_threadpool
from fastapi import APIRouter, File, HTTPException, UploadFile, status

from app.config import settings
from app.schemas.ai import BillScannerStatus, BillScanResponse
from app.services.bill_scanner_service import (
    BillScannerExtractionError,
    BillScannerNotConfiguredError,
    BillScannerTooLargeError,
    BillScannerValidationError,
    scan_bill_bytes,
)

router = APIRouter(prefix="/ai", tags=["AI Bill Scanner"])


# Hosted defence build, restricted to a single demo PNG.
_demo_digest = os.getenv("BILL_DEMO_SHA256", "").strip().lower()
_next_scan = 0.0


@router.get(
    "/bill-scanner/status",
    response_model=BillScannerStatus,
    summary="Check whether the optional Gemini Bill Scanner is configured",
)
def bill_scanner_status() -> BillScannerStatus:
    return BillScannerStatus(
        configured           = bool((settings.GEMINI_API_KEY or "").strip() and len(_demo_digest) == 64),
        model                = (settings.GEMINI_MODEL or "gemini-3.5-flash-lite").strip(),
        max_file_mb          = max(1, int(settings.BILL_SCANNER_MAX_MB)),
        supported_mime_types = ["image/png"],
    )


@router.post(
    "/scan-bill",
    response_model=BillScanResponse,
    summary="Extract monthly units & billed amount from a bill image or PDF (ephemeral)",
)
async def scan_bill(file: UploadFile = File(...)) -> BillScanResponse:
    max_bytes = max(1, int(settings.BILL_SCANNER_MAX_MB)) * 1024 * 1024
    # Read at most max_bytes + 1 so oversized payloads are rejected without buffering gigabytes
    data = await file.read(max_bytes + 1)
    await file.close()

    global _next_scan
    if file.content_type != "image/png" or hashlib.sha256(data).hexdigest() != _demo_digest:
        raise HTTPException(403, "Only the original demo PNG can be scanned. Use manual entry for other bills.")
    now = time.monotonic()
    if now < _next_scan:
        raise HTTPException(429, "Wait 15 seconds between demo scans.")
    _next_scan = now + 15
    try:
        return await run_in_threadpool(scan_bill_bytes, data, file.content_type)
    except BillScannerTooLargeError as exc:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=str(exc),
        )
    except BillScannerValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except BillScannerNotConfiguredError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )
    except BillScannerExtractionError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=str(exc),
        )
