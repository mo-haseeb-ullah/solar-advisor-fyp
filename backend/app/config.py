# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — APP CONFIGURATION
# Reads values from .env file via pydantic-settings and
# enforces strict HTTPS/secret/CORS rules in staging/production.
# ═══════════════════════════════════════════════════════════
from urllib.parse import urlparse

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


_VALID_APP_ENVS = frozenset({"development", "staging", "production"})
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "0.0.0.0"})
_KNOWN_WEAK_SECRET_SUBSTRINGS = (
    "dev-secret-key",
    "dev-local-secret-key",
    "change-in-production",
    "change-this-to",
    "change-me",
    "replace-with",
    "your-secret",
)


def _validate_https_origin(raw: str, field_name: str, *, allow_path: bool = False) -> str:
    value = (raw or "").strip().rstrip("/")
    if not value:
        raise ValueError(f"{field_name} must be set to a valid https:// URL.")
    if value == "*" or value.lower() == "null":
        raise ValueError(f"{field_name} cannot be '*' or 'null' in staging/production.")
    parsed = urlparse(value)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"{field_name} must use https:// in staging/production.")
    if not parsed.hostname:
        raise ValueError(f"{field_name} must include a valid hostname.")
    if parsed.hostname.lower() in _LOOPBACK_HOSTS:
        raise ValueError(f"{field_name} cannot use a loopback host ({parsed.hostname}) in staging/production.")
    if parsed.username or parsed.password:
        raise ValueError(f"{field_name} must not embed credentials.")
    if parsed.query or parsed.fragment:
        raise ValueError(f"{field_name} must not include query parameters or fragments.")
    if not allow_path and parsed.path not in ("", "/"):
        raise ValueError(f"{field_name} must be an origin without a path (e.g. https://app.example.com).")
    return value


