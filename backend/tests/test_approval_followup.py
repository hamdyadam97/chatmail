"""Following a request through its steps (user decision 2026-11-24): a
distinct notification for each outcome and each finished step, an optional
sealed note with a decision, «تأجيل» that keeps the request with the
approver, and «تعديل وإعادة إرسال» of a returned request."""
import base64

import pytest

from apps.approvals.models import ApprovalEvent, ApprovalRequest
from apps.audit.models import AuditLog
from apps.notifications.models import Notification

from .approvals_utils import APPROVALS_URL, decide, request_approval
from .conftest import DEFAULT_PASSWORD
from .correspondence_utils import (  # noqa: F401  (fixtures)
    _blob_root,
    make_employee,
    office,
    prepare_and_send,
)
from .messaging_utils import auth
from .test_signed_requests import _download, _file, _pages, _png, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db

API = APPROVALS_URL


@pytest.fixture
def board(api_client, user_factory, branch_a, office):
    r3 = make_employee(user_factory, "f_rcpt3", branch_a)
    office["r3"] = r3
    office["h_r3"] = auth(api_client, "f_rcpt3")
    office["corr"] = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"], r3])
    return office


def _ok(resp, code=201):
    assert resp.status_code == code, resp.content
    return resp.json()


def _kinds(user):
    return list(Notification.objects.filter(user=user).order_by("created_at").values_list("kind", flat=True))


def _act(client, headers, req, action, **body):
    return client.post(f"{APPROVALS_URL}{req['id']}/{action}/", body, format="json", **headers)


def test_requester_is_told_of_every_step_and_the_final_approval(api_client, board):
    b = board
    req = _ok(request_approval(api_client, b["h_s"], b["corr"]["id"], [("any", [b["r1"]]), ("any", [b["r2"]])]))
    _ok(decide(api_client, b["h_r1"], req))
    assert _kinds(b["s"]) == ["approval_step_approved"]
    _ok(decide(api_client, b["h_r2"], req))
    assert _kinds(b["s"]) == ["approval_step_approved", "approval_approved"]
    assert Notification.objects.get(user=b["s"], kind="approval_approved").title_generic == "اعتُمد طلبك نهائيًا"


def test_return_with_a_note_then_resubmit_resumes_at_the_returning_step(api_client, board):
    b = board
    req = _ok(request_approval(api_client, b["h_s"], b["corr"]["id"],
                               [("any", [b["r1"]]), ("all", [b["r2"], b["r3"]])]))
    _ok(decide(api_client, b["h_r1"], req))
    _ok(decide(api_client, b["h_r2"], req))  # step 2 needs both; r2 approves, r3 returns
    back = _ok(api_client.post(f"{APPROVALS_URL}{req['id']}/decide/", {"decision": "returned", "note": "ناقص فاتورة"},
                               format="json", **b["h_r3"]))
    assert back["status"] == "returned" and back["can_resubmit"] is False  # r3 is not the requester
    assert _kinds(b["s"])[-1] == "approval_returned"
    # the note: on the request page for its readers, sealed in the database, never in the notification
    mine = _ok(api_client.get(f"{APPROVALS_URL}{req['id']}/", **b["h_s"]), 200)
    assert mine["can_resubmit"] is True
    assert [(e["kind"], e["note"]) for e in mine["events"]] == [("approved", ""), ("approved", ""), ("returned", "ناقص فاتورة")]
    event = ApprovalEvent.objects.get(kind="returned")
    assert "ناقص فاتورة".encode() not in bytes(event.note_enc)
    assert not Notification.objects.filter(title_generic__contains="فاتورة").exists()
    assert not AuditLog.objects.filter(metadata__icontains="فاتورة").exists()

    # only the requester resubmits, and only a returned request
    assert _act(api_client, b["h_r1"], req, "resubmit").status_code == 403
    before = Notification.objects.filter(kind="approval_requested").count()
    again = _ok(_act(api_client, b["h_s"], req, "resubmit", note="أرفقت الفاتورة في رد على المراسلة"), 200)
    assert again["status"] == "pending" and again["current_step_order"] == 2 and again["round"] == 1
    assert [s["status"] for s in again["steps"]] == ["approved", "active"]
    step2 = {a["user"]["id"]: a["decision"] for a in again["steps"][1]["approvers"]}
    assert step2[str(b["r2"].id)]["decision"] == "approved" and step2[str(b["r3"].id)] is None  # r2's approval stays
    # only r3 (who has not decided) is asked again
    asked = Notification.objects.filter(kind="approval_requested").order_by("-created_at")[: Notification.objects.filter(
        kind="approval_requested").count() - before]
    assert [n.user_id for n in asked] == [b["r3"].id]
    assert again["events"][-1]["kind"] == "resubmitted" and again["events"][-1]["note"].startswith("أرفقت")
    assert _act(api_client, b["h_s"], req, "resubmit").status_code == 409  # pending again

    final = _ok(decide(api_client, b["h_r3"], req))
    assert final["status"] == "approved"
    assert AuditLog.objects.filter(action="approval_resubmitted").count() == 1


