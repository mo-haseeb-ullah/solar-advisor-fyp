# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — AI BILL SCANNER ROUTES (IMP-01)
#
# GET  /ai/bill-scanner/status — non-secret configuration state
# POST /ai/scan-bill           — ephemeral bill extraction
# ═══════════════════════════════════════════════════════════
from fastapi import APIRouter, File, HTTPException, UploadFile, status

from app.config import settings
from app.schemas.ai import BillScannerStatus, BillScanResponse
from app.services.bill_scanner_service import (
    SUPPORTED_MIME_TYPES,
    BillScannerExtractionError,
    BillScannerNotConfiguredError,
    BillScannerTooLargeError,
    BillScannerValidationError,
    scan_bill_bytes,
)

router = APIRouter(prefix="/ai", tags=["AI Bill Scanner"])


@router.get(
    "/bill-scanner/status",
    response_model=BillScannerStatus,
    summary="Check whether the optional Gemini Bill Scanner is configured",
)
def bill_scanner_status() -> BillScannerStatus:
    return BillScannerStatus(
        configured           = bool((settings.GEMINI_API_KEY or "").strip()),
        model                = (settings.GEMINI_MODEL or "gemini-3.5-flash-lite").strip(),
        max_file_mb          = max(1, int(settings.BILL_SCANNER_MAX_MB)),
        supported_mime_types = list(SUPPORTED_MIME_TYPES),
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

    try:
        return scan_bill_bytes(data, file.content_type)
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
