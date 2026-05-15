# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — FASTAPI APPLICATION ENTRY POINT
# ═══════════════════════════════════════════════════════════
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.routers import calculator, tariff


# ── DB column migrations (ADD IF NOT EXISTS — safe to re-run) ─
def _run_migrations():
    """
    Adds new columns introduced in Phase 3 without requiring Alembic.
    Each ALTER TABLE is wrapped in its own try/except so one failure
    doesn't block the rest of startup.
    """
    try:
        from app.database import engine
        stmts = [
            # Make password_hash nullable (needed for OAuth-only users)
            "ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;",
            # email_verified flag
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;",
            # OAuth columns
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS oauth_provider VARCHAR(30);",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS oauth_id VARCHAR(255);",
        ]
        with engine.connect() as conn:
            for stmt in stmts:
                try:
                    conn.execute(__import__("sqlalchemy").text(stmt))
                    conn.commit()
                except Exception as exc:
                    # Column already exists or other benign error — skip
                    conn.rollback()
    except Exception:
        pass   # DB not available in Phase 1 — skip silently


# ── Startup / shutdown ────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    1. create_all_tables()  — idempotent DDL for all ORM models
    2. _run_migrations()    — ALTER TABLE for any new columns
    """
    from app.database import create_all_tables
    create_all_tables()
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
- **CO2 environmental impact** (Pakistan grid emission factor 0.46 kg/kWh)
- **Net metering earnings** at NEPRA buy-back rate Rs 19.32/kWh
- **User accounts** — register, login, save appliances & reports
- **OTP email verification** — 6-digit code sent before registration
- **Google & GitHub OAuth** — sign in with your existing account

All endpoints documented at **/docs** (Swagger) or **/redoc**.
    """,
    docs_url   = "/docs",
    redoc_url  = "/redoc",
    lifespan   = lifespan,
)


# ── CORS ──────────────────────────────────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins     = [
        settings.FRONTEND_ORIGIN,
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "null",           # file:// origin during local development
    ],
    allow_credentials = True,
    allow_methods     = ["*"],
    allow_headers     = ["*"],
)


# ── Routers ───────────────────────────────────────────────────
app.include_router(calculator.router)
app.include_router(tariff.router)

# Phase 2/3 — auth + user endpoints (only mounted when DB is available)
try:
    from app.routers import auth, users
    app.include_router(auth.router)
    app.include_router(users.router)
except Exception:
    # sqlalchemy / JWT not installed → skip auth routes silently
    pass


# ── Health ────────────────────────────────────────────────────
@app.get("/", tags=["Health"])
def root():
    from app.database import DB_AVAILABLE
    return {
        "app":          settings.APP_NAME,
        "version":      settings.APP_VERSION,
        "status":       "running",
        "db_connected": DB_AVAILABLE,
        "docs":         "/docs",
    }


@app.get("/health", tags=["Health"])
def health():
    from app.database import DB_AVAILABLE
    return {"status": "ok", "database": "connected" if DB_AVAILABLE else "unavailable"}
