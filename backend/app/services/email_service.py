# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — EMAIL SERVICE
# Sends registration OTP and password reset emails via SMTP or Brevo HTTPS.
#
# Transport modes (MAIL_TRANSPORT):
#   - "auto" (default): uses SMTP when SMTP_HOST + SMTP_USER +
#     SMTP_PASSWORD are set. Otherwise:
#       * Registration OTP falls back to console dev-mode print.
#       * Password reset refuses to log secrets and returns False
#         (caller returns HTTP 503) unless SMTP is configured.
#   - "smtp": always sends via SMTP_HOST:SMTP_PORT (supports
#     SMTP_USE_TLS=False and empty auth for local test SMTP
#     capture servers such as Mailpit / Python local SMTP).
#   - "disabled": always returns False (simulates delivery failure).
#
# Security: Never logs passwords, SMTP secrets, or reset codes.
# ═══════════════════════════════════════════════════════════
from html import escape as html_escape
import smtplib
import httpx
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

from app.config import settings


def is_mail_delivery_configured() -> bool:
    """Return True if an actual email delivery transport is configured."""
    transport = (settings.MAIL_TRANSPORT or "auto").strip().lower()
    if transport == "brevo":
        return bool(settings.BREVO_API_KEY.strip() and settings.BREVO_SENDER_EMAIL.strip())
    if transport == "disabled":
        return False
    if transport == "smtp":
        return bool((settings.SMTP_HOST or "").strip() and settings.SMTP_PORT)
    # "auto": require full SMTP credentials so we never silently fail or spoof
    return bool(
        (settings.SMTP_HOST or "").strip()
        and (settings.SMTP_USER or "").strip()
        and (settings.SMTP_PASSWORD or "").strip()
    )


def _resolve_sender() -> str:
    return (
        (settings.SMTP_FROM or "").strip()
        or (settings.SMTP_USER or "").strip()
        or "no-reply@solar-advisor.local"
    )


def _send_message(
    *,
    to_email: str,
    subject: str,
    plain: str,
    html: str,
    purpose: str,
) -> bool:
    """Deliver a multipart plain+HTML message via configured transport."""
    if not is_mail_delivery_configured():
        return False

    if settings.MAIL_TRANSPORT.strip().lower() == "brevo":
        try:
            response = httpx.post(
                "https://api.brevo.com/v3/smtp/email",
                headers={"api-key": settings.BREVO_API_KEY.strip()},
                json={
                    "sender": {"name": "Solar Advisor", "email": settings.BREVO_SENDER_EMAIL.strip()},
                    "to": [{"email": to_email}],
                    "subject": subject,
                    "textContent": plain,
                    "htmlContent": html,
                },
                timeout=10,
            )
            return response.status_code == 201
        except httpx.HTTPError:
            return False

    sender = _resolve_sender()
    try:
        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = f"Solar Advisor <{sender}>"
        msg["To"] = to_email

        msg.attach(MIMEText(plain, "plain", "utf-8"))
        msg.attach(MIMEText(html, "html", "utf-8"))

        with smtplib.SMTP(settings.SMTP_HOST, int(settings.SMTP_PORT), timeout=10) as server:
            server.ehlo()
            if settings.SMTP_USE_TLS:
                server.starttls()
                server.ehlo()
            if settings.SMTP_USER and settings.SMTP_PASSWORD:
                server.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
            server.sendmail(sender, [to_email], msg.as_string())

        print(f"[email] Sent {purpose} email")
        return True
    except Exception as exc:
        # Log only exception type to avoid leaking SMTP credentials or message bodies
        print(f"[email] Delivery failed for {purpose}: {type(exc).__name__}")
        return False