def test_rejection_is_final(api_client, board):
    b = board
    req = _ok(request_approval(api_client, b["h_s"], b["corr"]["id"], [("any", [b["r1"]])]))
    _ok(api_client.post(f"{APPROVALS_URL}{req['id']}/decide/", {"decision": "rejected", "note": "خارج الميزانية"},
                        format="json", **b["h_r1"]))
    assert _kinds(b["s"]) == ["approval_rejected"]
    assert _act(api_client, b["h_s"], req, "resubmit").status_code == 409


def test_defer_keeps_the_request_with_the_approver(api_client, board):
    b = board
    req = _ok(request_approval(api_client, b["h_s"], b["corr"]["id"], [("any", [b["r1"]])]))
    assert _act(api_client, b["h_r2"], req, "defer").status_code == 403  # not an approver
    assert _act(api_client, b["h_s"], req, "defer").status_code == 403
    later = _ok(_act(api_client, b["h_r1"], req, "defer", note="بعد اجتماع الأحد"), 200)
    assert later["status"] == "pending"
    assert later["steps"][0]["approvers"][0]["deferred_at"]
    assert later["events"][-1]["kind"] == "deferred" and later["events"][-1]["note"] == "بعد اجتماع الأحد"
    assert _kinds(b["s"]) == ["approval_deferred"]
    # still waiting for r1, who decides later
    assert [r["id"] for r in api_client.get(f"{APPROVALS_URL}?box=pending_mine", **b["h_r1"]).json()] == [req["id"]]
    done = _ok(decide(api_client, b["h_r1"], req))
    assert done["status"] == "approved" and done["steps"][0]["approvers"][0]["deferred_at"] is None
    assert _act(api_client, b["h_r1"], req, "defer").status_code == 409  # decided


def test_resubmitting_a_new_document_restarts_the_signatures(api_client, org):
    from django.core.files.uploadedfile import SimpleUploadedFile

    h = org["h"]
    rid = _file(api_client, org).json()["id"]
    for who in ("sr_bm", "sr_exec"):
        api_client.put(f"{API}signature/", {"image": base64.b64encode(_png()).decode()}, format="json", **h[who])
    signed = _ok(api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1},
                                 format="json", **h["sr_bm"]))
    old_code = signed["steps"][0]["approvers"][0]["decision"]["verify_code"]
    _ok(api_client.post(f"{API}{rid}/decide/", {"decision": "returned", "note": "أضف عرض السعر"},
                        format="json", **h["sr_exec"]))

    # resubmit with a new two-page document: everyone signs the new file from step 1
    again = api_client.post(f"{API}{rid}/resubmit/", {
        "note": "أضفت عرض السعر", "file": SimpleUploadedFile("expense-v2.pdf", _pages(2), content_type="application/pdf"),
    }, format="multipart", **h["sr_emp"])
    assert again.status_code == 200, again.content
    r = again.json()
    assert r["status"] == "pending" and r["round"] == 2 and r["current_step_order"] == 1
    assert r["source_file"]["name"] == "expense-v2.pdf" and r["signed_file"] is None and r["signature_count"] == 0
    assert r["page_count"] == 2 and r["page_signatures"] == {} and r["signature_boxes"] == []
    assert all(a["decision"] is None for s in r["steps"] for a in s["approvers"])
    assert r["events"][-1]["kind"] == "resubmitted_file"
    # the approvers read the new file; outsiders do not
    assert _download(api_client, h["sr_bm"], r["source_file"]["id"]).status_code == 200
    assert _download(api_client, h["sr_out"], r["source_file"]["id"]).status_code == 403
    # the old signature still verifies, marked as an earlier copy
    got = api_client.get(f"{API}verify/?code={old_code}", **h["sr_out"]).json()
    assert got["valid"] and got["superseded"] is True

    for who in ("sr_bm", "sr_exec"):
        _ok(api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 2},
                            format="json", **h[who]))
    done = api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()
    assert done["status"] == "approved" and done["signature_count"] == 2 and done["page_signatures"] == {"2": 2}
    new_code = done["steps"][0]["approvers"][0]["decision"]["verify_code"]
    assert new_code != old_code
    assert api_client.get(f"{API}verify/?code={new_code}", **h["sr_out"]).json()["superseded"] is False
    assert ApprovalRequest.objects.get(id=rid).round == 2


