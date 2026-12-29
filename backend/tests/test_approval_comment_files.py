"""Files on a request's comments and replies (user decision 2026-12-29): up to
5 per comment, a file alone is a comment, sealed like any upload, downloaded
by whoever reads the request — and kept when the uploader's account is deleted."""
import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.audit.models import AuditLog
from apps.correspondence.models import StoredFile
from apps.notifications.models import Notification

from .correspondence_utils import _blob_root  # noqa: F401  (fixture)
from .test_signed_requests import _file, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db
API = "/api/v1/approvals/"


def test_comment_files_for_the_request_readers_only(api_client, org):
    h = org["h"]
    rid = _file(api_client, org).json()["id"]
    url = f"{API}{rid}/comment/"
    # A file alone (two from the web) is a comment; the approvers are told.
    r = api_client.post(url, {"files": [SimpleUploadedFile("عرض السعر.pdf", b"%PDF-1.4 x", content_type="application/pdf"),
                                        SimpleUploadedFile("صورة.png", b"\x89PNG data", content_type="image/png")]},
                        format="multipart", **h["sr_emp"])
    assert r.status_code == 201, r.content
    mine = [e for e in r.json()["events"] if e["kind"] == "comment"][-1]
    assert mine["note"] == "" and sorted(f["name"] for f in mine["files"]) == ["صورة.png", "عرض السعر.pdf"]
    assert Notification.objects.filter(user=org["bm"], kind="approval_comment").count() == 1

    # A reply with text and one file from the app (`file`).
    r = api_client.post(url, {"text": "ده الناقص؟", "reply_to": mine["id"],
                              "file": SimpleUploadedFile("نموذج.docx", b"PK data", content_type="application/msword")},
                        format="multipart", **h["sr_bm"])
    assert r.status_code == 201, r.content
    reply = [e for e in r.json()["events"] if e["kind"] == "comment"][-1]
    assert reply["reply_to"] == mine["id"] and [f["name"] for f in reply["files"]] == ["نموذج.docx"]

    # Downloads: the request's readers; not an outsider.
    fid = mine["files"][0]["id"]
    for who in ("sr_emp", "sr_bm", "sr_exec"):
        assert api_client.get(f"/api/v1/attachments/{fid}/", **h[who]).status_code == 200, who
    assert api_client.get(f"/api/v1/attachments/{fid}/", **h["sr_out"]).status_code == 403

    # Sealed name; too many files or nothing at all refused; plain JSON comments still work.
    stored = StoredFile.objects.get(id=fid)
    assert "السعر".encode() not in bytes(stored.meta_enc) and "صورة".encode() not in bytes(stored.meta_enc)
    six = [SimpleUploadedFile(f"{i}.txt", b"x") for i in range(6)]
    assert api_client.post(url, {"files": six}, format="multipart", **h["sr_emp"]).status_code == 400
    assert api_client.post(url, {"text": ""}, format="multipart", **h["sr_emp"]).status_code == 400
    assert api_client.post(url, {"text": "تمام"}, format="json", **h["sr_emp"]).status_code == 201
    assert list(AuditLog.objects.filter(action="approval_commented").values_list("metadata", flat=True)) == [
        {"reply": False, "files": 2}, {"reply": True, "files": 1}, {"reply": False, "files": 0}]

    # Deleting the uploader's account keeps the files with the request.
    from apps.accounts.deletion import purge

    purge(org["emp"])
    assert StoredFile.objects.filter(id=fid, deleted_at__isnull=True).exists()