class Settings(BaseSettings):
    # Environment ("development" | "staging" | "production")
    APP_ENV: str = "development"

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
    ENABLE_API_DOCS: bool | None = None

    # URLs & CORS
    FRONTEND_ORIGIN: str = "http://127.0.0.1:5500"
    BACKEND_URL: str = "http://127.0.0.1:8001"
    CORS_ALLOWED_ORIGINS: str = ""

    # ── Email / SMTP (Gmail recommended) ──────────────────────
    # Use a Gmail App Password (Google Account → Security → App Passwords)
    # MAIL_TRANSPORT: "auto" | "smtp" | "brevo" | "disabled"
    MAIL_TRANSPORT: str = "auto"
    BREVO_API_KEY: str = ""
    BREVO_SENDER_EMAIL: str = ""
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USE_TLS: bool = True
    SMTP_FROM: str = ""        # Optional sender address; defaults to SMTP_USER
    SMTP_USER: str = ""        # your Gmail address e.g. you@gmail.com
    SMTP_PASSWORD: str = ""    # 16-char Gmail App Password

    # ── Account Recovery / Password Reset ─────────────────────
    PASSWORD_RESET_CODE_TTL_MINUTES: int = 10
    PASSWORD_RESET_TOKEN_TTL_MINUTES: int = 10
    PASSWORD_RESET_MAX_ATTEMPTS: int = 5
    PASSWORD_RESET_RATE_LIMIT_MAX: int = 5
    PASSWORD_RESET_RATE_LIMIT_WINDOW_SECONDS: int = 900

    # ── OAuth Security TTLs ───────────────────────────────────
    OAUTH_STATE_TTL_SECONDS: int = 300
    OAUTH_HANDOFF_TTL_SECONDS: int = 60
    OAUTH_LINK_TTL_SECONDS: int = 300

    # ── Google OAuth ──────────────────────────────────────────
    # console.cloud.google.com → APIs & Services → Credentials
    # Dev Redirect URI:     http://127.0.0.1:8001/auth/google/callback
    # Staging Redirect URI: https://<staging-host>/api/auth/google/callback
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""

    # ── GitHub OAuth ──────────────────────────────────────────
    # github.com/settings/developers → New OAuth App
    # Dev Callback URL:     http://127.0.0.1:8001/auth/github/callback
    # Staging Callback URL: https://<staging-host>/api/auth/github/callback
    GITHUB_CLIENT_ID: str = ""
    GITHUB_CLIENT_SECRET: str = ""

    # ── Optional AI Bill Scanner (Google Gemini API) ──────────
    # Obtain a key from aistudio.google.com (backend-only; never expose to frontend)
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"
    BILL_SCANNER_MAX_MB: int = 5

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @model_validator(mode="after")
    def _normalize_and_validate(self) -> "Settings":
        self.APP_ENV = (self.APP_ENV or "development").strip().lower()
        if self.APP_ENV not in _VALID_APP_ENVS:
            raise ValueError(
                f"APP_ENV must be one of {sorted(_VALID_APP_ENVS)}, got '{self.APP_ENV}'."
            )

        self.FRONTEND_ORIGIN = (self.FRONTEND_ORIGIN or "").strip().rstrip("/")
        self.BACKEND_URL = (self.BACKEND_URL or "").strip().rstrip("/")

        if self.is_deployed:
            errors: list[str] = []

            if self.DEBUG:
                errors.append("DEBUG must be false when APP_ENV is staging or production.")

            secret = (self.SECRET_KEY or "").strip()
            secret_lower = secret.lower()
            if (
                len(secret) < 32
                or len(set(secret)) < 8
                or any(marker in secret_lower for marker in _KNOWN_WEAK_SECRET_SUBSTRINGS)
            ):
                errors.append(
                    "SECRET_KEY must be a strong non-placeholder secret of at least 32 characters."
                )

            try:
                self.FRONTEND_ORIGIN = _validate_https_origin(
                    self.FRONTEND_ORIGIN, "FRONTEND_ORIGIN", allow_path=False
                )
            except ValueError as exc:
                errors.append(str(exc))

            try:
                self.BACKEND_URL = _validate_https_origin(
                    self.BACKEND_URL, "BACKEND_URL", allow_path=True
                )
            except ValueError as exc:
                errors.append(str(exc))

            for raw_origin in self._parsed_extra_cors_origins():
                try:
                    _validate_https_origin(raw_origin, "CORS_ALLOWED_ORIGINS", allow_path=False)
                except ValueError as exc:
                    errors.append(str(exc))

            if errors:
                raise ValueError(
                    f"Invalid {self.APP_ENV} configuration: " + " | ".join(errors)
                )

        return self

    def _parsed_extra_cors_origins(self) -> list[str]:
        if not (self.CORS_ALLOWED_ORIGINS or "").strip():
            return []
        return [
            item.strip().rstrip("/")
            for item in self.CORS_ALLOWED_ORIGINS.split(",")
            if item.strip()
        ]

    @property
    def is_development(self) -> bool:
        return self.APP_ENV == "development"

    @property
    def is_deployed(self) -> bool:
        return self.APP_ENV in ("staging", "production")

    @property
    def cookie_secure(self) -> bool:
        return self.is_deployed or self.BACKEND_URL.lower().startswith("https://")

    @property
    def api_docs_enabled(self) -> bool:
        if self.ENABLE_API_DOCS is not None:
            return bool(self.ENABLE_API_DOCS)
        return self.is_development

    @property
    def resolved_cors_origins(self) -> list[str]:
        origins: list[str] = []
        candidates = [self.FRONTEND_ORIGIN, *self._parsed_extra_cors_origins()]
        if self.is_development:
            candidates.extend(
                [
                    "http://localhost:5500",
                    "http://127.0.0.1:5500",
                    "null",  # file:// origin during local development only
                ]
            )
        for origin in candidates:
            cleaned = (origin or "").strip()
            if cleaned != "null":
                cleaned = cleaned.rstrip("/")
            if cleaned and cleaned not in origins:
                origins.append(cleaned)
        return origins


settings = Settings()
