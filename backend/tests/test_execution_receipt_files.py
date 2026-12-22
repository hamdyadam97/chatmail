"""Several files for the execution receipt (user decision 2026-12-22: «أكتر من
فاتورة في التنفيذ»): one file stays as it is; several are joined, in the order
chosen, into one PDF — so versions, direct edit, correction and audit work
unchanged. Same for «إعادة للتدقيق», «استبدال» and «طلب تصحيح»."""
import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from pypdf import PdfReader

from apps.approvals import services
from apps.approvals.models import ApprovalRequest, ExecutionReceipt, ExecutionReceiptCorrection
from apps.audit.models import AuditLog
from apps.correspondence.services import file_meta, read_blob

from .test_execution_receipt import _executed, setup  # noqa: F401 (fixture)
from .test_signed_requests import API, _scan, org  # noqa: F401 (fixture)

pytestmark = pytest.mark.django_db


def _pdf(pages: int) -> bytes:
    from fpdf import FPDF

    pdf = FPDF()
    for _ in range(pages):
        pdf.add_page()
    return bytes(pdf.output())


def _wide_photo() -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", (1600, 900), "gray").save(out, "PNG")
    return out.getvalue()


def _filed(api_client, s):
    r = api_client.post(f"{API}file-request/", {
        "workflow_id": s["wf"]["id"], "title": "صرف", "note": "", "presigned_by": str(s["ex"].id),
        "file": SimpleUploadedFile("a.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **s["h"]["sr_emp"])
    assert r.status_code == 201, r.content
    return r.json()["id"]


def _pages(stored) -> int:
    return len(PdfReader(io.BytesIO(read_blob(stored))).pages)


def test_several_invoices_become_one_receipt(api_client, setup):
    s, h = setup, setup["h"]
    rid = _filed(api_client, s)
    files = [
        SimpleUploadedFile("فاتورة 1.pdf", _pdf(2), content_type="application/pdf"),
        SimpleUploadedFile("فاتورة 2.jpg", _scan(), content_type="image/jpeg"),
        SimpleUploadedFile("تحويل.png", _wide_photo(), content_type="image/png"),
    ]
    r = api_client.post(f"{API}{rid}/execute/", {"note": "", "file": files}, format="multipart", **h["rc_acc"])
    assert r.status_code == 200, r.content
    req = ApprovalRequest.objects.get(id=rid)
    assert req.status == "completed"
    meta = file_meta(req.execution_file)
    assert meta["mime"] == "application/pdf" and meta["name"] == "إيصالات التنفيذ (3 ملفات).pdf"
    reader = PdfReader(io.BytesIO(read_blob(req.execution_file)))
    assert len(reader.pages) == 4  # 2 + 1 + 1
    wide = reader.pages[3]
    assert float(wide.mediabox.width) > float(wide.mediabox.height)  # the wide photo on a landscape page
    assert ExecutionReceipt.objects.filter(request_id=rid, superseded_at__isnull=True).count() == 1
    log = AuditLog.objects.get(action="approval_executed", target_id=rid)
    assert log.metadata["files"] == 3 and "فاتورة" not in str(log.metadata)


def test_one_file_is_kept_as_it_is(api_client, setup):
    rid = _executed(api_client, setup)
    meta = file_meta(ApprovalRequest.objects.get(id=rid).execution_file)
    assert meta["name"] == "receipt.jpg" and meta["mime"] == "image/jpeg"


def test_a_bad_file_names_itself_and_limits(api_client, setup):
    s, h = setup, setup["h"]
    rid = _filed(api_client, s)
    bad = [SimpleUploadedFile("ok.jpg", _scan(), content_type="image/jpeg"),
           SimpleUploadedFile("جدول.xlsx", b"PK\x03\x04 not a receipt", content_type="application/octet-stream")]
    r = api_client.post(f"{API}{rid}/execute/", {"file": bad}, format="multipart", **h["rc_acc"])
    assert r.status_code == 400 and "جدول.xlsx" in str(r.json())
    broken = [SimpleUploadedFile("ok.jpg", _scan(), content_type="image/jpeg"),
              SimpleUploadedFile("مكسور.pdf", b"%PDF-1.4 garbage", content_type="application/pdf")]
    r = api_client.post(f"{API}{rid}/execute/", {"file": broken}, format="multipart", **h["rc_acc"])
    assert r.status_code == 400 and "مكسور.pdf" in str(r.json())
    many = [SimpleUploadedFile(f"{i}.jpg", _scan(), content_type="image/jpeg") for i in range(11)]
    assert api_client.post(f"{API}{rid}/execute/", {"file": many}, format="multipart", **h["rc_acc"]).status_code == 400
    assert ApprovalRequest.objects.get(id=rid).status == "approved"  # nothing happened


def test_replace_resend_and_correction_take_several(api_client, setup):
    s, h = setup, setup["h"]
    rid = _executed(api_client, s)
    two = lambda: [SimpleUploadedFile("x.pdf", _pdf(1), content_type="application/pdf"),  # noqa: E731
                   SimpleUploadedFile("y.jpg", _scan(), content_type="image/jpeg")]
    r = api_client.post(f"{API}{rid}/execution-receipt/replace/", {"files": two()}, format="multipart", **h["rc_acc"])
    assert r.status_code == 200, r.content
    req = ApprovalRequest.objects.get(id=rid)
    assert _pages(req.execution_file) == 2
    # Locked once the auditor writes: a correction with two files.
    services._record(req, "comment", s["aud"], 1, note="راجعت")
    r = api_client.post(f"{API}{rid}/receipt-corrections/", {"reason": "ناقص فاتورة", "file": two()},
                        format="multipart", **h["rc_acc"])
    assert r.status_code == 201, r.content
    corr = ExecutionReceiptCorrection.objects.get(request_id=rid, status="pending")
    assert _pages(corr.new_file) == 2
