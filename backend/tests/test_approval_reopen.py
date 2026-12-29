"""«طلب إعادة فتح» (user decision 2026-12-29): after a rejection the requester
asks the executive — with the reason, within 30 days, once per rejection. The
executive reopens it (the requester resubmits: a new round from step 1, the
earlier round kept) or refuses (final). And the executive deciding before
their turn may now return a request too: the resubmission comes straight back
to them."""
from datetime import timedelta

import pytest
from django.utils import timezone

from apps.approvals.models import ApprovalRequest
from apps.audit.models import AuditLog
from apps.notifications.models import Notification

from .correspondence_utils import _blob_root  # noqa: F401  (fixture)
from .test_signed_requests import _file, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db
API = "/api/v1/approvals/"


def _decide(api_client, headers, rid, decision, **body):
    return api_client.post(f"{API}{rid}/decide/", {"decision": decision, **body}, format="json", **headers)


def _manager_only(api_client, org):
    """A type decided by the branch manager alone: the executive is not on it."""
    wf = api_client.post(f"{API}workflows/", {
        "name": "طلب أدوات", "signable": True,
        "steps": [{"type": "any", "approver_selectors": [{"role": "branch_manager", "scope": "sender_branch"}]}],
    }, format="json", **org["h"]["sr_admin"])
    assert wf.status_code == 201, wf.content
    return {**org, "wf": wf.json()}


def test_executive_returns_directly_and_the_resubmission_comes_back_to_them(api_client, org):
    h = org["h"]
    rid = _file(api_client, org).json()["id"]
    r = _decide(api_client, h["sr_exec"], rid, "returned", note="أرفق عرض السعر")
    assert r.status_code == 201, r.content
    assert r.json()["status"] == "returned" and [s["status"] for s in r.json()["steps"]] == ["skipped", "returned"]
    assert Notification.objects.filter(user=org["emp"], kind="approval_returned").count() == 1
    assert Notification.objects.filter(user=org["bm"], kind="approval_overridden").count() == 1

    back = api_client.post(f"{API}{rid}/resubmit/", {"note": "تم"}, format="json", **h["sr_emp"])
    assert back.status_code == 200, back.content
    body = back.json()
    assert body["status"] == "pending" and body["current_step_order"] == 2 and body["round"] == 1
    assert [s["status"] for s in body["steps"]] == ["skipped", "active"]
    assert api_client.get(f"{API}{rid}/", **h["sr_exec"]).json()["my_slot"]
    assert api_client.get(f"{API}{rid}/", **h["sr_bm"]).json()["my_slot"] is None


def test_reopen_asked_by_the_requester_and_decided_by_the_executive(api_client, org):
    h = org["h"]
    org1 = _manager_only(api_client, org)
    rid = _file(api_client, org1).json()["id"]
    assert _decide(api_client, h["sr_bm"], rid, "rejected", note="ناقص").status_code == 201
    # the executive is not on this request: no access yet
    assert api_client.get(f"{API}{rid}/", **h["sr_exec"]).status_code == 403

    mine = api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()
    assert mine["status"] == "rejected" and mine["can_request_reopen"] and mine["reopen_deadline"]
    assert api_client.get(f"{API}{rid}/", **h["sr_bm"]).json()["can_request_reopen"] is False
    url = f"{API}{rid}/reopen/"
    assert api_client.post(url, {"reason": "أرفقت الناقص"}, format="json", **h["sr_bm"]).status_code == 403
    assert api_client.post(url, {"reason": " "}, format="json", **h["sr_emp"]).status_code == 400
    asked = api_client.post(url, {"reason": "أرفقت الناقص"}, format="json", **h["sr_emp"])
    assert asked.status_code == 200, asked.content
    assert asked.json()["reopen_state"] == "pending" and asked.json()["status"] == "rejected"
    assert api_client.post(url, {"reason": "تاني"}, format="json", **h["sr_emp"]).status_code == 409
    assert Notification.objects.filter(user=org["ex"], kind="approval_reopen_requested").count() == 1
    entry = AuditLog.objects.get(action="approval_reopen_requested")
    assert "الناقص" not in str(entry.metadata)

    # now the executive reads it (CC) and finds it in «بانتظار قراري»
    pending = api_client.get(f"{API}?box=pending_mine", **h["sr_exec"]).json()
    assert [r["id"] for r in pending] == [rid] and pending[0]["can_decide_reopen"]
    decide = f"{API}{rid}/reopen/decide/"
    assert api_client.post(decide, {"approve": True}, format="json", **h["sr_bm"]).status_code == 403
    assert api_client.post(decide, {"approve": "yes"}, format="json", **h["sr_exec"]).status_code == 400
    ok = api_client.post(decide, {"approve": True, "note": "يُراجع"}, format="json", **h["sr_exec"])
    assert ok.status_code == 200, ok.content
    assert ok.json()["status"] == "returned" and ok.json()["reopen_state"] == "approved"
    assert Notification.objects.filter(user=org["emp"], kind="approval_reopened").count() == 1
    assert Notification.objects.filter(user=org["bm"], kind="approval_reopened").count() == 1
    assert api_client.get(f"{API}?box=pending_mine", **h["sr_exec"]).json() == []

    # the requester resubmits: a new round from step 1, the old one kept
    mine = api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()
    assert mine["can_resubmit"]
    back = api_client.post(f"{API}{rid}/resubmit/", {"note": "بعد التعديل"}, format="json", **h["sr_emp"])
    assert back.status_code == 200, back.content
    body = back.json()
    assert body["status"] == "pending" and body["round"] == 2 and body["current_step_order"] == 1
    assert body["reopen_state"] == "" and body["steps"][0]["approvers"][0]["decision"] is None
    kinds = [e["kind"] for e in body["events"]]
    assert kinds == ["rejected", "reopen_requested", "reopen_approved", "resubmitted"]
    assert Notification.objects.filter(user=org["bm"], kind="approval_requested").count() == 2

    # rejected again: may ask again (a new rejection); the executive refuses — final
    assert _decide(api_client, h["sr_bm"], rid, "rejected").status_code == 201
    assert api_client.post(url, {"reason": "مرة أخيرة"}, format="json", **h["sr_emp"]).status_code == 200
    no = api_client.post(decide, {"approve": False, "note": "قدّم طلبًا جديدًا"}, format="json", **h["sr_exec"])
    assert no.status_code == 200 and no.json()["reopen_state"] == "refused" and no.json()["status"] == "rejected"
    assert Notification.objects.filter(user=org["emp"], kind="approval_reopen_refused").count() == 1
    mine = api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()
    assert mine["can_request_reopen"] is False
    assert api_client.post(url, {"reason": "رجاء"}, format="json", **h["sr_emp"]).status_code == 409
    assert api_client.post(decide, {"approve": True}, format="json", **h["sr_exec"]).status_code == 409


def test_reopen_only_within_30_days(api_client, org):
    h = org["h"]
    rid = _file(api_client, org).json()["id"]
    assert _decide(api_client, h["sr_bm"], rid, "rejected").status_code == 201
    ApprovalRequest.objects.filter(id=rid).update(decided_at=timezone.now() - timedelta(days=31))
    assert api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()["can_request_reopen"] is False
    r = api_client.post(f"{API}{rid}/reopen/", {"reason": "متأخر"}, format="json", **h["sr_emp"])
    assert r.status_code == 409 and "30" in r.content.decode()
