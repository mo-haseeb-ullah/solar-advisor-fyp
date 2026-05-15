# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — DATABASE CONNECTION
# SQLAlchemy 2.0 engine + session factory.
#
# Phase 1: sqlalchemy is NOT installed → DB_AVAILABLE = False.
#          All calculator endpoints work normally.
# Phase 2: Uncomment sqlalchemy / psycopg2 in requirements.txt
#          and DB_AVAILABLE will flip to True automatically.
# ═══════════════════════════════════════════════════════════

DB_AVAILABLE = False        # flips to True when sqlalchemy is installed
Base         = object       # placeholder so model files can safely import Base
engine       = None
SessionLocal = None


try:
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker, DeclarativeBase
    from app.config import settings

    engine = create_engine(
        settings.DATABASE_URL,
        pool_pre_ping=True,   # reconnect if connection drops
        pool_size=5,
        max_overflow=10,
        echo=settings.DEBUG,  # log SQL in dev mode
    )

    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    class Base(DeclarativeBase):          # type: ignore[no-redef]
        """All ORM models inherit from this base."""
        pass

    DB_AVAILABLE = True

except ImportError:
    # sqlalchemy not installed — Phase 1 mode
    print("[database] SQLAlchemy not installed — running in Phase 1 (no database) mode.")


# ── FastAPI dependency ────────────────────────────────────────
def get_db():
    """Yields a DB session. Raises at runtime if DB is unavailable."""
    if not DB_AVAILABLE or SessionLocal is None:
        raise RuntimeError(
            "Database is not available in Phase 1. "
            "Install sqlalchemy + psycopg2-binary and configure DATABASE_URL to enable it."
        )
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# ── Dev helper ────────────────────────────────────────────────
def create_all_tables():
    """Create all tables (dev / testing without Alembic)."""
    if not DB_AVAILABLE or engine is None:
        print("[database] Skipping table creation — sqlalchemy not installed (Phase 1).")
        return
    # Import models so their metadata is registered before create_all
    from app.models import user, appliance, report, calculation_log  # noqa: F401
    Base.metadata.create_all(bind=engine)                            # type: ignore[union-attr]
