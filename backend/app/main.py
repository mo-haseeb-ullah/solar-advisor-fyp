# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — FASTAPI APPLICATION ENTRY POINT
# ═══════════════════════════════════════════════════════════
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import settings
from app.routers import ai, calculator, tariff


# ── DB column migrations (ADD IF NOT EXISTS — safe to re-run) ─
def _run_migrations():
    """
    Adds new columns introduced after initial schema creation without requiring Alembic.
    Handles PostgreSQL (ALTER TABLE ... ADD COLUMN IF NOT EXISTS) and SQLite
    (PRAGMA table_info check before ALTER TABLE ADD COLUMN) so existing local or
    deployed databases remain compatible.
    """
    try:
        from sqlalchemy import text
        from app.database import DB_BACKEND, engine

        if engine is None:
            return

        if DB_BACKEND == "postgresql":
            stmts = [
                "ALTER TABLE appliances ADD COLUMN IF NOT EXISTS usage_profile JSON;",
                # Make password_hash nullable (needed for OAuth-only users)
                "ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;",
                # email_verified flag
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;",
                # OAuth columns
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS oauth_provider VARCHAR(30);",
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS oauth_id VARCHAR(255);",
                # Server-side RBAC role (default ordinary for all existing & new users)
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'ordinary';",
                # Session invalidation counter (bumped on password reset)
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;",
            ]
            with engine.connect() as conn:
                for stmt in stmts:
                    try:
                        conn.execute(text(stmt))
                        conn.commit()
                    except Exception:
                        # Column already exists or other benign error — skip
                        conn.rollback()
        elif DB_BACKEND == "sqlite":
            with engine.connect() as conn:
                appliance_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(appliances)"))}
                if appliance_cols and "usage_profile" not in appliance_cols:
                    conn.execute(text("ALTER TABLE appliances ADD COLUMN usage_profile JSON"))
                    conn.commit()
                cols = {
                    row[1]
                    for row in conn.execute(text("PRAGMA table_info(users)")).fetchall()
                }
                if cols and "token_version" not in cols:
                    conn.execute(
                        text(
                            "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;"
                        )
                    )
                    conn.commit()
                if cols and "role" not in cols:
                    conn.execute(
                        text(
                            "ALTER TABLE users ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'ordinary';"
                        )
                    )
                    conn.commit()
    except Exception:
        pass


# ── Startup / shutdown ────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    1. create_all_tables()  — idempotent DDL for all ORM models
    2. _run_migrations()    — PostgreSQL ALTER TABLE for any new columns
    """
    from app.database import create_all_tables
    if create_all_tables():
        _run_migrations()
    yield


# ── App instance ──────────────────────────────────────────────
app = FastAPI(
    title       = settings.APP_NAME,
    version     = settings.APP_VERSION,
    description = """
## Solar Advisor API

Real Pakistani solar energy calculations:
- **NEPRA residential tariff** (block slab system, FY 2024-25)
- **Solar system sizing** using city Peak Sun Hours
- **CO2 environmental impact** (Ember Pakistan 2024 generation-basis grid average: 0.336 kg CO₂e/kWh)
- **Net metering earnings** at NEPRA buy-back rate Rs 19.32/kWh
- **User accounts** — register, login, save appliances & reports
- **OTP email verification** — 6-digit code sent before registration
- **Google & GitHub OAuth** — sign in with your existing account

All endpoints documented at **/docs** (Swagger) or **/redoc**.
    """,
    docs_url    = "/docs" if settings.api_docs_enabled else None,
    redoc_url   = "/redoc" if settings.api_docs_enabled else None,
    openapi_url = "/openapi.json" if settings.api_docs_enabled else None,
    lifespan    = lifespan,
)


# ── CORS ──────────────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins     = settings.resolved_cors_origins,
    allow_credentials = True,
    allow_methods     = ["*"] if settings.is_development else ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers     = ["*"] if settings.is_development else ["Authorization", "Content-Type"],
    expose_headers    = ["Content-Disposition"],
)


# ── Routers ───────────────────────────────────────────────────
app.include_router(calculator.router)
app.include_router(tariff.router)
app.include_router(ai.router)

# Phase 2/3 — auth + user + admin endpoints (only mounted when DB is available)
try:
    from app.routers import admin, auth, users
    app.include_router(auth.router)
    app.include_router(users.router)
    app.include_router(admin.router)
except Exception:
    # sqlalchemy / JWT not installed → skip auth/admin routes silently
    pass


# ── Database runtime error handler ────────────────────────────
try:
    from sqlalchemy.exc import OperationalError as _SAOperationalError
    from app.database import redact_secrets as _redact_secrets

    @app.exception_handler(_SAOperationalError)
    async def db_operational_error_handler(request: Request, exc: _SAOperationalError):
        first_line = str(exc).splitlines()[0] if str(exc) else "Database connection failed"
        return JSONResponse(
            status_code=503,
            content={
                "detail": (
                    "Database connection failed. Verify DATABASE_URL and ensure the database "
                    f"service is running ({_redact_secrets(first_line)})."
                )
            },
        )
except ImportError:
    pass


# ── Health ────────────────────────────────────────────────────
@app.get("/", tags=["Health"])
def root():
    from app.database import check_database_health
    db_health = check_database_health()
    return {
        "app":          settings.APP_NAME,
        "version":      settings.APP_VERSION,
        "status":       "running",
        "db_connected": db_health["connected"],
        "database":     db_health["status"],
        "docs":         "/docs" if settings.api_docs_enabled else None,
    }


@app.get("/health", tags=["Health"])
def health():
    from app.database import check_database_health
    db_health = check_database_health()
    payload = {
        "status":   "ok" if db_health["connected"] else "degraded",
        "database": db_health["status"],
        "backend":  db_health["backend"],
    }
    if db_health["detail"]:
        payload["detail"] = db_health["detail"]
    return payload
