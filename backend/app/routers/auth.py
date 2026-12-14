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
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

from app.database import get_db
from app.config import settings
from app.core.security import create_user_access_token, verify_password
from app.core.dependencies import get_current_user
from app.schemas.auth import (
    SendOTPRequest, RegisterRequest, LoginRequest,
    TokenResponse, UserOut, UpdateProfileRequest,
    ForgotPasswordRequest, ForgotPasswordResponse,
    VerifyResetCodeRequest, VerifyResetCodeResponse,
    ResetPasswordConfirmRequest, MessageResponse,
    OAuthExchangeRequest, OAuthLinkConfirmRequest,
)
from app.services import otp_store
from app.services.email_service import send_otp_email
from app.services.oauth_service import (
    OAUTH_STATE_COOKIE_NAME,
    build_frontend_redirect,
    consume_handoff_code,
    consume_oauth_state,
    consume_pending_link_code,
    issue_handoff_code,
    issue_oauth_state,
    issue_pending_link_code,
)
from app.services.password_reset_service import (
    PasswordResetDeliveryError,
    PasswordResetInvalidError,
    PasswordResetRateLimitError,
    confirm_password_reset,
    request_password_reset,
    verify_password_reset_code,
)
from app.services.user_service import (
    get_user_by_email, get_user_by_id, get_user_by_oauth,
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
    delivered = send_otp_email(to_email=data.email, otp=otp, name=data.name)
    if not delivered:
        otp_store.revoke(data.email)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Email verification delivery is not configured or temporarily unavailable.",
        )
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
    token = create_user_access_token(user)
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
    token = create_user_access_token(user)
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
    token = create_user_access_token(user)
    return TokenResponse(
        access_token = token,
        expires_in   = settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


# ═══════════════════════════════════════════════════════════
# ACCOUNT RECOVERY — FORGOT PASSWORD
# ═══════════════════════════════════════════════════════════
@router.post(
    "/forgot-password/request",
    response_model=ForgotPasswordResponse,
    status_code=status.HTTP_200_OK,
    summary="Request an expiring 6-digit password reset code",
)
def forgot_password_request(
    data:     ForgotPasswordRequest,
    response: Response,
    db:       Session = Depends(get_db),
):
    """
    Sends a 6-digit single-use password reset code if an active account exists
    for the given email. Always returns a generic success message for unknown
    accounts when mail delivery is configured.
    """
    response.headers["Cache-Control"] = "no-store"
    try:
        return request_password_reset(db, data.email)
    except PasswordResetRateLimitError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
        )
    except PasswordResetDeliveryError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )


@router.post(
    "/forgot-password/verify",
    response_model=VerifyResetCodeResponse,
    status_code=status.HTTP_200_OK,
    summary="Verify a 6-digit password reset code",
)
def forgot_password_verify(
    data:     VerifyResetCodeRequest,
    response: Response,
    db:       Session = Depends(get_db),
):
    """
    Verifies the 6-digit reset code (single-use, expiring, attempt-limited) and
    returns a short-lived single-use reset token in the response body.
    """
    response.headers["Cache-Control"] = "no-store"
    try:
        return verify_password_reset_code(db, data.email, data.code)
    except PasswordResetInvalidError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


@router.post(
    "/forgot-password/confirm",
    response_model=MessageResponse,
    status_code=status.HTTP_200_OK,
    summary="Set a new password using a verified reset token",
)
def forgot_password_confirm(
    data:     ResetPasswordConfirmRequest,
    response: Response,
    db:       Session = Depends(get_db),
):
    """
    Consumes the verified single-use reset token, updates the user's password
    using bcrypt, and invalidates all previously issued JWT sessions for this account.
    """
    response.headers["Cache-Control"] = "no-store"
    try:
        return confirm_password_reset(db, data.reset_token, data.new_password)
    except PasswordResetInvalidError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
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
# OAUTH HELPERS, HANDOFF EXCHANGE & EXPLICIT ACCOUNT LINKING
# ═══════════════════════════════════════════════════════════
def _oauth_redirect(
    page: str,
    params: dict[str, str] | None = None,
    *,
    clear_state_cookie: bool = False,
) -> RedirectResponse:
    resp = RedirectResponse(
        url=build_frontend_redirect(page, params),
        status_code=status.HTTP_302_FOUND,
    )
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["Referrer-Policy"] = "no-referrer"
    if clear_state_cookie:
        resp.delete_cookie(
            key=OAUTH_STATE_COOKIE_NAME,
            path="/",
            httponly=True,
            samesite="lax",
            secure=settings.cookie_secure,
        )
    return resp


