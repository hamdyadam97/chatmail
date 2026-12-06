"""«مسار الاعتماد» before filing, and «مطّلعون على كل الطلبات» (user decision
2026-12-06): the requester sees by name who will approve; the people the
administrator lists (e.g. the executive director) follow every request as
«نسخة للعلم» — unless they already take part in it."""
import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.approvals.models import ApprovalRequest
from apps.audit.models import AuditLog
from apps.correspondence.services import can_read
from apps.notifications.models import Notification

from .conftest import DEFAULT_PASSWORD
from .correspondence_utils import make_employee, prepare_and_send
from .messaging_utils import auth
from .test_signed_requests import API, _png, _scan, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


def _file(api_client, s, who="sr_emp", **extra):
    return api_client.post(f"{API}file-request/", {
        "workflow_id": s["wf"]["id"], "title": "صرف", "note": "",
        "file": SimpleUploadedFile("a.jpg", _scan(), content_type="image/jpeg"), **extra,
    }, format="multipart", **s["h"][who])


@pytest.fixture
def setup(api_client, user_factory, org):  # noqa: F811
    d = make_employee(user_factory, "sr_dir", org["emp"].memberships.first().branch)
    org["h"]["sr_dir"] = auth(api_client, "sr_dir")
    return {**org, "dir": d}


def test_the_chain_by_name_before_filing(api_client, setup):
    s, h = setup, setup["h"]
    t = api_client.get(f"{API}request-types/", **h["sr_emp"]).json()[0]
    assert [(c["step_order"], c["type"], [p["id"] for p in c["people"]]) for c in t["chain"]] == [
        (1, "any", [str(s["bm"].id)]), (2, "any", [str(s["ex"].id)]),
    ]
    assert t["chain_error"] is None and t["observers"] == []
    # The branch manager files: their own step drops out of their chain.
    mine = api_client.get(f"{API}request-types/", **h["sr_bm"]).json()[0]
    assert [[p["id"] for p in c["people"]] for c in mine["chain"]] == [[str(s["ex"].id)]]


def test_observers_follow_every_request_unless_already_in_it(api_client, setup):
    s, h = setup, setup["h"]
    url = f"{API}observers/"
    assert api_client.put(url, {"ids": [str(s["dir"].id)]}, format="json", **h["sr_emp"]).status_code == 403
    assert api_client.put(url, {"ids": ["nope"]}, format="json", **h["sr_admin"]).status_code == 400
    put = api_client.put(url, {"ids": [str(s["dir"].id), str(s["ex"].id)]}, format="json", **h["sr_admin"])
    assert put.status_code == 200 and put.json()["can_edit"]
    assert [p["id"] for p in put.json()["items"]] == [str(s["dir"].id), str(s["ex"].id)]
    assert AuditLog.objects.get(action="approval_observers_set").metadata == {"count": 2}
    assert api_client.get(url, **h["sr_emp"]).json()["can_edit"] is False

    # The requester sees who gets it «للعلم»: the executive is already an approver, so only the director.
    t = api_client.get(f"{API}request-types/", **h["sr_emp"]).json()[0]
    assert [p["id"] for p in t["observers"]] == [str(s["dir"].id)]

    r = _file(api_client, s)
    assert r.status_code == 201, r.content
    req = r.json()
    rid = req["id"]
    assert [w["id"] for w in req["watchers"]] == [str(s["dir"].id)]
    obj = ApprovalRequest.objects.get(id=rid)
    assert can_read(s["dir"], obj.correspondence)
    assert Notification.objects.filter(user=s["dir"], kind="approval_watch_filed", ref_id=rid).count() == 1
    assert not Notification.objects.filter(user=s["ex"], kind="approval_watch_filed").exists()
    # «للعلم» for the director; nothing to decide.
    assert [x["id"] for x in api_client.get(f"{API}?box=watching", **h["sr_dir"]).json()] == [rid]
    assert api_client.get(f"{API}?box=pending_mine", **h["sr_dir"]).json() == []
    assert api_client.get(f"{API}?box=watching", **h["sr_exec"]).json() == []
    seen = api_client.get(f"{API}{rid}/", **h["sr_dir"]).json()
    assert seen["my_slot"] is None and seen["my_early_step"] is None

    # The outcome reaches him too.
    for who in ("sr_bm", "sr_exec"):
        api_client.put(f"{API}signature/", {"image": __import__("base64").b64encode(_png()).decode()},
                       format="json", **h[who])
        d = api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1},
                            format="json", **h[who])
        assert d.status_code == 201, d.content
    assert Notification.objects.filter(user=s["dir"], kind="approval_watch_approved", ref_id=rid).count() == 1

    # Chosen by the requester as «نسخة» too: once, not twice.
    again = _file(api_client, s, watchers=str(s["dir"].id)).json()
    assert [w["id"] for w in again["watchers"]] == [str(s["dir"].id)]
    assert not Notification.objects.filter(user=s["dir"], kind="approval_watch_filed", ref_id=again["id"]).exists()

    # His own request: not «للعلم» on it.
    own = _file(api_client, s, who="sr_dir").json()
    assert own["watchers"] == []


def test_presigned_and_letters_too(api_client, setup):
    s, h = setup, setup["h"]
    api_client.put(f"{API}observers/", {"ids": [str(s["dir"].id)]}, format="json", **h["sr_admin"])
    wf_url = f"{API}workflows/{s['wf']['id']}/"
    api_client.patch(wf_url, {"executor_id": str(s["out"].id), "allow_presigned": True}, format="json", **h["sr_admin"])

    # Pre-signed: told once, with the outcome — no separate «طلب جديد».
    pre = _file(api_client, s, presigned_by=str(s["ex"].id)).json()
    assert [w["id"] for w in pre["watchers"]] == [str(s["dir"].id)]
    kinds = set(Notification.objects.filter(user=s["dir"], ref_id=pre["id"]).values_list("kind", flat=True))
    assert kinds == {"approval_watch_approved"}

    # An approval asked on an existing letter: he becomes a CC reader of it.
    letter = prepare_and_send(api_client, h["sr_emp"], [s["bm"]], subject="خطاب")
    made = api_client.post(f"{API}", {"correspondence_id": letter["id"], "steps": [
        {"type": "any", "approver_ids": [str(s["bm"].id)]}]}, format="json", **h["sr_emp"])
    assert made.status_code == 201, made.content
    assert [w["id"] for w in made.json()["watchers"]] == [str(s["dir"].id)]
    assert api_client.get(f"/api/v1/correspondences/{letter['id']}/", **h["sr_dir"]).status_code == 200
    assert Notification.objects.filter(user=s["dir"], kind="approval_watch_filed", ref_id=made.json()["id"]).exists()
    # Someone with no part in it still cannot read it.
    assert api_client.get(f"{API}{made.json()['id']}/", **h["sr_out"]).status_code == 403


def test_removing_an_observer_stops_new_requests_only(api_client, setup):
    s, h = setup, setup["h"]
    api_client.put(f"{API}observers/", {"ids": [str(s["dir"].id)]}, format="json", **h["sr_admin"])
    first = _file(api_client, s).json()
    api_client.put(f"{API}observers/", {"ids": []}, format="json", **h["sr_admin"])
    second = _file(api_client, s).json()
    assert second["watchers"] == []
    assert api_client.get(f"{API}{first['id']}/", **h["sr_dir"]).status_code == 200
    assert api_client.get(f"{API}{second['id']}/", **h["sr_dir"]).status_code == 403
