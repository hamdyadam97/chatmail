"""The store-review sandbox (2026-12-30): a demo account for app-store
reviewers that never sees or reaches the real staff (apps/org/sandbox.py)."""
import pytest
from django.core.management import call_command

from apps.accounts.models import User
from apps.correspondence.models import Correspondence
from apps.org.models import Institute

from .conftest import auth_headers, login

pytestmark = pytest.mark.django_db

PASSWORD = "Review@2026-Store"


@pytest.fixture
def sandbox(monkeypatch, institute_a, user_factory, role_factory):
    admin = user_factory("sysadmin_sb")
    role_factory(admin, "sys_admin")
    monkeypatch.setattr("apps.accounts.management.commands.setup_store_review.getpass", lambda prompt="": PASSWORD)
    call_command("setup_store_review")
    return {u.username: u for u in User.objects.filter(username__in=["store.review", "demo.manager", "demo.colleague"])}


def _access(client, username, password):
    r = login(client, username, password)
    assert r.status_code == 200, r.content
    return r.json()["access"]


def test_command_is_idempotent_and_leaves_sample_items(sandbox, monkeypatch):
    assert len(sandbox) == 3
    assert Institute.objects.get(code="REVIEW").is_sandbox
    assert Correspondence.objects.filter(sender=sandbox["demo.manager"], sent_at__isnull=False).count() == 1
    call_command("setup_store_review")  # again: nothing new
    assert User.objects.filter(username__startswith="demo.").count() == 2
    assert Correspondence.objects.filter(sender=sandbox["demo.manager"]).count() == 1
    assert not sandbox["demo.manager"].has_usable_password()


def test_reviewer_signs_in_from_a_new_phone_without_the_device_code(sandbox, settings, api_client, user_factory, branch_a):
    settings.LOGIN_NEW_DEVICE_APPROVAL = True
    r = login(api_client, "store.review", PASSWORD)
    assert r.status_code == 200 and "access" in r.json() and not r.json().get("approval_required")
    user_factory("real_staff", membership_unit=branch_a)
    assert login(api_client, "real_staff").json().get("approval_required") is True


def test_each_side_sees_only_its_own_people(sandbox, api_client, user_factory, branch_a):
    user_factory("real_staff", membership_unit=branch_a)
    names = {e["username"] for e in api_client.get(
        "/api/v1/users/", **auth_headers(_access(api_client, "store.review", PASSWORD))).json()}
    assert names == {"store.review", "demo.manager", "demo.colleague"}
    staff = login(api_client, "real_staff").json()["access"]
    names = {e["username"] for e in api_client.get("/api/v1/users/", **auth_headers(staff)).json()}
    assert not names & {"store.review", "demo.manager", "demo.colleague"}


def _send(client, access, to_id, ref):
    return client.post("/api/v1/correspondences/", {
        "to_user_ids": [str(to_id)], "cc_user_ids": [], "subject": "تجربة", "body": "نص",
        "attachment_ids": [], "client_ref": ref, "send": True,
    }, format="json", **auth_headers(access))


def test_mail_flows_inside_the_sandbox_but_never_across(sandbox, api_client, user_factory, role_factory, branch_a):
    real = user_factory("real_staff", membership_unit=branch_a)
    role_factory(real, "employee", institute=branch_a.institute)  # may send — the sandbox is what stops it
    reviewer = _access(api_client, "store.review", PASSWORD)
    ok = _send(api_client, reviewer, sandbox["demo.colleague"].id, "00000000-0000-4000-8000-0000000000a1")
    assert ok.status_code in (200, 201), ok.content
    assert _send(api_client, reviewer, real.id, "00000000-0000-4000-8000-0000000000a2").status_code == 400
    staff = login(api_client, "real_staff").json()["access"]
    assert _send(api_client, staff, sandbox["store.review"].id, "00000000-0000-4000-8000-0000000000a3").status_code == 400


def test_the_row_guard_stops_any_feature_adding_across(sandbox, user_factory, branch_a):
    from rest_framework.exceptions import ValidationError

    from apps.messaging.models import Conversation, ConversationMember

    real = user_factory("real_staff", membership_unit=branch_a)
    conv = Conversation.objects.create(type="group", created_by=real)
    ConversationMember.objects.create(conversation=conv, user=real, member_role="admin", added_by=real)
    with pytest.raises(ValidationError):
        ConversationMember.objects.create(conversation=conv, user=sandbox["store.review"], added_by=real)


def test_chat_with_staff_is_refused(sandbox, api_client, user_factory, branch_a):
    real = user_factory("real_staff", membership_unit=branch_a)
    reviewer = _access(api_client, "store.review", PASSWORD)
    r = api_client.post("/api/v1/conversations/", {"type": "dm", "member_user_ids": [str(real.id)]},
                        format="json", **auth_headers(reviewer))
    assert r.status_code == 400


def test_announcements_to_everyone_leave_the_sandbox_out(sandbox, user_factory, branch_a):
    from apps.announcements.services import resolve_audience

    publisher = user_factory("publisher", membership_unit=branch_a)
    user_factory("real_staff", membership_unit=branch_a)
    audience = set(resolve_audience(publisher=publisher, target_type="all", unit=None, user_ids=None))
    assert not audience & {str(u.id) for u in sandbox.values()}


def test_request_types_and_external_mail_are_not_offered(sandbox, api_client):
    from apps.approvals.models import ApprovalWorkflow

    ApprovalWorkflow.objects.create(name="نوع حقيقي", created_by=User.objects.get(username="sysadmin_sb"))
    reviewer = _access(api_client, "store.review", PASSWORD)
    r = api_client.get("/api/v1/approvals/workflows/", **auth_headers(reviewer))
    assert r.status_code == 200 and r.json() == []
    from apps.external_mail.services import recipients_map_lines

    assert not any("store.review" in line for line in recipients_map_lines())


def test_new_request_offers_the_reviewer_no_real_type(sandbox, api_client):
    """2026-12-31 screenshot: «طلب جديد» listed the real (global) types — and each
    one's «مسار الاعتماد» names real approvers."""
    from apps.approvals.models import ApprovalWorkflow

    ApprovalWorkflow.objects.create(name="طلب إجازة", signable=True,
                                    created_by=User.objects.get(username="sysadmin_sb"))
    reviewer = _access(api_client, "store.review", PASSWORD)
    r = api_client.get("/api/v1/approvals/request-types/", **auth_headers(reviewer))
    assert r.status_code == 200 and r.json() == []
