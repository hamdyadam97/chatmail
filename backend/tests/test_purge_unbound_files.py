"""Nightly cleanup of uploaded files nothing uses (apps.correspondence.cleanup)."""
from datetime import timedelta

import pytest
from django.core.management import CommandError, call_command
from django.utils import timezone

from apps.audit.models import AuditLog
from apps.correspondence import cleanup
from apps.correspondence.models import Correspondence, StoredFile
from apps.correspondence.services import blob_storage

from .correspondence_utils import _blob_root, compose, office, upload  # noqa: F401  (fixtures)

pytestmark = pytest.mark.django_db


def _old(*ids, days=8):
    StoredFile.objects.filter(id__in=ids).update(uploaded_at=timezone.now() - timedelta(days=days))


def _files(api_client, o, n):
    ids = []
    for i in range(n):
        r = upload(api_client, o["h_s"], data=f"%PDF-1.7 file {i}".encode(), name=f"f{i}.pdf")
        assert r.status_code == 201, r.content
        ids.append(r.json()["id"])
    return ids


def test_only_old_files_nothing_uses_go(api_client, office):
    o = office
    unused, fresh, drafted, sent = _files(api_client, o, 4)
    d = compose(api_client, o["h_s"], [o["r1"]], attachment_ids=[drafted], send=False)
    assert d.status_code == 201, d.content
    s = compose(api_client, o["h_s"], [o["r1"]], attachment_ids=[sent])
    assert s.status_code == 201, s.content
    _old(unused, drafted, sent)
    key = StoredFile.objects.get(id=unused).storage_key
    assert blob_storage().exists(key)

    dry = cleanup.purge_unbound_files(dry_run=True)
    assert (dry["files"], dry["deleted"]) == (1, 0)
    assert StoredFile.objects.get(id=unused).deleted_at is None

    out = cleanup.purge_unbound_files()
    assert (out["files"], out["deleted"]) == (1, 1)
    assert StoredFile.objects.get(id=unused).deleted_at is not None
    assert not blob_storage().exists(key)
    for kept in (fresh, drafted, sent):
        assert StoredFile.objects.get(id=kept).deleted_at is None
    row = AuditLog.objects.get(action="stored_files_purged")
    assert row.metadata == {"files": 1, "bytes": out["bytes"], "days": 7}

    # Idempotent: a second night finds nothing.
    assert cleanup.purge_unbound_files()["files"] == 0
    # The uploader can no longer download it.
    assert api_client.get(f"/api/v1/attachments/{fresh}/", **o["h_s"]).status_code == 200
    assert api_client.get(f"/api/v1/attachments/{unused}/", **o["h_s"]).status_code in (403, 404)


def test_every_feature_that_keeps_a_file_is_seen():
    found = {(m._meta.db_table, a) for m, a in cleanup._references()}
    for table, attname in [
        ("encrypted_attachments", "stored_file_id"),
        ("external_attachments", "stored_file_id"),
    ]:
        assert (table, attname) in found
    labels = {f"{m._meta.label}.{a}" for m, a in cleanup._references()}
    for need in ("approvals.ApprovalRequest.signed_file_id", "approvals.ApprovalRequest.source_file_id",
                 "branch_meetings.WkaProof.file_id", "branch_meetings.SupervisoryVisit.minutes_file_id"):
        assert need in labels, need
    # The many-to-many table of an audit answer's files.
    assert any("files" in m._meta.db_table and a == "storedfile_id" for m, a in cleanup._references())


def test_an_unreadable_draft_stops_the_run(api_client, office):
    o = office
    unused, drafted = _files(api_client, o, 2)
    d = compose(api_client, o["h_s"], [o["r1"]], attachment_ids=[drafted], send=False)
    _old(unused, drafted)
    Correspondence.objects.filter(id=d.json()["id"]).update(draft_enc=b"v1-not-a-real-blob")
    with pytest.raises(CommandError):
        call_command("purge_unbound_files")
    assert StoredFile.objects.filter(deleted_at__isnull=False).count() == 0


def test_command(api_client, office, capsys):
    (unused,) = _files(api_client, office, 1)
    _old(unused, days=3)
    call_command("purge_unbound_files")
    assert StoredFile.objects.get(id=unused).deleted_at is None
    call_command("purge_unbound_files", "--days", "2")
    assert StoredFile.objects.get(id=unused).deleted_at is not None
    with pytest.raises(CommandError):
        call_command("purge_unbound_files", "--days", "1")
