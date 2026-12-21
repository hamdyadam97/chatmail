"""تعديل إيصال التنفيذ وطلب تصحيحه (user decision 2026-12-21).

من رفع الإيصال يعدّله مباشرة (حذفًا أو استبدالًا) قبل أن يطّلع مشارك آخر عليه
أو يكتب المدقق بعده؛ بعدها يُقفل ويطلب تصحيحًا يبتّ فيه المدقق أو المدير التنفيذي
المركزي مستقلين، وقرارهما الأول يحسم الطلب — دون المساس بحالة الطلب أو
توقيعاته أو مواعيد تدقيقه، ومع حفظ كل نسخة قديمة في السجل.
"""
import uuid
from datetime import timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone

from apps.approvals.models import (
    ApprovalRequest,
    ExecutionReceipt,
    ExecutionReceiptCorrection,
    ExecutionReceiptView,
)
from apps.audit.models import AuditLog
from apps.correspondence.models import StoredFile
from apps.notifications.models import Notification

from .correspondence_utils import make_employee
from .messaging_utils import auth
from .test_signed_requests import API, _scan, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db

CORR_API = "/api/v1/correspondences/"


@pytest.fixture
def setup(api_client, user_factory, org):  # noqa: F811
    h = org["h"]
    branch = org["emp"].memberships.first().branch
    acc = make_employee(user_factory, "rc_acc", branch)
    aud = make_employee(user_factory, "rc_aud", branch)
    h["rc_acc"], h["rc_aud"] = auth(api_client, "rc_acc"), auth(api_client, "rc_aud")
    wf_url = f"{API}workflows/{org['wf']['id']}/"
    patch = api_client.patch(wf_url, {
        "allow_presigned": True, "executor_id": str(acc.id), "auditor_id": str(aud.id),
    }, format="json", **h["sr_admin"])
    assert patch.status_code == 200, patch.content
    return {**org, "acc": acc, "aud": aud, "wf_url": wf_url}


