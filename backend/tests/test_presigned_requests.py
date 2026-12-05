"""«موقّع مسبقًا» (user decision 2026-12-05): a request already signed on paper
goes straight to the type's executor — only for types the administrator
allows, naming one of the type's approvers, who is told and may answer
«لم أوقّعه» (the request then stops)."""
import pytest

from apps.approvals.models import ApprovalRequest
from apps.audit.models import AuditLog
from apps.notifications.models import Notification

from .correspondence_utils import make_employee
from .messaging_utils import auth
from .test_signed_requests import API, _scan, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


def _file_presigned(api_client, org, signer_id, who="sr_emp", **extra):
    from django.core.files.uploadedfile import SimpleUploadedFile

    return api_client.post(f"{API}file-request/", {
        "workflow_id": org["wf"]["id"], "title": "إجازة موقّعة", "note": "",
        "file": SimpleUploadedFile("leave.jpg", _scan(), content_type="image/jpeg"),
        "presigned_by": signer_id, **extra,
    }, format="multipart", **org["h"][who])


@pytest.fixture
def setup(api_client, user_factory, org):  # noqa: F811
    h = org["h"]
    hr = make_employee(user_factory, "sr_hr", org["emp"].memberships.first().branch)
    h["sr_hr"] = auth(api_client, "sr_hr")
    wf_url = f"{API}workflows/{org['wf']['id']}/"
    api_client.patch(wf_url, {"executor_id": str(hr.id)}, format="json", **h["sr_admin"])
    return {**org, "hr": hr, "wf_url": wf_url}


def test_only_types_that_allow_it_and_only_their_approvers(api_client, setup):
    s, h = setup, setup["h"]
    types = api_client.get(f"{API}request-types/", **h["sr_emp"]).json()
    assert types[0]["allow_presigned"] is False and types[0]["presigned_signers"] == []
    assert _file_presigned(api_client, s, str(s["ex"].id)).status_code == 400  # not allowed yet

    assert api_client.patch(s["wf_url"], {"allow_presigned": True}, format="json", **h["sr_emp"]).status_code == 403
    on = api_client.patch(s["wf_url"], {"allow_presigned": True}, format="json", **h["sr_admin"])
    assert on.status_code == 200 and on.json()["allow_presigned"] is True
    types = api_client.get(f"{API}request-types/", **h["sr_emp"]).json()
    assert {p["id"] for p in types[0]["presigned_signers"]} == {str(s["bm"].id), str(s["ex"].id)}
    # someone who does not approve this type cannot be named
    assert _file_presigned(api_client, s, str(s["out"].id)).status_code == 400
    assert _file_presigned(api_client, s, "not-a-uuid").status_code == 400


def test_presigned_goes_to_the_executor_and_the_signer_may_dispute(api_client, setup):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"allow_presigned": True}, format="json", **h["sr_admin"])
    r = _file_presigned(api_client, s, str(s["ex"].id), deliver_to=str(s["out"].id))
    assert r.status_code == 201, r.content
    d = r.json()
    assert d["status"] == "approved" and d["steps"] == [] and d["presigned_by"]["id"] == str(s["ex"].id)
    assert d["deliver_to"] == [] and d["signed_file"] is None and d["source_file"]
    assert [e["kind"] for e in d["events"]] == ["presigned"]
    rid = d["id"]

    # The executor has it now; the signer is told, the branch manager (another approver) is not involved.
    hr_view = api_client.get(f"{API}{rid}/", **h["sr_hr"]).json()
    assert hr_view["can_execute"] and hr_view["presigned_by"]["id"] == str(s["ex"].id)
    assert Notification.objects.filter(user=s["hr"], kind="approval_to_execute").count() == 1
    assert Notification.objects.filter(user=s["ex"], kind="approval_presigned").count() == 1
    assert api_client.get(f"{API}{rid}/", **h["sr_bm"]).status_code == 403
    signer_view = api_client.get(f"{API}{rid}/", **h["sr_exec"]).json()
    assert signer_view["can_dispute"] and not signer_view["my_slot"]
    assert AuditLog.objects.get(action="approval_filed_presigned", target_id=rid).metadata["signer_id"] == str(s["ex"].id)

    # Only the named signer says «لم أوقّعه»; the request stops and cannot be carried out.
    assert api_client.post(f"{API}{rid}/dispute/", {}, format="json", **h["sr_hr"]).status_code == 403
    out = api_client.post(f"{API}{rid}/dispute/", {"note": "لم أرَ هذا الطلب"}, format="json", **h["sr_exec"])
    assert out.status_code == 200
    o = out.json()
    assert o["status"] == "rejected" and o["presigned_disputed_at"] and not o["can_dispute"]
    assert [e["note"] for e in o["events"] if e["kind"] == "disputed"] == ["لم أرَ هذا الطلب"]
    for u in (s["emp"], s["hr"]):
        assert Notification.objects.filter(user=u, kind="approval_disputed").count() == 1
    assert api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["sr_hr"]).status_code == 403
    assert api_client.post(f"{API}{rid}/dispute/", {}, format="json", **h["sr_exec"]).status_code == 403
    assert ApprovalRequest.objects.get(id=rid).status == "rejected"


def test_already_executed_is_flagged_not_undone(api_client, setup):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"allow_presigned": True}, format="json", **h["sr_admin"])
    rid = _file_presigned(api_client, s, str(s["bm"].id)).json()["id"]
    assert api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["sr_hr"]).status_code == 200
    o = api_client.post(f"{API}{rid}/dispute/", {}, format="json", **h["sr_bm"]).json()
    assert o["status"] == "completed" and o["presigned_disputed_at"]
    assert AuditLog.objects.get(action="approval_presigned_disputed").metadata == {"was_executed": True}


def test_type_without_executor_refuses_presigned(api_client, setup):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"allow_presigned": True, "executor_id": None}, format="json", **h["sr_admin"])
    assert api_client.get(f"{API}request-types/", **h["sr_emp"]).json()[0]["presigned_signers"] == []
    assert _file_presigned(api_client, s, str(s["ex"].id)).status_code == 400