def _complete_verified_oauth_login(
    db: Session,
    *,
    provider: str,
    oauth_id: str,
    email: str,
    name: str,
) -> RedirectResponse:
    """
    Resolve a verified provider identity without silent account linking:
      1. Existing verified (provider, oauth_id) login -> issue single-use handoff code.
      2. Unmatched provider identity colliding with an existing email -> refuse silent
         auto-link and issue a short-lived link challenge requiring explicit proof of
         ownership via POST /auth/oauth/link.
      3. Brand-new email -> create ordinary OAuth account and issue single-use handoff code.
    """
    user = get_user_by_oauth(db, provider, oauth_id)
    if user:
        if not user.is_active:
            return _oauth_redirect(
                "login.html",
                {"error": "account_disabled"},
                clear_state_cookie=True,
            )
    else:
        existing = get_user_by_email(db, email)
        if existing:
            link_code = issue_pending_link_code(provider, oauth_id, email)
            return _oauth_redirect(
                "login.html",
                {
                    "error": "account_link_required",
                    "provider": provider,
                    "link_code": link_code,
                },
                clear_state_cookie=True,
            )
        user = create_oauth_user(
            db,
            name=name,
            email=email,
            oauth_provider=provider,
            oauth_id=oauth_id,
        )

    handoff_code = issue_handoff_code(user.id, provider)
    return _oauth_redirect(
        "dashboard.html",
        {"oauth_code": handoff_code},
        clear_state_cookie=True,
    )


@router.post(
    "/oauth/exchange",
    response_model=TokenResponse,
    status_code=status.HTTP_200_OK,
    summary="Exchange a short-lived single-use OAuth handoff code for a session JWT",
)
def oauth_exchange(
    data:     OAuthExchangeRequest,
    response: Response,
    db:       Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    consumed = consume_handoff_code(data.code)
    if consumed is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid, expired, or already used OAuth sign-in code.",
        )
    user_id, _provider = consumed
    user = get_user_by_id(db, user_id)
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account is unavailable or disabled.",
        )
    token = create_user_access_token(user)
    return TokenResponse(
        access_token=token,
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.post(
    "/oauth/link",
    response_model=UserOut,
    status_code=status.HTTP_200_OK,
    summary="Explicitly link a verified OAuth identity to the signed-in account",
)
def oauth_link_account(
    data:         OAuthLinkConfirmRequest,
    response:     Response,
    db:           Session = Depends(get_db),
    current_user          = Depends(get_current_user),
):
    """
    Requires an active authenticated session AND password verification as explicit
    proof of ownership before linking an unmatched OAuth identity to an existing account.
    """
    response.headers["Cache-Control"] = "no-store"
    if not current_user.password_hash or not verify_password(data.password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid password. Explicit password confirmation is required to link an OAuth provider.",
        )
    if current_user.oauth_provider and not data.replace_existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"This account is already linked to {current_user.oauth_provider}. "
                "Confirm replacement explicitly to switch linked OAuth providers."
            ),
        )
    pending = consume_pending_link_code(data.link_code, expected_email=current_user.email)
    if pending is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid, expired, or mismatched OAuth link challenge.",
        )
    provider, oauth_id = pending
    owner = get_user_by_oauth(db, provider, oauth_id)
    if owner is not None and owner.id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This OAuth identity is already linked to another account.",
        )
    current_user.oauth_provider = provider
    current_user.oauth_id = oauth_id
    current_user.email_verified = True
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
    """Redirect browser to Google consent screen with browser-bound CSRF state."""
    if not (settings.GOOGLE_CLIENT_ID and settings.GOOGLE_CLIENT_SECRET):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google OAuth is not configured on this server.",
        )
    state, cookie_value = issue_oauth_state("google")
    redirect_uri = f"{settings.BACKEND_URL}/auth/google/callback"
    query = urlencode(
        {
            "client_id":     settings.GOOGLE_CLIENT_ID,
            "redirect_uri":  redirect_uri,
            "response_type": "code",
            "scope":         "openid email profile",
            "state":         state,
            "prompt":        "select_account",
        }
    )
    resp = RedirectResponse(f"{GOOGLE_AUTH_URL}?{query}", status_code=status.HTTP_302_FOUND)
    resp.headers["Cache-Control"] = "no-store"
    resp.set_cookie(
        key=OAUTH_STATE_COOKIE_NAME,
        value=cookie_value,
        max_age=settings.OAUTH_STATE_TTL_SECONDS,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
    )
    return resp


