"""Check the configured SMTP connection without sending mail."""
from app.config import get_settings
from app.services import email_service


def main() -> int:
    settings = get_settings()
    error = email_service.configuration_error(settings)
    if not error and not email_service.email_configured(settings):
        error = "invalid_authority_alert_email"
    if not error:
        try:
            with email_service.smtp_session(settings) as server:
                code, _ = server.noop()
                if code != 250:
                    error = f"smtp_{code}"
        except Exception as exc:
            error = email_service.smtp_failure(exc)

    if error:
        print(f"Email check failed ({error}).")
        if settings.email_host.lower() == "smtp.gmail.com" and error in (
            "authentication_failed", "gmail_app_password_required"
        ):
            print("Check EMAIL_USERNAME in backend/.env and use a Google app password "
                  "created by that account for EMAIL_PASSWORD. Restart the backend after saving.")
        return 1
    print("SMTP connection and configured authentication succeeded. No email sent.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
