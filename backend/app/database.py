# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — DATABASE CONNECTION
# SQLAlchemy 2.x engine + session factory.
#
# Supports:
#   - PostgreSQL (postgresql:// or postgresql+psycopg2://)
#   - SQLite for local Windows dev & isolated testing (sqlite:///...)
#
# Separates SQLAlchemy installation checks from engine/driver
# initialization and provides an honest live health check.
# ═══════════════════════════════════════════════════════════
from __future__ import annotations

import importlib.util
import re
from typing import Any

from fastapi import HTTPException, status

SQLALCHEMY_INSTALLED = False
DB_AVAILABLE         = False        # True when engine + SessionLocal initialized
DB_BACKEND           = "none"       # "postgresql" | "sqlite" | "other" | "none"
DB_INIT_ERROR: str | None = None    # Redacted initialization/startup failure detail
Base                 = object       # placeholder so model files can safely import Base
engine               = None
SessionLocal         = None


def redact_secrets(text: str) -> str:
    """Mask passwords embedded in database URLs before logging or returning diagnostics."""
    if not text:
        return text
    return re.sub(r"://([^:/@\s]+):([^@\s]+)@", r"://\1:***@", text)


def normalize_database_url(raw_url: str) -> str:
    """
    Normalize DATABASE_URL for compatibility across SQLAlchemy 2.0 and 2.1+.

    - Rewrites legacy `postgres://` prefix to `postgresql://`.
    - In SQLAlchemy 2.1+, bare `postgresql://` defaults to `psycopg` (v3).
      When `psycopg2` is installed and `psycopg` (v3) is not, rewrite bare
      `postgresql://` to `postgresql+psycopg2://` so requirements.txt works
      out of the box.
    """
    url = (raw_url or "").strip()
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        has_psycopg3 = importlib.util.find_spec("psycopg") is not None
        has_psycopg2 = importlib.util.find_spec("psycopg2") is not None
        if not has_psycopg3 and has_psycopg2:
            url = "postgresql+psycopg2://" + url[len("postgresql://"):]
    return url


def detect_db_backend(url: str) -> str:
    lower = (url or "").strip().lower()
    if lower.startswith("sqlite"):
        return "sqlite"
    if lower.startswith("postgresql") or lower.startswith("postgres"):
        return "postgresql"
    return "other" if lower else "none"


def build_engine(raw_url: str, *, echo: bool = False):
    """Create a SQLAlchemy engine with dialect-appropriate options."""
    from sqlalchemy import create_engine

    normalized = normalize_database_url(raw_url)
    backend = detect_db_backend(normalized)

    if backend == "sqlite":
        return create_engine(
            normalized,
            connect_args={"check_same_thread": False},
            pool_pre_ping=True,
            echo=echo,
        )

    return create_engine(
        normalized,
        pool_pre_ping=True,
        pool_size=5,
        max_overflow=10,
        echo=echo,
    )


try:
    import sqlalchemy  # noqa: F401
    from sqlalchemy import text
    from sqlalchemy.orm import DeclarativeBase, sessionmaker

    SQLALCHEMY_INSTALLED = True

    class Base(DeclarativeBase):          # type: ignore[no-redef]
        """All ORM models inherit from this base."""
        pass

except ImportError as exc:
    DB_INIT_ERROR = f"SQLAlchemy not installed ({exc})."
    print(f"[database] {DB_INIT_ERROR} Running in no-database mode.")


if SQLALCHEMY_INSTALLED:
    try:
        from app.config import settings

        _normalized_url = normalize_database_url(settings.DATABASE_URL)
        DB_BACKEND = detect_db_backend(_normalized_url)
        engine = build_engine(_normalized_url, echo=settings.DEBUG)
        SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        DB_AVAILABLE = True
    except Exception as exc:
        DB_AVAILABLE = False
        engine = None
        SessionLocal = None
        DB_INIT_ERROR = f"{type(exc).__name__}: {redact_secrets(str(exc))}"
        print(
            f"[database] Failed to initialize database engine ({DB_BACKEND}): "
            f"{DB_INIT_ERROR}"
        )


def check_database_health() -> dict[str, Any]:
    """
    Execute an honest live DB connectivity check (`SELECT 1`).
    Never leaks raw credentials in returned diagnostics.
    """
    if not SQLALCHEMY_INSTALLED:
        return {
            "connected": False,
            "status":    "unavailable",
            "backend":   "none",
            "detail":    DB_INIT_ERROR or "SQLAlchemy is not installed.",
        }
    if not DB_AVAILABLE or engine is None:
        return {
            "connected": False,
            "status":    "error",
            "backend":   DB_BACKEND,
            "detail":    DB_INIT_ERROR or "Database engine is not initialized.",
        }
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return {
            "connected": True,
            "status":    "connected",
            "backend":   DB_BACKEND,
            "detail":    None,
        }
    except Exception as exc:
        first_line = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
        return {
            "connected": False,
            "status":    "unavailable",
            "backend":   DB_BACKEND,
            "detail":    f"{type(exc).__name__}: {redact_secrets(first_line)}",
        }


# ── FastAPI dependency ────────────────────────────────────────
def get_db():
    """Yields a DB session. Raises HTTP 503 if DB is unavailable."""
    if not DB_AVAILABLE or SessionLocal is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Database is unavailable. "
                + (DB_INIT_ERROR or "Configure DATABASE_URL and ensure the database is reachable.")
            ),
        )
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_optional_db():
    """
    Yields a DB session when available, or None if the database is unconfigured
    or unreachable. Used by guest-accessible calculators to consult active
    admin-managed tariff versions without breaking stateless fallback mode.
    """
    if not DB_AVAILABLE or SessionLocal is None or DB_INIT_ERROR is not None:
        yield None
        return
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# ── Dev helper ────────────────────────────────────────────────
def create_all_tables() -> bool:
    """
    Create all tables idempotently (dev / testing without Alembic).
    Returns True on success, False if the database is unreachable so
    stateless calculator endpoints can still start cleanly.
    """
    global DB_INIT_ERROR
    if not DB_AVAILABLE or engine is None:
        print(
            "[database] Skipping table creation — database engine not ready: "
            + (DB_INIT_ERROR or "unconfigured")
        )
        return False
    try:
        # Import models so their metadata is registered before create_all
        from app.models import user, appliance, report, calculation_log, password_reset, tariff_version  # noqa: F401
        Base.metadata.create_all(bind=engine)                            # type: ignore[union-attr]
        return True
    except Exception as exc:
        first_line = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
        DB_INIT_ERROR = f"{type(exc).__name__}: {redact_secrets(first_line)}"
        print(
            f"[database] Startup table initialization failed ({DB_BACKEND}): {DB_INIT_ERROR}. "
            "Stateless calculator/tariff endpoints remain available; DB-backed endpoints will return 503."
        )
        return False
