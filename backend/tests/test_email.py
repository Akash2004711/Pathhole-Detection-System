import smtplib
import ssl
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.services import email_service


@pytest.fixture
def gmail(monkeypatch):
    settings = SimpleNamespace(
        email_enabled=True, email_host='smtp.gmail.com', email_port=587,
        email_use_tls=True, email_username='authority@gmail.com',
        email_password='abcd efgh ijkl mnop', email_from='authority@gmail.com',
        app_base_url='http://localhost:8000', authority_alert_email='authority@gmail.com')
    monkeypatch.setattr(email_service, 'get_settings', lambda: settings)
    return settings


def test_smtp_uses_authenticated_sender_and_reply_to(monkeypatch, gmail):
    sent = []
    class SMTP:
        esmtp_features = {"auth": "PLAIN LOGIN"}
        def __init__(self, host, port, timeout):
            assert (host, port) == ('smtp.gmail.com', 587)
        def quit(self): raise smtplib.SMTPServerDisconnected("Already closed")
        def close(self): pass
        def starttls(self, context):
            assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname
        def ehlo_or_helo_if_needed(self): pass
        auth_plain = smtplib.SMTP.auth_plain
        def auth(self, method, callback):
            assert method == "PLAIN"
            assert callback() == "\0authority@gmail.com\0abcdefghijklmnop"
        def send_message(self, message): sent.append(message)
    monkeypatch.setattr(email_service.smtplib, 'SMTP', SMTP)
    result = email_service._send_sync('authority@gmail.com', 'Report', 'Details', 'user@gmail.com')
    assert result == 'smtp_accepted'
    assert sent[0]['From'] == 'authority@gmail.com'
    assert sent[0]['Reply-To'] == 'user@gmail.com'


def test_gmail_setup_and_login_errors(monkeypatch, gmail):
    smtp = MagicMock()
    monkeypatch.setattr(email_service.smtplib, 'SMTP', smtp)
    gmail.email_password = 'incomplete'
    assert not email_service.email_configured(gmail)
    assert email_service._send_sync('user@example.com', 'Test', 'Body') == 'gmail_app_password_required'
    smtp.assert_not_called()
    gmail.email_password = 'abcdefghijklmnop'
    smtp.return_value.login.side_effect = smtplib.SMTPAuthenticationError(535, b'credentials rejected')
    assert email_service._send_sync('user@example.com', 'Test', 'Body') == 'authentication_failed'
    smtp.return_value.send_message.assert_not_called()


def test_gmail_rejection_is_not_hidden_by_a_disconnect(monkeypatch, gmail):
    server = smtplib.SMTP()
    server.starttls = MagicMock()
    server.ehlo_resp = b"OK"
    server.does_esmtp = True
    server.esmtp_features = {"auth": "PLAIN LOGIN"}
    server.docmd = MagicMock(side_effect=[
        (535, b"5.7.8 BadCredentials"), smtplib.SMTPServerDisconnected()
    ])
    server.send_message = MagicMock()
    monkeypatch.setattr(email_service.smtplib, 'SMTP', lambda *args, **kwargs: server)
    assert email_service._send_sync('user@example.com', 'Test', 'Body') == 'authentication_failed'
    assert [call.args[0] for call in server.docmd.call_args_list] == ['AUTH', 'quit']
    server.send_message.assert_not_called()


def test_next_submission_records_both_accepted_alerts(client, fake_db, monkeypatch, gmail):
    monkeypatch.setattr(email_service._mailer, 'submit', lambda work: work())
    smtp = MagicMock()
    smtp.return_value.esmtp_features = {"auth": "PLAIN LOGIN"}
    smtp.return_value.send_message.return_value = {}
    monkeypatch.setattr(email_service.smtplib, 'SMTP', smtp)
    response = client.post('/api/reports', json={'location': {'latitude': 1, 'longitude': 2}})
    assert response.is_success
    logs = [doc.to_dict() for doc in fake_db.collection('notificationLogs').stream()]
    assert [(row['audience'], row['status'], row['delivered']) for row in logs] == [
        ('authority', 'smtp_accepted', True), ('reporter', 'smtp_accepted', True)
    ]


def test_notification_logs_separate_recipients_and_events(client, fake_db, monkeypatch, gmail):
    monkeypatch.setattr(email_service._mailer, 'submit', lambda work: work())
    smtp = MagicMock()
    monkeypatch.setattr(email_service.smtplib, 'SMTP', smtp)
    smtp.return_value.send_message.side_effect = [
        smtplib.SMTPRecipientsRefused({gmail.authority_alert_email: (550, b'refused')}), {}, {}
    ]
    report = client.post('/api/reports', json={'location': {'latitude': 1, 'longitude': 2}}).json()
    result = client.post(f"/api/authority/reports/{report['id']}/verify", json={'decision': 'verified'})
    assert result.status_code == 200
    logs = [doc.to_dict() for doc in fake_db.collection('notificationLogs').stream()]
    assert [(x['event'], x['audience'], x['status'], x['delivered']) for x in logs] == [
        ('submitted', 'authority', 'recipient_refused', False),
        ('submitted', 'reporter', 'smtp_accepted', True),
        ('verified', 'reporter', 'smtp_accepted', True),
    ]
    assert 'authority.html' in smtp.return_value.send_message.call_args_list[0].args[0].get_content()


def test_submission_and_authority_updates_send_notifications(client, monkeypatch):
    messages = []
    monkeypatch.setattr(email_service, 'get_settings', lambda: SimpleNamespace(
        app_base_url='http://localhost:8000', authority_alert_email='authority@gmail.com'))
    monkeypatch.setattr(email_service, 'send_email_async',
                        lambda to, subject, body, **kw: messages.append((to, subject, body, kw)))
    payload = {'location': {'latitude': 12.9, 'longitude': 77.6},
               'pothole_count': 2, 'description': 'Near bus stop'}
    report_id = client.post('/api/reports', json=payload).json()['id']
    alert = next(m for m in messages if m[0] == 'authority@gmail.com')
    assert 'Near bus stop' in alert[2] and '12.9, 77.6' in alert[2]
    assert alert[3]['reply_to'] == 'test@example.com'
    assert client.post(f'/api/authority/reports/{report_id}/verify', json={'decision': 'verified'}).status_code == 200
    team = client.post('/api/authority/maintenance-teams', json={'name': 'Crew'}).json()['id']
    client.post(f'/api/authority/reports/{report_id}/assign', json={'team_id': team})
    client.patch(f'/api/authority/reports/{report_id}/status', json={'status': 'in_progress'})
    assert client.patch(f'/api/authority/reports/{report_id}/status', json={'status': 'resolved', 'evidence_object': 'photo.jpg'}).status_code == 200
    assert any(m[0] == 'test@example.com' and 'verified' in m[1] for m in messages)
    assert any(m[0] == 'test@example.com' and 'resolved' in m[1] for m in messages)
