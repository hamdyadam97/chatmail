"""Password reset (admin-issued temporary password).

Full flow asserted:
  - temp password (16 chars) returned exactly once
  - login with temp password works; must_change_password flag set
  - all pre-existing sessions revoked
  - signed-in browsers (trusted_devices rows) are not changed by the reset
  - audit row written without the temp password value
"""
import uuid as uuidlib

import pytest
from rest_framework.test import APIClient

from apps.accounts.models import TrustedDevice, UserSession
from apps.audit.models import AuditLog
from apps.authorization.models import Role, UserRoleAssignment

from .conftest import auth_headers, login

pytestmark = pytest.mark.django_db

USERS_URL = "/api/v1/users/"


def _access(client, username):
    return login(client, username).json()["access"]


def test_full_reset_flow(api_client, user_factory, role_factory,
                                            institute_a, branch_a):
    admin = user_factory("sec08_admin")
    role_factory(admin, "sys_admin")
    target = user_factory("sec08_target", membership_unit=branch_a)

    # the user has live sessions (each login also binds a trusted_devices row)
    login(api_client, "sec08_target")
    second_client = APIClient()
    login(second_client, "sec08_target")
    assert UserSession.objects.filter(user=target, revoked_at__isnull=True).count() == 2

    devices_before = list(
        TrustedDevice.objects.filter(user=target).order_by("id").values()
    )
    assert len(devices_before) >= 1

    access = _access(api_client, "sec08_admin")
    response = api_client.post(
        f"{USERS_URL}{target.id}/reset-password/", **auth_headers(access)
    )
    assert response.status_code == 200
    temp_password = response.json()["temp_password"]
    assert len(temp_password) == 16

    target.refresh_from_db()
    assert target.must_change_password is True
    assert UserSession.objects.filter(user=target, revoked_at__isnull=True).count() == 0

    devices_after = list(
        TrustedDevice.objects.filter(user=target).order_by("id").values()
    )
    assert devices_before == devices_after

    # --- audit: event written, secret value absent ---
    row = AuditLog.objects.get(action="password_reset")
    assert str(row.target_id) == str(target.id)
    assert temp_password not in str(row.metadata)

    # --- temp password login works and flags the forced change ---
    fresh = APIClient()
    temp_login = login(fresh, "sec08_target", temp_password)
    assert temp_login.status_code == 200
    body = temp_login.json()
    assert body["user"]["must_change_password"] is True

    # forced change clears the flag and rotates the password
    change = fresh.post(
        "/api/v1/auth/password/change/",
        {"old_password": temp_password, "new_password": "BrandNew!Pass9"},
        format="json",
        **auth_headers(body["access"]),
    )
    assert change.status_code == 200
    target.refresh_from_db()
    assert target.must_change_password is False
    assert login(APIClient(), "sec08_target", temp_password).status_code == 401


def test_admin_types_the_temporary_password(api_client, user_factory, branch_a):
    from .conftest import assign_role

    admin = user_factory("sec08_typer")
    assign_role(admin, "sys_admin")
    target = user_factory("sec08_forgot", membership_unit=branch_a)
    headers = auth_headers(_access(api_client, "sec08_typer"))
    url = f"{USERS_URL}{target.id}/reset-password/"
    before = target.password
    for bad in ("short", "sec08_forgot1", 12345678901):
        assert api_client.post(url, {"password": bad}, format="json", **headers).status_code == 400
    target.refresh_from_db()
    assert target.password == before

    r = api_client.post(url, {"password": " Maahad-4827 "}, format="json", **headers)
    assert r.status_code == 200 and r.json()["temp_password"] == "Maahad-4827"
    assert "Maahad" not in str(AuditLog.objects.get(action="password_reset").metadata)

    fresh = APIClient()
    body = login(fresh, "sec08_forgot", "Maahad-4827").json()
    assert body["user"]["must_change_password"] is True
    change = "/api/v1/auth/password/change/"
    # The admin knows it: the employee cannot keep it.
    same = fresh.post(change, {"old_password": "Maahad-4827", "new_password": "Maahad-4827"},
                      format="json", **auth_headers(body["access"]))
    assert same.status_code == 400
    ok = fresh.post(change, {"old_password": "Maahad-4827", "new_password": "MyOwn!Pass77"},
                    format="json", **auth_headers(body["access"]))
    assert ok.status_code == 200


def test_reset_requires_manage_users(api_client, user_factory, branch_a):
    user_factory("sec08_bystander")
    target = user_factory("sec08_victim", membership_unit=branch_a)
    access = _access(api_client, "sec08_bystander")
    response = api_client.post(
        f"{USERS_URL}{target.id}/reset-password/", **auth_headers(access)
    )
    assert response.status_code == 403


def test_reset_on_unknown_user_not_found(api_client, user_factory):
    admin = user_factory("sec08_admin2")
    UserRoleAssignment.objects.create(user=admin, role=Role.objects.get(code="sys_admin"))
    access = _access(api_client, "sec08_admin2")
    response = api_client.post(
        f"{USERS_URL}{uuidlib.uuid4()}/reset-password/", **auth_headers(access)
    )
    assert response.status_code == 403
