# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — AUTH ROUTER
# POST /auth/send-otp        — send OTP email before register
# POST /auth/register        — create account (OTP required)
# POST /auth/login           — login via Swagger form
# POST /auth/login/json      — login via JSON (frontend)
# GET  /auth/me              — get current user
# PUT  /auth/me              — update profile
# GET  /auth/google          — start Google OAuth flow
# GET  /auth/google/callback — Google OAuth callback
# GET  /auth/github          — start GitHub OAuth flow
# GET  /auth/github/callback — GitHub OAuth callback
# ═══════════════════════════════════════════════════════════
import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import RedirectResponse
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

from app.database import get_db
from app.config import settings
from app.core.security import create_access_token
from app.core.dependencies import get_current_user
from app.schemas.auth import (
    SendOTPRequest, RegisterRequest, LoginRequest,
    TokenResponse, UserOut, UpdateProfileRequest,
)
from app.services import otp_store
from app.services.email_service import send_otp_email
from app.services.user_service import (
    get_user_by_email, get_user_by_oauth,
    create_user, create_oauth_user, authenticate_user,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])


# ── Send OTP ─────────────────────────────────────────────────
@router.post(
    "/send-otp",
    status_code=status.HTTP_200_OK,
    summary="Send a 6-digit OTP to the given email address",
)
def send_otp(data: SendOTPRequest, db: Session = Depends(get_db)):
    """
    Generates a 6-digit OTP, stores it in memory for 5 min,
    and emails it to the user.  Call this before /register.
    """
    # Prevent sending OTP if email is already registered
    if get_user_by_email(db, data.email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An account with this email already exists.",
        )
    otp = otp_store.generate_and_save(data.email)
    send_otp_email(to_email=data.email, otp=otp, name=data.name)
    return {"message": "OTP sent. Check your email (expires in 5 minutes)."}


# ── Register ─────────────────────────────────────────────────
@router.post(
    "/register",
    response_model=TokenResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new account (OTP verification required)",
)
def register(data: RegisterRequest, db: Session = Depends(get_db)):
    # 1. Duplicate-email check
    if get_user_by_email(db, data.email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An account with this email already exists.",
        )
    # 2. Verify OTP
    if not otp_store.verify(data.email, data.otp):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired OTP. Please request a new code.",
        )
    # 3. Create user & issue token
    user  = create_user(db, data)
    token = create_access_token({"sub": str(user.id)})
    return TokenResponse(
        access_token = token,
        expires_in   = settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


# ── Login — OAuth2 form (Swagger UI) ─────────────────────────
@router.post(
    "/login",
    response_model=TokenResponse,
    summary="Login (form-data — Swagger UI compatible)",
)
def login(
    form: OAuth2PasswordRequestForm = Depends(),
    db:   Session                   = Depends(get_db),
):
    user = authenticate_user(db, form.username, form.password)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = create_access_token({"sub": str(user.id)})
    return TokenResponse(
        access_token = token,
        expires_in   = settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


# ── Login — JSON body (frontend) ──────────────────────────────
@router.post(
    "/login/json",
    response_model=TokenResponse,
    summary="Login with JSON body (frontend-friendly)",
)
def login_json(data: LoginRequest, db: Session = Depends(get_db)):
    user = authenticate_user(db, data.email, data.password)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password.",
        )
    token = create_access_token({"sub": str(user.id)})
    return TokenResponse(
        access_token = token,
        expires_in   = settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


# ── Me ────────────────────────────────────────────────────────
@router.get("/me", response_model=UserOut, summary="Get current user profile")
def me(current_user=Depends(get_current_user)):
    return current_user


@router.put("/me", response_model=UserOut, summary="Update name or city")
def update_me(
    data:         UpdateProfileRequest,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    if data.name is not None:
        current_user.name = data.name.strip()
    if data.city is not None:
        current_user.city = data.city
    db.commit()
    db.refresh(current_user)
    return current_user


# ═══════════════════════════════════════════════════════════
# GOOGLE OAUTH
# ═══════════════════════════════════════════════════════════
GOOGLE_AUTH_URL     = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL    = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo"


@router.get("/google", summary="Start Google OAuth login", include_in_schema=False)
def google_login():
    """Redirect browser to Google consent screen."""
    if not settings.GOOGLE_CLIENT_ID:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google OAuth is not configured on this server.",
        )
    redirect_uri = f"{settings.BACKEND_URL}/auth/google/callback"
    url = (
        f"{GOOGLE_AUTH_URL}"
        f"?client_id={settings.GOOGLE_CLIENT_ID}"
        f"&redirect_uri={redirect_uri}"
        f"&response_type=code"
        f"&scope=openid%20email%20profile"
        f"&access_type=offline"
        f"&prompt=select_account"
    )
    return RedirectResponse(url)


@router.get("/google/callback", include_in_schema=False)
def google_callback(code: str, db: Session = Depends(get_db)):
    """Exchange code → tokens → user info → issue JWT → redirect to frontend."""
    redirect_uri = f"{settings.BACKEND_URL}/auth/google/callback"

    # 1. Exchange code for tokens
    try:
        with httpx.Client(timeout=10) as client:
            token_resp = client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "code":          code,
                    "client_id":     settings.GOOGLE_CLIENT_ID,
                    "client_secret": settings.GOOGLE_CLIENT_SECRET,
                    "redirect_uri":  redirect_uri,
                    "grant_type":    "authorization_code",
                },
            )
            token_resp.raise_for_status()
            tokens = token_resp.json()

            # 2. Fetch user info
            info_resp = client.get(
                GOOGLE_USERINFO_URL,
                headers={"Authorization": f"Bearer {tokens['access_token']}"},
            )
            info_resp.raise_for_status()
            info = info_resp.json()
    except Exception as exc:
        return RedirectResponse(
            f"{settings.FRONTEND_ORIGIN}/login.html?error=google_failed"
        )

    email     = info.get("email", "").lower()
    name      = info.get("name") or email.split("@")[0]
    google_id = str(info.get("sub", ""))

    if not email:
        return RedirectResponse(
            f"{settings.FRONTEND_ORIGIN}/login.html?error=no_email"
        )

    # 3. Find or create user
    user = get_user_by_oauth(db, "google", google_id)
    if not user:
        user = get_user_by_email(db, email)
        if user:
            # Existing email account — link OAuth
            user.oauth_provider = "google"
            user.oauth_id       = google_id
            user.email_verified = True
            db.commit()
            db.refresh(user)
        else:
            user = create_oauth_user(
                db,
                name=name,
                email=email,
                oauth_provider="google",
                oauth_id=google_id,
            )

    # 4. Issue JWT and redirect to frontend
    token = create_access_token({"sub": str(user.id)})
    return RedirectResponse(
        f"{settings.FRONTEND_ORIGIN}/dashboard.html?token={token}"
    )


