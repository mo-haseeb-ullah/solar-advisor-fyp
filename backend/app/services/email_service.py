# ═══════════════════════════════════════════════════════════
# SOLAR ADVISOR — EMAIL SERVICE
# Sends OTP verification emails via SMTP (Gmail recommended).
# Falls back to console-print when SMTP credentials are empty
# so the app works in dev/demo mode without email setup.
# ═══════════════════════════════════════════════════════════
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

from app.config import settings


def send_otp_email(to_email: str, otp: str, name: str = "User") -> bool:
    """
    Send a 6-digit OTP verification email.
    Returns True on success, False on failure.

    Dev mode: if SMTP_USER / SMTP_PASSWORD are not set in .env,
    the OTP is printed to the console instead of being emailed.
    """
    if not settings.SMTP_USER or not settings.SMTP_PASSWORD:
        # ── Dev / demo mode — no email configured ──
        print(f"\n{'═'*50}")
        print(f"  [DEV MODE] OTP for {to_email}: {otp}")
        print(f"  (Set SMTP_USER + SMTP_PASSWORD in .env to send real emails)")
        print(f"{'═'*50}\n")
        return True

    try:
        msg            = MIMEMultipart("alternative")
        msg["Subject"] = f"Solar Advisor — Your verification code: {otp}"
        msg["From"]    = f"Solar Advisor <{settings.SMTP_USER}>"
        msg["To"]      = to_email

        # ── Plain-text fallback ──
        plain = (
            f"Hi {name},\n\n"
            f"Your Solar Advisor verification code is:\n\n"
            f"  {otp}\n\n"
            f"This code expires in 5 minutes.\n\n"
            f"If you didn't request this, please ignore this email.\n\n"
            f"— Solar Advisor Team"
        )

        # ── Styled HTML body ──
        html = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#060d1a;font-family:Inter,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:40px 16px">
      <table width="480" cellpadding="0" cellspacing="0"
             style="background:#0f172a;border-radius:20px;border:1px solid rgba(255,255,255,0.08);overflow:hidden">

        <!-- Header -->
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

        <!-- Body -->
        <tr>
          <td style="padding:28px 32px">
            <p style="margin:0 0 8px;font-size:15px;color:#d1d5db">Hi {name},</p>
            <p style="margin:0 0 24px;font-size:14px;color:#9ca3af;line-height:1.6">
              Enter the 6-digit code below to verify your email address
              and complete your Solar Advisor registration.
            </p>

            <!-- OTP box -->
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

        <!-- Footer -->
        <tr>
          <td style="padding:20px 32px 28px;border-top:1px solid rgba(255,255,255,0.06);text-align:center">
            <p style="margin:0;font-size:12px;color:#4b5563">
              If you didn't create a Solar Advisor account, you can safely ignore this email.
            </p>
            <p style="margin:8px 0 0;font-size:11px;color:#374151">
              © 2025 Solar Advisor — Final Year Project
            </p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>"""

        msg.attach(MIMEText(plain, "plain"))
        msg.attach(MIMEText(html,  "html"))

        with smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT, timeout=10) as server:
            server.ehlo()
            server.starttls()
            server.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
            server.sendmail(settings.SMTP_USER, to_email, msg.as_string())

        print(f"[email] OTP sent to {to_email}")
        return True

    except Exception as exc:
        print(f"[email] Failed to send OTP to {to_email}: {exc}")
        return False