def _executed(api_client, s, *, receipt=True):
    """A presigned request executed by the accountant, optionally with a receipt."""
    r = api_client.post(f"{API}file-request/", {
        "workflow_id": s["wf"]["id"], "title": "صرف", "note": "",
        "presigned_by": str(s["ex"].id),
        "file": SimpleUploadedFile("a.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **s["h"]["sr_emp"])
    assert r.status_code == 201, r.content
    rid = r.json()["id"]
    payload = {}
    if receipt:
        payload["file"] = SimpleUploadedFile("receipt.jpg", _scan(), content_type="image/jpeg")
    done = api_client.post(f"{API}{rid}/execute/", payload, format="multipart", **s["h"]["rc_acc"])
    assert done.status_code == 200, done.content
    return rid


def _replace(api_client, h, rid, name="fixed.jpg"):
    return api_client.post(f"{API}{rid}/execution-receipt/replace/", {
        "file": SimpleUploadedFile(name, _scan(), content_type="image/jpeg"),
    }, format="multipart", **h)


def test_direct_replace_and_delete_keep_old_versions(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    old_file = ApprovalRequest.objects.get(id=rid).execution_file_id
    assert ExecutionReceipt.objects.filter(request_id=rid, superseded_at__isnull=True).count() == 1

    rep = _replace(api_client, h["rc_acc"], rid)
    assert rep.status_code == 200, rep.content
    body = rep.json()
    assert body["can_edit_receipt"] and body["receipt_lock_reason"] == ""
    assert body["execution_file"]["id"] != str(old_file)
    versions = body["execution_receipts"]
    assert len(versions) == 2
    assert {v["end_reason"] for v in versions} == {"", "replaced"}
    assert [v for v in versions if v["is_current"]][0]["file"]["id"] == body["execution_file"]["id"]
    assert StoredFile.objects.get(id=old_file).deleted_at is None  # never deleted

    out = api_client.post(f"{API}{rid}/execution-receipt/delete/", {}, format="json", **h["rc_acc"])
    assert out.status_code == 200, out.content
    body = out.json()
    assert body["execution_file"] is None
    req = ApprovalRequest.objects.get(id=rid)
    assert req.status == "completed"  # دورة الطلب لا تتغير
    assert {v["end_reason"] for v in body["execution_receipts"]} == {"replaced", "removed"}
    assert AuditLog.objects.filter(action="approval_receipt_removed", target_id=rid).exists()


def test_own_download_does_not_lock_but_other_view_does(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    fid = ApprovalRequest.objects.get(id=rid).execution_file_id

    # رافع الإيصال يحمّله بنفسه: لا يُعد اطلاعًا من طرف آخر
    assert api_client.get(f"/api/v1/attachments/{fid}/", **h["rc_acc"]).status_code == 200
    assert ExecutionReceiptView.objects.count() == 0
    assert api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()["can_edit_receipt"]

    # فتح صفحة الطلب ليس «مشاهدة» للملف
    api_client.get(f"{API}{rid}/", **h["sr_emp"])
    assert api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()["can_edit_receipt"]

    # مشارك آخر يفتح/يحمّل الإيصال: يُقفل ويُسجَّل اسمه ووقته
    assert api_client.get(f"/api/v1/attachments/{fid}/", **h["sr_emp"]).status_code == 200
    view = ExecutionReceiptView.objects.get()
    assert view.viewer_id == s["emp"].id
    body = api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()
    assert not body["can_edit_receipt"] and body["receipt_lock_reason"] == "viewed"
    assert body["can_request_receipt_correction"]
    versions = {v["file"]["id"]: v for v in body["execution_receipts"]}
    assert versions[str(fid)]["views"][0]["viewer"]["id"] == str(s["emp"].id)

    assert api_client.post(f"{API}{rid}/execution-receipt/delete/", {}, format="json", **h["rc_acc"]).status_code == 409
    assert _replace(api_client, h["rc_acc"], rid).status_code == 409


def test_auditor_timeline_message_locks_but_only_after_upload(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    receipt = ExecutionReceipt.objects.get(request_id=rid)
    # تعليق «قبل» الرفع (وقت الإيصال في المستقبل): لا يقفل
    receipt.created_at = timezone.now() + timedelta(hours=1)
    receipt.save(update_fields=["created_at"])
    assert api_client.post(f"{API}{rid}/comment/", {"text": "سأراجع لاحقًا"}, format="json",
                           **h["rc_aud"]).status_code == 201
    assert api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()["can_edit_receipt"]
    # تعليق «بعد» الرفع: أي حدث من المدقق يقفل التعديل المباشر
    receipt.created_at = timezone.now() - timedelta(minutes=5)
    receipt.save(update_fields=["created_at"])
    assert api_client.post(f"{API}{rid}/comment/", {"text": "الإيصال يحتاج تصحيحًا"}, format="json",
                           **h["rc_aud"]).status_code == 201
    body = api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()
    assert body["receipt_lock_reason"] == "auditor_message" and not body["can_edit_receipt"]
    assert body["can_request_receipt_correction"]
    assert _replace(api_client, h["rc_acc"], rid).status_code == 409


def test_auditor_mail_reply_in_the_request_thread_locks(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    req = ApprovalRequest.objects.get(id=rid)
    rep = api_client.post(f"{CORR_API}{req.correspondence_id}/reply/", {
        "client_ref": str(uuid.uuid4()), "subject": "ملاحظة", "body": "الإيصال غير واضح",
    }, format="json", **h["rc_aud"])
    assert rep.status_code == 201, rep.content
    body = api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()
    assert body["receipt_lock_reason"] == "auditor_message" and not body["can_edit_receipt"]


def test_correction_request_and_auditor_approval(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    old_file = ApprovalRequest.objects.get(id=rid).execution_file_id
    before = ApprovalRequest.objects.get(id=rid)
    api_client.get(f"/api/v1/attachments/{old_file}/", **h["sr_emp"])  # lock

    ask = api_client.post(f"{API}{rid}/receipt-corrections/", {
        "reason": "أرفقت إيصالًا خاطئًا — هذا الصحيح",
        "file": SimpleUploadedFile("correct.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["rc_acc"])
    assert ask.status_code == 201, ask.content
    body = ask.json()
    pending = body["pending_receipt_correction"]
    assert pending["status"] == "pending" and pending["reason"] == "أرفقت إيصالًا خاطئًا — هذا الصحيح"
    assert not body["can_request_receipt_correction"] and not body["can_edit_receipt"]
    assert Notification.objects.filter(user=s["aud"], kind="approval_receipt_correction_requested", ref_id=rid).exists()
    assert Notification.objects.filter(user=s["ex"], kind="approval_receipt_correction_requested", ref_id=rid).exists()
    # ملف واحد معلّق لكل طلب
    assert api_client.post(f"{API}{rid}/receipt-corrections/", {
        "reason": "آخر", "file": SimpleUploadedFile("z.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["rc_acc"]).status_code == 409

    cid = pending["id"]
    ok = api_client.post(f"{API}{rid}/receipt-corrections/{cid}/approve/", {}, format="json", **h["rc_aud"])
    assert ok.status_code == 200, ok.content
    body = ok.json()
    assert body["execution_file"]["id"] == pending["new_file"]["id"]
    after = ApprovalRequest.objects.get(id=rid)
    assert after.status == "completed" and after.completed_at == before.completed_at
    assert after.audit_state == before.audit_state and after.auditor_id == before.auditor_id
    assert after.execution_file_id != old_file
    assert {v["end_reason"] for v in body["execution_receipts"]} == {"", "corrected"}
    assert StoredFile.objects.get(id=old_file).deleted_at is None
    assert AuditLog.objects.filter(action="approval_receipt_correction_approved", target_id=rid).exists()
    assert Notification.objects.filter(user=s["acc"], kind="approval_receipt_correction_approved", ref_id=rid).exists()
    # قرار ثانٍ بعد الحسم مرفوض
    assert api_client.post(f"{API}{rid}/receipt-corrections/{cid}/reject/", {"note": "x"},
                           format="json", **h["rc_aud"]).status_code == 409
    assert api_client.post(f"{API}{rid}/receipt-corrections/{cid}/approve/", {},
                           format="json", **h["sr_exec"]).status_code == 409
    # مقدّم الطلب ليس من المراجعين
    assert api_client.post(f"{API}{rid}/receipt-corrections/{cid}/approve/", {},
                           format="json", **h["sr_emp"]).status_code == 409


def test_executive_rejects_independently_and_old_stays_active(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    old_file = ApprovalRequest.objects.get(id=rid).execution_file_id
    api_client.get(f"/api/v1/attachments/{old_file}/", **h["sr_emp"])
    ask = api_client.post(f"{API}{rid}/receipt-corrections/", {
        "reason": "صورة غير واضحة",
        "file": SimpleUploadedFile("b.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["rc_acc"])
    cid = ask.json()["pending_receipt_correction"]["id"]
    # الرفض بلا سبب مرفوض
    assert api_client.post(f"{API}{rid}/receipt-corrections/{cid}/reject/", {}, format="json",
                           **h["sr_exec"]).status_code == 400
    # المدير التنفيذي يرفض مستقلًا
    no = api_client.post(f"{API}{rid}/receipt-corrections/{cid}/reject/", {"note": "المبلغ لا يطابق"},
                         format="json", **h["sr_exec"])
    assert no.status_code == 200, no.content
    body = no.json()
    assert ApprovalRequest.objects.get(id=rid).execution_file_id == old_file
    corr = [c for c in body["receipt_corrections"] if c["id"] == cid][0]
    assert corr["status"] == "rejected" and corr["decision_note"] == "المبلغ لا يطابق"
    assert corr["decided_by"]["id"] == str(s["ex"].id)
    assert body["pending_receipt_correction"] is None
    assert Notification.objects.filter(user=s["acc"], kind="approval_receipt_correction_rejected", ref_id=rid).exists()
    # محاولة المدقق بعد الحسم مرفوضة
    assert api_client.post(f"{API}{rid}/receipt-corrections/{cid}/approve/", {}, format="json",
                           **h["rc_aud"]).status_code == 409
    # بعد الرفض يعود التعديل المباشر؟ لا — القفل باقٍ؛ يمكن طلب تصحيح جديد
    body = api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()
    assert not body["can_edit_receipt"] and body["can_request_receipt_correction"]


def test_correction_refused_while_unlocked_and_permissions(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    body = api_client.get(f"{API}{rid}/", **h["rc_acc"]).json()
    assert body["can_edit_receipt"] and not body["can_request_receipt_correction"]
    assert api_client.post(f"{API}{rid}/receipt-corrections/", {
        "reason": "بدون داعٍ", "file": SimpleUploadedFile("c.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["rc_acc"]).status_code == 409
    # ليس الرافع: لا تعديل مباشر ولا طلب تصحيح
    assert api_client.post(f"{API}{rid}/execution-receipt/delete/", {}, format="json", **h["sr_emp"]).status_code == 403
    assert api_client.post(f"{API}{rid}/receipt-corrections/", {
        "reason": "x", "file": SimpleUploadedFile("d.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["sr_emp"]).status_code == 403
    # غير المشارك في الطلب 403 من البوابة نفسها
    assert api_client.post(f"{API}{rid}/execution-receipt/delete/", {}, format="json", **h["sr_out"]).status_code == 403


def test_validation_required_fields(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    fid = ApprovalRequest.objects.get(id=rid).execution_file_id
    api_client.get(f"/api/v1/attachments/{fid}/", **h["sr_emp"])
    # السبب إلزامي
    assert api_client.post(f"{API}{rid}/receipt-corrections/", {
        "file": SimpleUploadedFile("e.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["rc_acc"]).status_code == 400
    # الملف إلزامي
    assert api_client.post(f"{API}{rid}/receipt-corrections/", {
        "reason": "بدون ملف"}, format="multipart", **h["rc_acc"]).status_code == 400
    # استبدال مباشر بلا ملف مرفوض
    assert api_client.post(f"{API}{rid}/execution-receipt/replace/", {}, format="multipart",
                           **h["rc_acc"]).status_code == 400


def test_audit_resend_keeps_receipt_versions_in_history(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    old_file = ApprovalRequest.objects.get(id=rid).execution_file_id
    flagged = api_client.post(f"{API}{rid}/audit/", {"result": "flagged", "note": "الإيصال ناقص"}, format="json", **h["rc_aud"])
    assert flagged.status_code == 200
    back = api_client.post(f"{API}{rid}/audit-resend/", {
        "note": "أرفقت الإيصال كاملًا",
        "file": SimpleUploadedFile("full.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["rc_acc"])
    assert back.status_code == 200, back.content
    body = back.json()
    reasons = {v["end_reason"] for v in body["execution_receipts"]}
    assert reasons == {"", "audit_resend"}
    assert StoredFile.objects.get(id=old_file).deleted_at is None
    assert ExecutionReceiptCorrection.objects.count() == 0