def test_a_new_document_needs_a_filed_request(api_client, board):
    from django.core.files.uploadedfile import SimpleUploadedFile

    b = board
    req = _ok(request_approval(api_client, b["h_s"], b["corr"]["id"], [("any", [b["r1"]])]))
    _ok(decide(api_client, b["h_r1"], req, "returned"))
    resp = api_client.post(f"{APPROVALS_URL}{req['id']}/resubmit/", {
        "file": SimpleUploadedFile("x.pdf", _pages(1), content_type="application/pdf")}, format="multipart", **b["h_s"])
    assert resp.status_code == 400



def test_the_only_signer_can_withdraw_and_sign_again(api_client, org):
    """«سحب اعتمادي»: a bad signature is taken back while nobody else has
    approved; the request restarts on the original document."""
    h = org["h"]
    rid = _file(api_client, org).json()["id"]
    for who in ("sr_bm", "sr_exec"):
        api_client.put(f"{API}signature/", {"image": base64.b64encode(_png()).decode()}, format="json", **h[who])
    signed = _ok(api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1},
                                 format="json", **h["sr_bm"]))
    source_id = signed["source_file"]["id"]
    old_code = signed["steps"][0]["approvers"][0]["decision"]["verify_code"]
    assert signed["can_withdraw"] is True
    # nobody else may withdraw it
    assert api_client.get(f"{API}{rid}/", **h["sr_emp"]).json()["can_withdraw"] is False
    assert api_client.post(f"{API}{rid}/withdraw/", {}, format="json", **h["sr_exec"]).status_code == 409

    r = _ok(api_client.post(f"{API}{rid}/withdraw/", {"note": "التوقيع غير واضح"}, format="json", **h["sr_bm"]), 200)
    assert r["status"] == "pending" and r["round"] == 2 and r["current_step_order"] == 1
    assert r["signed_file"] is None and r["signature_count"] == 0 and r["signature_boxes"] == []
    assert r["source_file"]["id"] == source_id  # the original, unsigned document
    assert all(a["decision"] is None for s in r["steps"] for a in s["approvers"])
    assert r["events"][-1]["kind"] == "withdrawn" and r["can_withdraw"] is False
    assert api_client.get(f"{API}verify/?code={old_code}", **h["sr_out"]).json()["superseded"] is True
    assert AuditLog.objects.filter(action="approval_withdrawn", target_id=str(rid)).exists()

    again = _ok(api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1},
                                format="json", **h["sr_bm"]))
    assert again["signature_count"] == 1 and again["current_step_order"] == 2
    # once the next approver has signed too, it can no longer be withdrawn
    _ok(api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1},
                        format="json", **h["sr_exec"]))
    assert api_client.post(f"{API}{rid}/withdraw/", {}, format="json", **h["sr_bm"]).status_code == 409


