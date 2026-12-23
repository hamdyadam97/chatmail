"""«إلغاء الطلب المعتمد» (user decision 2026-12-23): an approved request that
has not been carried out — e.g. already paid from another transfer — is
cancelled with the reason by its requester, its executor or the executive;
everyone following it is told; it leaves the executor's list; never once
executed. Before approval nothing changes (the requester, no reason)."""
import base64

import pytest

from apps.approvals.models import ApprovalRequest
from apps.audit.models import AuditLog
from apps.notifications.models import Notification

from .conftest import DEFAULT_PASSWORD
from .correspondence_utils import make_employee
from .messaging_utils import auth
from .test_signed_requests import API, _file, _png, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


@pytest.fixture
def setup(api_client, user_factory, org):  # noqa: F811
    h = org["h"]
    acc = make_employee(user_factory, "sr_acc", org["emp"].memberships.first().branch)
    h["sr_acc"] = auth(api_client, "sr_acc")
    r = api_client.patch(f"{API}workflows/{org['wf']['id']}/", {"executor_id": str(acc.id)}, format="json", **h["sr_admin"])
    assert r.status_code == 200
    for who in ("sr_bm", "sr_exec"):
        api_client.put(f"{API}signature/", {"image": base64.b64encode(_png()).decode()}, format="json", **h[who])
    return {**org, "acc": acc}


def _approved(api_client, o):
    rid = _file(api_client, o).json()["id"]
    for who in ("sr_bm", "sr_exec"):
        r = api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1},
                            format="json", **o["h"][who])
        assert r.status_code == 201, r.content
    return rid


def _cancel(api_client, o, who, rid, note=""):
    return api_client.post(f"{API}{rid}/cancel/", {"note": note}, format="json", **o["h"][who])


def test_requester_cancels_an_approved_request_with_the_reason(api_client, setup):
    h, o = setup["h"], setup
    rid = _approved(api_client, o)
    seen = api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()
    assert seen["status"] == "approved" and seen["can_cancel"]
    assert not api_client.get(f"{API}{rid}/", **h["sr_bm"]).json()["can_cancel"]  # an approver: no
    assert _cancel(api_client, o, "sr_bm", rid, "x").status_code == 403
    assert _cancel(api_client, o, "sr_emp", rid).status_code == 400  # the reason is required
    r = _cancel(api_client, o, "sr_emp", rid, "تم السداد من حوالة أخرى")
    assert r.status_code == 200, r.content
    d = r.json()
    assert d["status"] == "cancelled" and not d["can_cancel"] and not d["can_execute"]
    assert [e["note"] for e in d["events"] if e["kind"] == "cancelled"] == ["تم السداد من حوالة أخرى"]
    # everyone following it is told (not the one who cancelled); the title carries no content
    for u in (o["bm"], o["ex"], o["acc"]):
        assert Notification.objects.filter(user=u, kind="approval_cancelled").count() == 1
    assert not Notification.objects.filter(user=o["emp"], kind="approval_cancelled").exists()
    assert "حوالة" not in str(list(Notification.objects.filter(kind="approval_cancelled").values()))
    # out of the executor's work; still readable by them, and the requester's history keeps it
    assert api_client.get(f"{API}?box=to_execute", **h["sr_acc"]).json() == []
    assert rid not in [x["id"] for x in api_client.get(f"{API}?box=executor", **h["sr_acc"]).json()["results"]]
    assert api_client.get(f"{API}{rid}/", **h["sr_acc"]).status_code == 200
    assert api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["sr_acc"]).status_code == 403
    assert _cancel(api_client, o, "sr_emp", rid, "again").status_code == 409
    log = AuditLog.objects.get(action="approval_cancelled")
    assert log.metadata == {"after_approval": True, "note": True}


@pytest.mark.parametrize("who", ["sr_acc", "sr_exec"])
def test_executor_or_executive_cancels_it(api_client, setup, who):
    rid = _approved(api_client, setup)
    assert api_client.get(f"{API}{rid}/", **setup["h"][who]).json()["can_cancel"]
    r = _cancel(api_client, setup, who, rid, "الاحتياج اتلغى")
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert Notification.objects.filter(user=setup["emp"], kind="approval_cancelled").count() == 1


def test_never_once_executed_and_unchanged_before_approval(api_client, setup):
    h, o = setup["h"], setup
    rid = _approved(api_client, o)
    assert api_client.post(f"{API}{rid}/execute/", {"note": "حُوّل"}, format="json", **h["sr_acc"]).status_code == 200
    assert not api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()["can_cancel"]
    assert _cancel(api_client, o, "sr_emp", rid, "x").status_code == 409
    assert _cancel(api_client, o, "sr_exec", rid, "x").status_code == 409
    # pending: the requester alone, no reason needed, nobody notified
    pending = _file(api_client, o).json()["id"]
    assert _cancel(api_client, o, "sr_exec", pending, "x").status_code == 403
    r = api_client.post(f"{API}{pending}/cancel/", **h["sr_emp"])
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert ApprovalRequest.objects.get(id=pending).events.filter(kind="cancelled").count() == 0
    assert not Notification.objects.filter(kind="approval_cancelled").exists()
