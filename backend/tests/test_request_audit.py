"""«بعد التنفيذ يدققه» (user decision 2026-12-06): the administrator names an
auditor per request type; once executed, the request goes to them. «سليم»
closes it; «ملاحظة تدقيق» sends it back to the executor, who answers (a reply
or a new receipt) and sends it again — until «سليم»."""
import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.approvals.models import ApprovalRequest
from apps.audit.models import AuditLog
from apps.notifications.models import Notification

from .correspondence_utils import make_employee
from .messaging_utils import auth
from .test_signed_requests import API, _scan, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


@pytest.fixture
def setup(api_client, user_factory, org):  # noqa: F811
    h = org["h"]
    branch = org["emp"].memberships.first().branch
    acc = make_employee(user_factory, "au_acc", branch)
    aud = make_employee(user_factory, "au_aud", branch)
    h["au_acc"], h["au_aud"] = auth(api_client, "au_acc"), auth(api_client, "au_aud")
    wf_url = f"{API}workflows/{org['wf']['id']}/"
    return {**org, "acc": acc, "aud": aud, "wf_url": wf_url}


def _approved(api_client, s):
    """A presigned request: approved at once, waiting for the executor."""
    api_client.patch(s["wf_url"], {"allow_presigned": True}, format="json", **s["h"]["sr_admin"])
    r = api_client.post(f"{API}file-request/", {
        "workflow_id": s["wf"]["id"], "title": "صرف", "note": "", "presigned_by": str(s["ex"].id),
        "file": SimpleUploadedFile("a.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **s["h"]["sr_emp"])
    assert r.status_code == 201, r.content
    return r.json()["id"]


def test_admin_sets_the_auditor(api_client, setup):
    s, h = setup, setup["h"]
    # Needs an executor; not the executor; only the administrator.
    assert api_client.patch(s["wf_url"], {"auditor_id": str(s["aud"].id)}, format="json",
                            **h["sr_admin"]).status_code == 400
    assert api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["acc"].id)},
                            format="json", **h["sr_admin"]).status_code == 400
    assert api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                            format="json", **h["sr_emp"]).status_code == 403
    ok = api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                          format="json", **h["sr_admin"])
    assert ok.status_code == 200 and ok.json()["auditor"]["id"] == str(s["aud"].id)
    assert api_client.get(f"{API}audit-summary/", **h["au_aud"]).json() == {
        "is_auditor": True, "total": 0, "counts": {"waiting": 0, "flagged": 0, "passed": 0}}
    # Taking the executor away takes the audit away too.
    off = api_client.patch(s["wf_url"], {"executor_id": None}, format="json", **h["sr_admin"]).json()
    assert off["executor"] is None and off["auditor"] is None


