# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — USERS ROUTER (protected endpoints)
#
# Appliances:
#   GET    /users/me/appliances          list my appliances
#   POST   /users/me/appliances          add an appliance
#   PUT    /users/me/appliances/{id}     update an appliance
#   DELETE /users/me/appliances/{id}     delete an appliance
#
# Reports (saved calculations):
#   GET    /users/me/reports             list my saved reports
#   POST   /users/me/reports             save a new report
#   GET    /users/me/reports/{id}        get one report (full JSON)
#   DELETE /users/me/reports/{id}        delete a report
# ═══════════════════════════════════════════════════════════
from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.core.dependencies import get_current_user
from app.models.appliance import Appliance
from app.models.report import Report
from app.schemas.user import (
    ApplianceCreate, ApplianceOut,
    SaveReportRequest, ReportOut,
)
from app.services.report_pdf import generate_report_pdf

router = APIRouter(prefix="/users", tags=["Users"])


# ═══════════════════════════════════════════════════════════
# APPLIANCES
# ═══════════════════════════════════════════════════════════

@router.get(
    "/me/appliances",
    response_model=list[ApplianceOut],
    summary="List my saved appliances",
)
def list_appliances(
    response:     Response,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    response.headers["Cache-Control"] = "no-store"
    return (
        db.query(Appliance)
        .filter(Appliance.user_id == current_user.id)
        .order_by(Appliance.created_at, Appliance.id)
        .all()
    )


@router.post(
    "/me/appliances",
    response_model=ApplianceOut,
    status_code=status.HTTP_201_CREATED,
    summary="Add an appliance to my list",
)
def add_appliance(
    data:         ApplianceCreate,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    appliance = Appliance(user_id=current_user.id, **data.model_dump())
    db.add(appliance)
    db.commit()
    db.refresh(appliance)
    return appliance


@router.put(
    "/me/appliances/{appliance_id}",
    response_model=ApplianceOut,
    summary="Update one of my appliances",
)
def update_appliance(
    appliance_id: int,
    data:         ApplianceCreate,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    appl = _get_my_appliance(db, appliance_id, current_user.id)
    for field, value in data.model_dump().items():
        setattr(appl, field, value)
    db.commit()
    db.refresh(appl)
    return appl


@router.delete(
    "/me/appliances",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete all of my saved appliances",
)
def clear_appliances(
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    db.query(Appliance).filter(Appliance.user_id == current_user.id).delete(
        synchronize_session=False
    )
    db.commit()


@router.delete(
    "/me/appliances/{appliance_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete one of my appliances",
)
def delete_appliance(
    appliance_id: int,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    appl = _get_my_appliance(db, appliance_id, current_user.id)
    db.delete(appl)
    db.commit()


# ═══════════════════════════════════════════════════════════
# REPORTS
# ═══════════════════════════════════════════════════════════

@router.get(
    "/me/reports",
    response_model=list[ReportOut],
    summary="List my saved solar reports",
)
def list_reports(
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    return (
        db.query(Report)
        .filter(Report.user_id == current_user.id)
        .order_by(Report.created_at.desc())
        .all()
    )


@router.post(
    "/me/reports",
    response_model=ReportOut,
    status_code=status.HTTP_201_CREATED,
    summary="Save a solar calculation as a report",
)
def save_report(
    data:         SaveReportRequest,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    report = Report(
        user_id        = current_user.id,
        title          = data.title,
        city           = data.city,
        system_kw      = data.system_kw,
        monthly_kwh    = data.monthly_kwh,
        system_cost    = data.system_cost,
        monthly_saving = data.monthly_saving,
        payback_years  = data.payback_years,
        annual_co2_kg  = data.annual_co2_kg,
        panel_brand    = data.panel_brand,
        inverter_brand = data.inverter_brand,
        report_json    = data.report_json,
    )
    db.add(report)
    db.commit()
    db.refresh(report)
    return report


@router.get(
    "/me/reports/{report_id}",
    summary="Get full report JSON",
)
def get_report(
    report_id:    int,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    report = _get_my_report(db, report_id, current_user.id)
    return report.report_json if isinstance(report.report_json, dict) else {}


@router.get(
    "/me/reports/{report_id}/pdf",
    summary="Download branded PDF for a saved report (UC-09)",
    responses={
        200: {"content": {"application/pdf": {}}},
        401: {"description": "Not authenticated"},
        404: {"description": "Report not found or not owned by current user"},
    },
)
def download_report_pdf(
    report_id:    int,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    report = _get_my_report(db, report_id, current_user.id)
    pdf_bytes = generate_report_pdf(report, owner_name=getattr(current_user, "name", None))
    filename = f"solar-advisor-report-{report.id}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.delete(
    "/me/reports/{report_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a saved report",
)
def delete_report(
    report_id:    int,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    report = _get_my_report(db, report_id, current_user.id)
    db.delete(report)
    db.commit()


# ═══════════════════════════════════════════════════════════
# PRIVATE HELPERS
# ═══════════════════════════════════════════════════════════

def _get_my_appliance(db: Session, appliance_id: int, user_id: int) -> Appliance:
    appl = (
        db.query(Appliance)
        .filter(Appliance.id == appliance_id, Appliance.user_id == user_id)
        .first()
    )
    if not appl:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Appliance {appliance_id} not found.",
        )
    return appl


def _get_my_report(db: Session, report_id: int, user_id: int) -> Report:
    report = (
        db.query(Report)
        .filter(Report.id == report_id, Report.user_id == user_id)
        .first()
    )
    if not report:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Report {report_id} not found.",
        )
    return report
