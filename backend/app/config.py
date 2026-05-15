# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — APP CONFIGURATION
# Reads values from .env file via pydantic-settings.
# ═══════════════════════════════════════════════════════════
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Database
    DATABASE_URL: str = "postgresql://postgres:password@localhost:5432/solar_advisor"

    # JWT Security
    SECRET_KEY: str = "dev-secret-key-change-in-production"
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60

    # App info
    APP_NAME: str = "Solar Advisor API"
    APP_VERSION: str = "1.0.0"
    DEBUG: bool = True

    # URLs
    FRONTEND_ORIGIN: str = "http://127.0.0.1:5500"
    BACKEND_URL: str = "http://127.0.0.1:8001"

    # ── Email / SMTP (Gmail recommended) ──────────────────────
    # Use a Gmail App Password (Google Account → Security → App Passwords)
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: str = ""        # your Gmail address e.g. you@gmail.com
    SMTP_PASSWORD: str = ""    # 16-char Gmail App Password

    # ── Google OAuth ──────────────────────────────────────────
    # console.cloud.google.com → APIs & Services → Credentials
    # Redirect URI: http://127.0.0.1:8001/auth/google/callback
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""

    # ── GitHub OAuth ──────────────────────────────────────────
    # github.com/settings/developers → New OAuth App
    # Callback URL: http://127.0.0.1:8001/auth/github/callback
    GITHUB_CLIENT_ID: str = ""
    GITHUB_CLIENT_SECRET: str = ""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


settings = Settings()