@router.get("/google/callback", include_in_schema=False)
def google_callback(
    request: Request,
    code:    str | None = None,
    state:   str | None = None,
    error:   str | None = None,
    db:      Session    = Depends(get_db),
):
    """Validate browser/provider-bound state, verify Google identity, issue single-use handoff code."""
    cookie_value = request.cookies.get(OAUTH_STATE_COOKIE_NAME)

    if not (settings.GOOGLE_CLIENT_ID and settings.GOOGLE_CLIENT_SECRET):
        return _oauth_redirect("login.html", {"error": "oauth_not_configured"}, clear_state_cookie=True)

    if error:
        consume_oauth_state("google", state, cookie_value)
        return _oauth_redirect("login.html", {"error": "oauth_denied"}, clear_state_cookie=True)

    if not code or not consume_oauth_state("google", state, cookie_value):
        return _oauth_redirect("login.html", {"error": "oauth_state_invalid"}, clear_state_cookie=True)

    redirect_uri = f"{settings.BACKEND_URL}/auth/google/callback"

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
            access_token = tokens.get("access_token")
            if not access_token:
                raise ValueError("Missing Google access token")

            info_resp = client.get(
                GOOGLE_USERINFO_URL,
                headers={"Authorization": f"Bearer {access_token}"},
            )
            info_resp.raise_for_status()
            info = info_resp.json()
    except Exception:
        return _oauth_redirect("login.html", {"error": "google_failed"}, clear_state_cookie=True)

    google_id = str(info.get("sub") or "").strip()
    email = str(info.get("email") or "").strip().lower()
    email_verified = info.get("email_verified") is True
    name = (info.get("name") or "").strip() or (email.split("@")[0] if email else "User")

    if not google_id or not email:
        return _oauth_redirect("login.html", {"error": "no_email"}, clear_state_cookie=True)
    if not email_verified:
        return _oauth_redirect("login.html", {"error": "unverified_email"}, clear_state_cookie=True)

    return _complete_verified_oauth_login(
        db,
        provider="google",
        oauth_id=google_id,
        email=email,
        name=name,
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
    """Redirect browser to GitHub consent screen with browser-bound CSRF state."""
    if not (settings.GITHUB_CLIENT_ID and settings.GITHUB_CLIENT_SECRET):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GitHub OAuth is not configured on this server.",
        )
    state, cookie_value = issue_oauth_state("github")
    redirect_uri = f"{settings.BACKEND_URL}/auth/github/callback"
    query = urlencode(
        {
            "client_id":    settings.GITHUB_CLIENT_ID,
            "redirect_uri": redirect_uri,
            "scope":        "read:user user:email",
            "state":        state,
        }
    )
    resp = RedirectResponse(f"{GITHUB_AUTH_URL}?{query}", status_code=status.HTTP_302_FOUND)
    resp.headers["Cache-Control"] = "no-store"
    resp.set_cookie(
        key=OAUTH_STATE_COOKIE_NAME,
        value=cookie_value,
        max_age=settings.OAUTH_STATE_TTL_SECONDS,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
    )
    return resp


@router.get("/github/callback", include_in_schema=False)
def github_callback(
    request: Request,
    code:    str | None = None,
    state:   str | None = None,
    error:   str | None = None,
    db:      Session    = Depends(get_db),
):
    """Validate browser/provider-bound state, verify GitHub primary email, issue single-use handoff code."""
    cookie_value = request.cookies.get(OAUTH_STATE_COOKIE_NAME)

    if not (settings.GITHUB_CLIENT_ID and settings.GITHUB_CLIENT_SECRET):
        return _oauth_redirect("login.html", {"error": "oauth_not_configured"}, clear_state_cookie=True)

    if error:
        consume_oauth_state("github", state, cookie_value)
        return _oauth_redirect("login.html", {"error": "oauth_denied"}, clear_state_cookie=True)

    if not code or not consume_oauth_state("github", state, cookie_value):
        return _oauth_redirect("login.html", {"error": "oauth_state_invalid"}, clear_state_cookie=True)

    redirect_uri = f"{settings.BACKEND_URL}/auth/github/callback"

    try:
        with httpx.Client(timeout=10) as client:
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
            if not access_token:
                raise ValueError("Missing GitHub access token")

            auth_headers = {
                "Authorization": f"Bearer {access_token}",
                "Accept":        "application/vnd.github+json",
            }

            info_resp = client.get(GITHUB_USERINFO_URL, headers=auth_headers)
            info_resp.raise_for_status()
            info = info_resp.json()

            # Always verify primary+verified email via /user/emails rather than trusting profile email
            emails_resp = client.get(GITHUB_EMAILS_URL, headers=auth_headers)
            emails_resp.raise_for_status()
            email = ""
            for entry in emails_resp.json():
                if entry.get("primary") is True and entry.get("verified") is True and entry.get("email"):
                    email = str(entry["email"]).strip().lower()
                    break
    except Exception:
        return _oauth_redirect("login.html", {"error": "github_failed"}, clear_state_cookie=True)

    github_id = str(info.get("id") or "").strip()
    if not github_id:
        return _oauth_redirect("login.html", {"error": "github_failed"}, clear_state_cookie=True)
    if not email:
        return _oauth_redirect("login.html", {"error": "unverified_email"}, clear_state_cookie=True)

    name = (info.get("name") or info.get("login") or email.split("@")[0]).strip()
    return _complete_verified_oauth_login(
        db,
        provider="github",
        oauth_id=github_id,
        email=email,
        name=name,
    )
