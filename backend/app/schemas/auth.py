# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — AUTH SCHEMAS (Pydantic v2)
# ═══════════════════════════════════════════════════════════
from pydantic import BaseModel, EmailStr, Field


# ── Send OTP ──────────────────────────────────────────────────
class SendOTPRequest(BaseModel):
    email: EmailStr
    name:  str = Field("User", min_length=1, max_length=120)


# ── Register (requires OTP verification) ─────────────────────
class RegisterRequest(BaseModel):
    name:     str      = Field(..., min_length=2, max_length=120, examples=["Ali Ahmed"])
    email:    EmailStr = Field(..., examples=["ali@example.com"])
    password: str      = Field(..., min_length=6,  examples=["secret123"])
    city:     str      = Field("Karachi", examples=["Karachi"])
    otp:      str      = Field(..., min_length=6, max_length=6, examples=["123456"])


# ── Login ─────────────────────────────────────────────────────
class LoginRequest(BaseModel):
    email:    EmailStr
    password: str


# ── Token ─────────────────────────────────────────────────────
class TokenResponse(BaseModel):
    access_token: str
    token_type:   str = "bearer"
    expires_in:   int                   # seconds


# ── User output ───────────────────────────────────────────────
class UserOut(BaseModel):
    id:             int
    name:           str
    email:          str
    city:           str
    is_active:      bool
    email_verified: bool = False
    role:           str  = "ordinary"

    model_config = {"from_attributes": True}


# ── Update profile ────────────────────────────────────────────
class UpdateProfileRequest(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=120)
    city: str | None = None


# ── Account Recovery / Password Reset ─────────────────────────
class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ForgotPasswordResponse(BaseModel):
    message:            str
    expires_in_seconds: int


class VerifyResetCodeRequest(BaseModel):
    email: EmailStr
    code:  str = Field(..., min_length=6, max_length=6, pattern=r"^\d{6}$")


class VerifyResetCodeResponse(BaseModel):
    message:            str
    reset_token:        str
    expires_in_seconds: int


class ResetPasswordConfirmRequest(BaseModel):
    reset_token:  str = Field(..., min_length=16, max_length=256)
    new_password: str = Field(..., min_length=8, max_length=128)


class MessageResponse(BaseModel):
    message: str


# ── OAuth Handoff & Explicit Account Linking ──────────────────
class OAuthExchangeRequest(BaseModel):
    code: str = Field(..., min_length=16, max_length=256)


class OAuthLinkConfirmRequest(BaseModel):
    link_code:        str  = Field(..., min_length=16, max_length=256)
    password:         str  = Field(..., min_length=1, max_length=128)
    replace_existing: bool = False