# ═══════════════════════════════════════════════════════════
# GITHUB OAUTH
# ═══════════════════════════════════════════════════════════
GITHUB_AUTH_URL     = "https://github.com/login/oauth/authorize"
GITHUB_TOKEN_URL    = "https://github.com/login/oauth/access_token"
GITHUB_USERINFO_URL = "https://api.github.com/user"
GITHUB_EMAILS_URL   = "https://api.github.com/user/emails"


@router.get("/github", summary="Start GitHub OAuth login", include_in_schema=False)
def github_login():
    """Redirect browser to GitHub consent screen."""
    if not settings.GITHUB_CLIENT_ID:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GitHub OAuth is not configured on this server.",
        )
    redirect_uri = f"{settings.BACKEND_URL}/auth/github/callback"
    url = (
        f"{GITHUB_AUTH_URL}"
        f"?client_id={settings.GITHUB_CLIENT_ID}"
        f"&redirect_uri={redirect_uri}"
        f"&scope=read:user%20user:email"
    )
    return RedirectResponse(url)


@router.get("/github/callback", include_in_schema=False)
def github_callback(code: str, db: Session = Depends(get_db)):
    """Exchange code → access token → user info → issue JWT → redirect."""
    redirect_uri = f"{settings.BACKEND_URL}/auth/github/callback"

    try:
        with httpx.Client(timeout=10) as client:
            # 1. Exchange code for access token
            token_resp = client.post(
                GITHUB_TOKEN_URL,
                headers={"Accept": "application/json"},
                data={
                    "client_id":     settings.GITHUB_CLIENT_ID,
                    "client_secret": settings.GITHUB_CLIENT_SECRET,
                    "code":          code,
                    "redirect_uri":  redirect_uri,
                },
            )
            token_resp.raise_for_status()
            access_token = token_resp.json().get("access_token", "")

            auth_header = {"Authorization": f"Bearer {access_token}"}

            # 2. Fetch basic profile
            info_resp = client.get(GITHUB_USERINFO_URL, headers=auth_header)
            info_resp.raise_for_status()
            info = info_resp.json()

            # 3. Fetch verified email (GitHub may hide it in profile)
            email = (info.get("email") or "").lower()
            if not email:
                emails_resp = client.get(GITHUB_EMAILS_URL, headers=auth_header)
                for e in emails_resp.json():
                    if e.get("primary") and e.get("verified"):
                        email = e["email"].lower()
                        break
    except Exception:
        return RedirectResponse(
            f"{settings.FRONTEND_ORIGIN}/login.html?error=github_failed"
        )

    if not email:
        return RedirectResponse(
            f"{settings.FRONTEND_ORIGIN}/login.html?error=no_email"
        )

    name      = info.get("name") or info.get("login") or email.split("@")[0]
    github_id = str(info.get("id", ""))

    # 4. Find or create user
    user = get_user_by_oauth(db, "github", github_id)
    if not user:
        user = get_user_by_email(db, email)
        if user:
            user.oauth_provider = "github"
            user.oauth_id       = github_id
            user.email_verified = True
            db.commit()
            db.refresh(user)
        else:
            user = create_oauth_user(
                db,
                name=name,
                email=email,
                oauth_provider="github",
                oauth_id=github_id,
            )

    # 5. Issue JWT and redirect to frontend
    token = create_access_token({"sub": str(user.id)})
    return RedirectResponse(
        f"{settings.FRONTEND_ORIGIN}/dashboard.html?token={token}"
    )
