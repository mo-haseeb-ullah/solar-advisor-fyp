# ═══════════════════════════════════════════════════════════
# ORM Models — only importable when sqlalchemy is installed.
# Phase 1: sqlalchemy absent → silently skipped.
# Phase 2: uncomment DB deps in requirements.txt → works normally.
# ═══════════════════════════════════════════════════════════
try:
    from app.models.user            import User
    from app.models.appliance       import Appliance
    from app.models.report          import Report
    from app.models.calculation_log import CalculationLog
    from app.models.password_reset  import PasswordResetToken

    __all__ = ["User", "Appliance", "Report", "CalculationLog", "PasswordResetToken"]

except ImportError:
    # sqlalchemy not installed — Phase 1 mode, models not needed
    __all__ = []
