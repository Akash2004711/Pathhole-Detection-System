"""Server-side SMTP notifications. Record provider acceptance separately per recipient."""
from __future__ import annotations

import logging
import smtplib
import ssl
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from email.message import EmailMessage

from email_validator import EmailNotValidError, validate_email

from ..config import get_settings

logger = logging.getLogger(__name__)
_mailer = ThreadPoolExecutor(max_workers=2, thread_name_prefix="notifications")


def _recipient_valid(addr: str | None) -> bool:
    if not addr:
        return False
    try:
        validate_email(addr, check_deliverability=False)
        return True
    except EmailNotValidError:
        return False


def _gmail(settings) -> bool:
    return settings.email_host.lower() == "smtp.gmail.com"


def _password(settings) -> str:
    # Google displays the 16-character app password in groups of four.
    if _gmail(settings):
        return "".join(settings.email_password.split())
    return settings.email_password


def configuration_error(settings) -> str | None:
    if not settings.email_enabled:
        return "email_disabled"
    if not settings.email_host or not _recipient_valid(settings.email_from):
        return "invalid_smtp_configuration"
    if _gmail(settings):
        if not _recipient_valid(settings.email_username):
            return "invalid_gmail_username"
        if len(_password(settings)) != 16:
            return "gmail_app_password_required"
    if settings.email_username and not _password(settings):
        return "missing_smtp_password"
    if settings.email_username and settings.email_port != 465 and not settings.email_use_tls:
        return "smtp_tls_required"
    return None


def email_configured(settings) -> bool:
    return configuration_error(settings) is None and _recipient_valid(settings.authority_alert_email)


def _login(server: smtplib.SMTP, settings) -> None:
    password = _password(settings)
    if _gmail(settings):
        # After STARTTLS, ask again which authentication methods are available.
        # Gmail can close the session after a 535. Retrying with LOGIN in
        # smtplib.login() would then hide the original credential rejection.
        server.ehlo_or_helo_if_needed()
        if "PLAIN" in server.esmtp_features.get("auth", "").upper().split():
            server.user, server.password = settings.email_username, password
            server.auth("PLAIN", server.auth_plain)
            return
    server.login(settings.email_username, password)


@contextmanager
def smtp_session(settings):
    context = ssl.create_default_context()
    if settings.email_port == 465:
        server = smtplib.SMTP_SSL(settings.email_host, 465, timeout=20, context=context)
    else:
        server = smtplib.SMTP(settings.email_host, settings.email_port, timeout=20)
    try:
        if settings.email_port != 465 and settings.email_use_tls:
            server.starttls(context=context)
        if settings.email_username:
            _login(server, settings)
        yield server
    finally:
        # A disconnect during QUIT cannot undo a message already accepted.
        with suppress(OSError):
            server.quit()
        server.close()


def smtp_failure(exc: Exception) -> str:
    # Never persist raw SMTP replies, credentials, or message content.
    if isinstance(exc, smtplib.SMTPAuthenticationError):
        return "authentication_failed"
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        return "recipient_refused"
    if isinstance(exc, smtplib.SMTPSenderRefused):
        return "sender_refused"
    if isinstance(exc, smtplib.SMTPServerDisconnected):
        return "smtp_disconnected"
    if isinstance(exc, smtplib.SMTPResponseException):
        return f"smtp_{exc.smtp_code}"
    if isinstance(exc, ssl.SSLError):
        return "tls_failed"
    if isinstance(exc, OSError):
        return "smtp_connection_failed"
    return "email_error"


def _send_sync(to: str | None, subject: str, body: str, reply_to: str | None = None) -> str:
    settings = get_settings()
    error = configuration_error(settings)
    if error:
        return error
    if not _recipient_valid(to):
        return "invalid_recipient"
    try:
        msg = EmailMessage()
        msg["From"] = settings.email_from
        msg["To"] = to
        msg["Subject"] = subject
        if _recipient_valid(reply_to):
            msg["Reply-To"] = reply_to
        msg.set_content(body)
        with smtp_session(settings) as server:
            refused = server.send_message(msg)
        return "recipient_refused" if refused else "smtp_accepted"
    except Exception as exc:
        return smtp_failure(exc)


def send_email_async(to, subject, body, *, audience, on_result=None, reply_to=None):
    def _worker():
        result = _send_sync(to, subject, body, reply_to)
        if result not in ("smtp_accepted", "email_disabled"):
            logger.warning("Email to %s failed (%s)", audience, result)
        if on_result:
            on_result(to, audience, result)

    _mailer.submit(_worker)


# ---- Templated notifications for the report workflow ----

_TEMPLATES = {
    "submitted": "Your report {report_id} was submitted",
    "verified": "Report {report_id} has been verified",
    "rejected": "Report {report_id} was rejected",
    "assigned": "Repair team assigned to report {report_id}",
    "in_progress": "Repair started for report {report_id}",
    "resolved": "Report {report_id} has been resolved",
    "reopened": "Report {report_id} was reopened",
    "duplicate": "Report {report_id} was marked as duplicate",
}


def notify_status_change(status: str, report_id: str, to_email: str | None,
                         location: str | None, on_result=None,
                         report_details: str | None = None) -> None:
    settings = get_settings()
    subject = _TEMPLATES.get(status, "Report {report_id} updated").format(report_id=report_id)
    lines = [f"Report ID: {report_id}", f"Status: {status}"]
    if location:
        lines.append(f"Location: {location}")
    if report_details:
        lines.append(report_details)

    def body(page):
        text = list(lines)
        if settings.app_base_url:
            text.append(f"Dashboard: {settings.app_base_url.rstrip('/')}/{page}")
        text.append("\nThis is an automated message from the Pothole Detection System.")
        return "\n".join(text)

    if status == "submitted":
        send_email_async(settings.authority_alert_email, f"New pothole report {report_id}",
                         body("authority.html"), audience="authority",
                         reply_to=to_email, on_result=on_result)
    send_email_async(to_email, subject, body("user.html"), audience="reporter",
                     on_result=on_result)