def test_executed_goes_to_the_auditor_and_back_until_passed(api_client, setup):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                     format="json", **h["sr_admin"])
    rid = _approved(api_client, s)
    # The auditor sees nothing before execution.
    assert api_client.get(f"{API}{rid}/", **h["au_aud"]).status_code == 403

    done = api_client.post(f"{API}{rid}/execute/", {"note": "حُوّل"}, format="json", **h["au_acc"]).json()
    assert done["status"] == "completed" and done["audit_state"] == "pending" and done["auditor"]["id"] == str(s["aud"].id)
    assert Notification.objects.filter(user=s["aud"], kind="approval_to_audit", ref_id=rid).count() == 1
    seen = api_client.get(f"{API}{rid}/", **h["au_aud"]).json()
    assert seen["can_audit"] and not seen["can_resend_audit"]
    assert [x["id"] for x in api_client.get(f"{API}?box=auditor&stage=waiting", **h["au_aud"]).json()] == [rid]
    assert api_client.get(f"{API}?box=auditor&stage=nope", **h["au_aud"]).status_code == 400

    # Only the auditor; a note is required for «ملاحظة تدقيق».
    url = f"{API}{rid}/audit/"
    assert api_client.post(url, {"result": "passed"}, format="json", **h["au_acc"]).status_code == 403
    assert api_client.post(url, {"result": "flagged"}, format="json", **h["au_aud"]).status_code == 400
    flagged = api_client.post(url, {"result": "flagged", "note": "الإيصال ناقص"}, format="json", **h["au_aud"]).json()
    assert flagged["audit_state"] == "flagged" and not flagged["can_audit"]
    assert Notification.objects.filter(user=s["acc"], kind="approval_audit_flagged", ref_id=rid).count() == 1
    # Back with the executor: in «للتنفيذ» again, not in «منفَّذ».
    assert rid in [x["id"] for x in api_client.get(f"{API}?box=to_execute", **h["au_acc"]).json()]
    assert rid not in [x["id"] for x in api_client.get(f"{API}?box=executed", **h["au_acc"]).json()]
    assert rid in [x["id"] for x in api_client.get(f"{API}?box=executor&stage=waiting", **h["au_acc"]).json()["results"]]
    assert api_client.get(f"{API}executor-summary/", **h["au_acc"]).json()["counts"]["waiting"] == 1

    # The executor answers with a new receipt and sends it back.
    resend = f"{API}{rid}/audit-resend/"
    assert api_client.post(resend, {}, format="json", **h["au_acc"]).status_code == 400
    assert api_client.post(resend, {"note": "x"}, format="json", **h["au_aud"]).status_code == 403
    old_file = ApprovalRequest.objects.get(id=rid).execution_file_id
    back = api_client.post(resend, {
        "note": "أرفقت الإيصال كاملًا",
        "file": SimpleUploadedFile("r.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["au_acc"])
    assert back.status_code == 200, back.content
    assert back.json()["audit_state"] == "pending" and back.json()["execution_file"]
    assert ApprovalRequest.objects.get(id=rid).execution_file_id != old_file
    assert Notification.objects.filter(user=s["aud"], kind="approval_to_audit", ref_id=rid).count() == 2

    passed = api_client.post(url, {"result": "passed"}, format="json", **h["au_aud"]).json()
    assert passed["audit_state"] == "passed" and passed["audited_at"]
    for u in (s["emp"], s["acc"]):
        assert Notification.objects.filter(user=u, kind="approval_audited", ref_id=rid).count() == 1
    kinds = [e["kind"] for e in passed["events"]]
    assert kinds[-4:] == ["executed", "audit_flagged", "audit_resent", "audit_passed"]
    assert [e["note"] for e in passed["events"] if e["kind"] == "audit_flagged"] == ["الإيصال ناقص"]
    assert api_client.post(url, {"result": "passed"}, format="json", **h["au_aud"]).status_code == 403
    assert api_client.get(f"{API}audit-summary/", **h["au_aud"]).json()["counts"]["passed"] == 1
    # Audit metadata holds flags only.
    assert AuditLog.objects.get(action="approval_audit_flagged").metadata == {"note": True}
    # Someone outside still cannot read it.
    assert api_client.get(f"{API}{rid}/", **h["sr_out"]).status_code == 403


def test_types_without_an_auditor_end_at_executed(api_client, setup):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id)}, format="json", **h["sr_admin"])
    rid = _approved(api_client, s)
    done = api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"]).json()
    assert done["audit_state"] == "" and done["auditor"] is None


def test_changing_the_auditor_moves_open_audits(api_client, setup, user_factory):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                     format="json", **h["sr_admin"])
    rid = _approved(api_client, s)
    api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"])
    other = make_employee(user_factory, "au_aud2", s["emp"].memberships.first().branch)
    api_client.patch(s["wf_url"], {"auditor_id": str(other.id)}, format="json", **h["sr_admin"])
    req = ApprovalRequest.objects.get(id=rid)
    assert req.auditor_id == other.id
    assert api_client.get(f"{API}{rid}/", **auth(api_client, "au_aud2")).json()["can_audit"]
