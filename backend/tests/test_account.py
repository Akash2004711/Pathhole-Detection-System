"""Exercise the real role resolver with simulated Firebase tokens and storage."""
from unittest.mock import Mock, call

import pytest
from fastapi.testclient import TestClient
from firebase_admin import auth as firebase_auth

from app import firebase_client
from app.main import app
from app.routers import registration


@pytest.mark.parametrize("outcomes, status", [
    ([firebase_auth.CertificateFetchError("offline", None), {"uid": "account"}], 200),
    ([firebase_auth.CertificateFetchError("offline", None)] * 2, 503),
    ([firebase_auth.RevokedIdTokenError("revoked")], 401),
    ([firebase_auth.InvalidIdTokenError("invalid")], 401),
])
def test_login_retries_only_certificate_failures(fake_db, monkeypatch, outcomes, status):
    verify = Mock(side_effect=outcomes)
    monkeypatch.setattr(firebase_client, "get_app", lambda: None)
    monkeypatch.setattr(firebase_client, "sleep", Mock())
    monkeypatch.setattr(firebase_auth, "verify_id_token", verify)
    with TestClient(app) as client:
        response = client.get("/api/auth/me", headers={"Authorization": "Bearer example"})
    assert response.status_code == status
    assert verify.call_args_list == [
        call("example", check_revoked=True, clock_skew_seconds=5)
    ] * len(outcomes)
    if status == 200:
        assert response.json()["uid"] == "account"
    else:
        assert "uid" not in response.json()


@pytest.fixture
def account(fake_db, monkeypatch):
    identity = {"uid": "account", "email": "account@example.com", "name": "Account"}
    monkeypatch.setattr(firebase_client, "auth_verify_id_token", lambda token: identity)
    monkeypatch.setattr(registration.get_settings(), "authority_signup_code", "valid-code")
    monkeypatch.setattr(registration.fauth, "set_custom_user_claims", lambda uid, claims: None)
    with TestClient(app, headers={"Authorization": "Bearer example"}) as client:
        yield client, identity


@pytest.mark.parametrize("role", ["user", "government_authority"])
def test_registration_and_subsequent_profile_agree(account, role):
    client, _ = account
    assert client.get("/api/auth/me").json()["role"] is None
    payload = {"role": role, "display_name": "New Name"}
    if role == "government_authority":
        assert client.post("/api/auth/register-profile", json=payload).status_code == 403
        assert client.get("/api/auth/me").json()["role"] is None
        payload["code"] = "valid-code"
    assert client.post("/api/auth/register-profile", json=payload).json()["role"] == role
    assert client.get("/api/auth/me").json() == {
        "uid": "account", "email": "account@example.com", "display_name": "New Name", "role": role,
    }
    assert client.get("/api/authority/analytics").status_code == (200 if role == "government_authority" else 403)


def test_claim_only_authority_and_firestore_role_change(account, fake_db):
    client, identity = account
    identity["role"] = "government_authority"
    assert client.get("/api/auth/me").json()["role"] == "government_authority"
    assert client.get("/api/authority/analytics").status_code == 200
    assert client.post("/api/auth/register-profile", json={"role": "user"}).status_code == 409
    fake_db.collection("users").document("account").set({"role": "user"})
    client.patch("/api/auth/me", json={"display_name": "Updated", "role": "government_authority"})
    profile = client.get("/api/auth/me").json()
    assert profile["display_name"] == "Updated"
    assert profile["role"] == "user"
    assert client.get("/api/authority/analytics").status_code == 403