def test_reply_to_an_approvers_note_after_approval(api_client, board):
    """«رد» on a note: the requester answers the approver's question even after
    the final approval; the note's author is told (fixed title, no text)."""
    b = board
    req = _ok(request_approval(api_client, b["h_s"], b["corr"]["id"], [("any", [b["r1"]]), ("any", [b["r2"]])]))
    _ok(decide(api_client, b["h_r1"], req))
    done = _ok(api_client.post(f"{APPROVALS_URL}{req['id']}/decide/", {"decision": "approved", "note": "الاشتراك لمدة عام؟"},
                               format="json", **b["h_r2"]))
    assert done["status"] == "approved"
    note = done["events"][-1]
    assert note["note"] == "الاشتراك لمدة عام؟" and note["id"] and note["reply_to"] is None

    before = set(Notification.objects.values_list("id", flat=True))
    out = _ok(_act(api_client, b["h_s"], req, "comment", text="نعم لمدة عام", reply_to=note["id"]))
    reply = out["events"][-1]
    assert (reply["kind"], reply["note"], reply["reply_to"]) == ("comment", "نعم لمدة عام", note["id"])
    new = Notification.objects.exclude(id__in=before)
    assert {(n.user_id, n.kind) for n in new} == {(b["r2"].id, "approval_comment_reply")}
    assert not Notification.objects.filter(title_generic__contains="عام").exists()
    assert "عام".encode() not in bytes(ApprovalEvent.objects.get(kind="comment").note_enc)
    assert not AuditLog.objects.filter(action="approval_commented", metadata__icontains="عام").exists()

    # r2 answers back: a reply to the reply joins the same thread and reaches the requester
    before = set(Notification.objects.values_list("id", flat=True))
    back = _ok(_act(api_client, b["h_r2"], req, "comment", text="تمام", reply_to=reply["id"]))
    assert back["events"][-1]["reply_to"] == note["id"]
    assert {n.user_id for n in Notification.objects.exclude(id__in=before)} == {b["s"].id}

    # a general comment reaches the requester and every approver except its author
    before = set(Notification.objects.values_list("id", flat=True))
    _ok(_act(api_client, b["h_r1"], req, "comment", text="ملاحظة عامة"))
    assert {(n.user_id, n.kind) for n in Notification.objects.exclude(id__in=before)} == {
        (b["s"].id, "approval_comment"), (b["r2"].id, "approval_comment")}

    # gates: an outsider cannot, empty text and a foreign note are refused
    assert _act(api_client, b["h_o"], req, "comment", text="مرحبا").status_code == 403
    assert _act(api_client, b["h_s"], req, "comment", text="  ").status_code == 400
    assert _act(api_client, b["h_s"], req, "comment", text="x",
                reply_to="00000000-0000-0000-0000-000000000000").status_code == 400


def test_resubmission_carries_files_with_its_note_on_any_request(api_client, board):
    """«تم ارفاق» with no way to attach (2026-12-29): a request without a document
    can now resubmit files with the note — on its timeline row, for its readers,
    without touching the decisions kept."""
    from django.core.files.uploadedfile import SimpleUploadedFile

    from apps.correspondence.models import StoredFile

    b = board
    req = _ok(request_approval(api_client, b["h_s"], b["corr"]["id"], [("any", [b["r1"]]), ("any", [b["r2"]])]))
    _ok(decide(api_client, b["h_r1"], req))
    _ok(api_client.post(f"{APPROVALS_URL}{req['id']}/decide/", {"decision": "returned", "note": "أرفق العقود والصور"},
                        format="json", **b["h_r2"]))
    url = f"{APPROVALS_URL}{req['id']}/resubmit/"
    six = [SimpleUploadedFile(f"{i}.jpg", b"x", content_type="image/jpeg") for i in range(6)]
    assert api_client.post(url, {"note_files": six}, format="multipart", **b["h_s"]).status_code == 400
    again = _ok(api_client.post(url, {
        "note": "تم إرفاق العقود والصور",
        "note_files": [SimpleUploadedFile("عقد المدرب.pdf", b"%PDF-1.4 contract", content_type="application/pdf"),
                       SimpleUploadedFile("صورة الدورة.jpg", b"\xff\xd8 photo", content_type="image/jpeg")],
    }, format="multipart", **b["h_s"]), 200)
    assert again["status"] == "pending" and again["current_step_order"] == 2 and again["round"] == 1
    row = again["events"][-1]
    assert row["kind"] == "resubmitted" and sorted(f["name"] for f in row["files"]) == ["صورة الدورة.jpg", "عقد المدرب.pdf"]
    fid = next(f["id"] for f in row["files"] if f["name"] == "عقد المدرب.pdf")
    assert "المدرب".encode() not in bytes(StoredFile.objects.get(id=fid).meta_enc)
    got = api_client.get(f"/api/v1/attachments/{fid}/", **b["h_r2"])
    assert got.status_code == 200 and b"".join(got.streaming_content if got.streaming else [got.content]) == b"%PDF-1.4 contract"
    assert AuditLog.objects.get(action="approval_resubmitted").metadata["note_files"] == 2