def send_otp_email(to_email: str, otp: str, name: str = "User") -> bool:
    """
    Send a 6-digit registration OTP verification email.
    Returns True on success, False on failure.

    Dev mode: if APP_ENV is "development", MAIL_TRANSPORT is "auto", and SMTP
    credentials are not set, prints the registration OTP to console so local
    signup demos still work. In staging/production, console OTP fallback is
    disabled and unconfigured delivery returns False.
    """
    transport = (settings.MAIL_TRANSPORT or "auto").strip().lower()
    if settings.is_development and transport == "auto" and not is_mail_delivery_configured():
        print(f"\n{'═'*50}")
        print(f"  [DEV MODE] Registration OTP for {to_email}: {otp}")
        print("  (Set SMTP_USER + SMTP_PASSWORD in .env to send real emails)")
        print(f"{'═'*50}\n")
        return True
    if not is_mail_delivery_configured():
        return False

    safe_name = html_escape(name or "User")
    plain = (
        f"Hi {name},\n\n"
        f"Your Solar Advisor registration verification code is:\n\n"
        f"  {otp}\n\n"
        f"This code expires in 5 minutes.\n\n"
        f"If you didn't create a Solar Advisor account, please ignore this email.\n\n"
        f"— Solar Advisor Team"
    )

    html = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#060d1a;font-family:Inter,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:40px 16px">
      <table width="480" cellpadding="0" cellspacing="0"
             style="background:#0f172a;border-radius:20px;border:1px solid rgba(255,255,255,0.08);overflow:hidden">
        <tr>
          <td style="padding:32px 32px 0;text-align:center">
            <div style="display:inline-block;width:52px;height:52px;border-radius:14px;
                        background:linear-gradient(135deg,#f59e0b,#f97316);
                        line-height:52px;font-size:26px;margin-bottom:12px">☀️</div>
            <h1 style="margin:0 0 4px;font-size:22px;font-weight:700;color:#fff;
                       font-family:'Space Grotesk',Arial,sans-serif">Solar Advisor</h1>
            <p style="margin:0;font-size:13px;color:#6b7280">Email Verification</p>
          </td>
        </tr>
        <tr>
          <td style="padding:28px 32px">
            <p style="margin:0 0 8px;font-size:15px;color:#d1d5db">Hi {safe_name},</p>
            <p style="margin:0 0 24px;font-size:14px;color:#9ca3af;line-height:1.6">
              Enter the 6-digit code below to verify your email address
              and complete your Solar Advisor registration.
            </p>
            <div style="text-align:center;margin:0 0 24px">
              <div style="display:inline-block;
                          background:rgba(245,158,11,0.08);
                          border:1.5px solid rgba(245,158,11,0.30);
                          border-radius:14px;padding:18px 36px">
                <span style="font-family:'Courier New',monospace;
                             font-size:40px;font-weight:700;
                             letter-spacing:14px;color:#f59e0b;
                             line-height:1">{otp}</span>
              </div>
            </div>
            <p style="margin:0 0 4px;font-size:13px;color:#6b7280;text-align:center">
              This code expires in <strong style="color:#d1d5db">5 minutes</strong>.
            </p>
            <p style="margin:0;font-size:12px;color:#4b5563;text-align:center">
              Do not share this code with anyone.
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 32px 28px;border-top:1px solid rgba(255,255,255,0.06);text-align:center">
            <p style="margin:0;font-size:12px;color:#4b5563">
              If you didn't create a Solar Advisor account, you can safely ignore this email.
            </p>
            <p style="margin:8px 0 0;font-size:11px;color:#374151">
              © 2026 Solar Advisor — Final Year Project
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>"""

    return _send_message(
        to_email=to_email,
        subject="Solar Advisor — Your verification code",
        plain=plain,
        html=html,
        purpose="registration_otp",
    )


def send_password_reset_email(
    to_email: str,
    code: str,
    name: str = "User",
    expires_minutes: int = 10,
) -> bool:
    """
    Send a 6-digit password reset verification code via configured transport.
    Isolated from registration OTPs and NEVER prints reset codes to logs/stdout.
    Returns True on delivery success, False when unconfigured or delivery fails.
    """
    if not is_mail_delivery_configured():
        return False

    safe_name = html_escape(name or "User")
    plain = (
        f"Hi {name},\n\n"
        f"We received a request to reset the password for your Solar Advisor account.\n\n"
        f"Your 6-digit password reset code is:\n\n"
        f"  {code}\n\n"
        f"This code expires in {expires_minutes} minutes and can only be used once.\n\n"
        f"If you did not request a password reset, you can safely ignore this email — "
        f"your password will remain unchanged.\n\n"
        f"— Solar Advisor Security"
    )

    html = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#060d1a;font-family:Inter,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:40px 16px">
      <table width="480" cellpadding="0" cellspacing="0"
             style="background:#0f172a;border-radius:20px;border:1px solid rgba(255,255,255,0.08);overflow:hidden">
        <tr>
          <td style="padding:32px 32px 0;text-align:center">
            <div style="display:inline-block;width:52px;height:52px;border-radius:14px;
                        background:linear-gradient(135deg,#f59e0b,#f97316);
                        line-height:52px;font-size:26px;margin-bottom:12px">🔐</div>
            <h1 style="margin:0 0 4px;font-size:22px;font-weight:700;color:#fff;
                       font-family:'Space Grotesk',Arial,sans-serif">Solar Advisor</h1>
            <p style="margin:0;font-size:13px;color:#9ca3af">Password Reset Request</p>
          </td>
        </tr>
        <tr>
          <td style="padding:28px 32px">
            <p style="margin:0 0 8px;font-size:15px;color:#d1d5db">Hi {safe_name},</p>
            <p style="margin:0 0 24px;font-size:14px;color:#9ca3af;line-height:1.6">
              Enter the single-use 6-digit code below on the Solar Advisor password reset page
              to choose a new password.
            </p>
            <div style="text-align:center;margin:0 0 24px">
              <div style="display:inline-block;
                          background:rgba(245,158,11,0.08);
                          border:1.5px solid rgba(245,158,11,0.30);
                          border-radius:14px;padding:18px 36px">
                <span style="font-family:'Courier New',monospace;
                             font-size:40px;font-weight:700;
                             letter-spacing:14px;color:#f59e0b;
                             line-height:1">{code}</span>
              </div>
            </div>
            <p style="margin:0 0 4px;font-size:13px;color:#6b7280;text-align:center">
              This code expires in <strong style="color:#d1d5db">{expires_minutes} minutes</strong>
              and can only be used once.
            </p>
            <p style="margin:0;font-size:12px;color:#4b5563;text-align:center">
              Never share this code. Solar Advisor will never ask for it over chat or phone.
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 32px 28px;border-top:1px solid rgba(255,255,255,0.06);text-align:center">
            <p style="margin:0;font-size:12px;color:#4b5563">
              If you did not request a password reset, you can safely ignore this email.
            </p>
            <p style="margin:8px 0 0;font-size:11px;color:#374151">
              © 2026 Solar Advisor — Final Year Project
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>"""

    return _send_message(
        to_email=to_email,
        subject="Solar Advisor — Password Reset Code",
        plain=plain,
        html=html,
        purpose="password_reset",
    )
