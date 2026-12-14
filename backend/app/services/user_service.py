# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — USER SERVICE
# Database operations for User accounts.
# ═══════════════════════════════════════════════════════════
from sqlalchemy.orm import Session

from app.models.user import User
from app.core.security import hash_password, verify_password
from app.schemas.auth import RegisterRequest


# ── Read ──────────────────────────────────────────────────────
def get_user_by_email(db: Session, email: str) -> User | None:
    return db.query(User).filter(User.email == email.lower()).first()


def get_user_by_id(db: Session, user_id: int) -> User | None:
    return db.query(User).filter(User.id == user_id).first()


def get_user_by_oauth(db: Session, provider: str, oauth_id: str) -> User | None:
    """Find a user by their OAuth provider + provider user-id."""
    return db.query(User).filter(
        User.oauth_provider == provider,
        User.oauth_id       == oauth_id,
    ).first()


# ── Create ────────────────────────────────────────────────────
def create_user(db: Session, data: RegisterRequest) -> User:
    """Create a standard (email+password) user. OTP already verified by caller."""
    user = User(
        name           = data.name.strip(),
        email          = data.email.lower(),
        password_hash  = hash_password(data.password),
        city           = data.city,
        email_verified = True,       # OTP was verified before registration
        role           = "ordinary", # server-side default; never elevated via public signup
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def create_oauth_user(
    db: Session,
    *,
    name:           str,
    email:          str,
    oauth_provider: str,
    oauth_id:       str,
    city:           str = "Karachi",
) -> User:
    """Create a user authenticated via Google / GitHub OAuth."""
    user = User(
        name           = name,
        email          = email.lower(),
        password_hash  = None,        # no password for OAuth users
        city           = city,
        email_verified = True,        # provider already verified the email
        oauth_provider = oauth_provider,
        oauth_id       = oauth_id,
        role           = "ordinary",  # server-side default for OAuth signups
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


# ── Authenticate ──────────────────────────────────────────────
def authenticate_user(db: Session, email: str, password: str) -> User | None:
    """Return user if credentials are valid, else None."""
    user = get_user_by_email(db, email)
    if not user:
        return None
    if user.password_hash is None:
        # OAuth-only account — cannot log in with a password
        return None
    if not verify_password(password, user.password_hash):
        return None
    if not user.is_active:
        return None
    return user


# ── Update ────────────────────────────────────────────────────
def update_user_profile(
    db:   Session,
    user: User,
    name: str | None = None,
    city: str | None = None,
) -> User:
    if name is not None:
        user.name = name.strip()
    if city is not None:
        user.city = city
    db.commit()
    db.refresh(user)
    return user
