# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — ADMIN PANEL ROUTER (IMP-02)
#
# Server-side admin-only tariff management for LESCO A-1(a):
#   GET  /admin/tariffs/lesco-a1a          — baseline + active versions + history
#   POST /admin/tariffs/lesco-a1a/preview  — validate draft & preview bill impact
#   POST /admin/tariffs/lesco-a1a/activate — explicitly activate validated version
#
# Every route enforces Depends(require_admin) against the persisted
# users.role column and sets Cache-Control: no-store.
# ═══════════════════════════════════════════════════════════
from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.core.dependencies import require_admin
from app.database import get_db
from app.schemas.admin import (
    AdminTariffOverviewResponse,
    TariffPreviewResponse,
    TariffVersionDraftRequest,
    TariffVersionOut,
)
from app.services.bill_calculator import TariffUnsupportedError
from app.services.tariff_service import (
    TariffConflictError,
    TariffValidationError,
    activate_tariff_version,
    get_admin_tariff_overview,
    preview_tariff_version,
)

router = APIRouter(prefix="/admin", tags=["Admin Panel"])


@router.get(
    "/tariffs/lesco-a1a",
    response_model=AdminTariffOverviewResponse,
    summary="List bundled LESCO A-1(a) baseline, active versions, and activation history",
)
def admin_get_lesco_tariffs(
    response: Response,
    db: Session = Depends(get_db),
    admin_user=Depends(require_admin),
):
    response.headers["Cache-Control"] = "no-store"
    return get_admin_tariff_overview(db)


@router.post(
    "/tariffs/lesco-a1a/preview",
    response_model=TariffPreviewResponse,
    summary="Validate an effective-dated LESCO A-1(a) draft and preview before/after bill impact",
)
def admin_preview_lesco_tariff(
    draft: TariffVersionDraftRequest,
    response: Response,
    db: Session = Depends(get_db),
    admin_user=Depends(require_admin),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        return preview_tariff_version(
            db,
            draft,
            operator_email=getattr(admin_user, "email", "operator"),
        )
    except (TariffValidationError, TariffUnsupportedError) as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        )


@router.post(
    "/tariffs/lesco-a1a/activate",
    response_model=TariffVersionOut,
    status_code=status.HTTP_201_CREATED,
    summary="Explicitly activate a validated effective-dated LESCO A-1(a) tariff version",
)
def admin_activate_lesco_tariff(
    draft: TariffVersionDraftRequest,
    response: Response,
    db: Session = Depends(get_db),
    admin_user=Depends(require_admin),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        return activate_tariff_version(db, draft, admin_user=admin_user)
    except (TariffValidationError, TariffUnsupportedError) as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        )
    except TariffConflictError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        )
