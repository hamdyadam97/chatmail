"""Announcement files (user decision 2026-12-13): the letter as PDF (or any
file) goes with the announcement, sealed like mail attachments; only who may
read the announcement downloads it, and the acknowledgement covers it."""
import pytest

from apps.accounts.deletion import purge
from apps.announcements.models import Announcement
from apps.correspondence.models import StoredFile

from .correspondence_utils import _blob_root, upload  # noqa: F401  (autouse blob dir)
from .test_announcements import ANN_URL, ack, org, prepare, published  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


def _dl(client, headers, fid):
    return client.get(f"/api/v1/attachments/{fid}/", **headers)


def test_letter_pdf_goes_with_the_announcement(api_client, org):  # noqa: F811
    up = upload(api_client, org["h_pub"], b"%PDF-1.7 letter", "خطاب.pdf")
    assert up.status_code == 201, up.content
    fid = up.json()["id"]
    # Someone else's upload cannot be attached.
    other = upload(api_client, org["h_e1"], b"%PDF-1.7 x", "x.pdf").json()["id"]
    assert prepare(api_client, org["h_pub"], "branch", org["branch_a"].id, attachment_ids=[other]).status_code == 403

    ann = published(api_client, org, body="", attachment_ids=[fid])
    assert [f["name"] for f in ann["attachments"]] == ["خطاب.pdf"]
    a = Announcement.objects.get(id=ann["id"])
    assert a.content_message.attachments.count() == 1

    # Recipients see and download it; outsiders cannot.
    seen = api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_e1"]).json()
    assert seen["attachments"][0]["id"] == fid and seen["content"]["attachments"] == [fid]
    assert _dl(api_client, org["h_e1"], fid).status_code == 200
    assert _dl(api_client, org["h_pub"], fid).status_code == 200
    assert _dl(api_client, org["h_other"], fid).status_code == 403
    assert ack(api_client, org["h_e1"], ann).status_code == 200

    # Withdrawn: recipients lose the file with the content; the publisher keeps it.
    assert api_client.post(f"{ANN_URL}{ann['id']}/withdraw/", **org["h_pub"]).status_code == 200
    assert api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_e1"]).json()["attachments"] == []
    assert _dl(api_client, org["h_e1"], fid).status_code == 403
    assert _dl(api_client, org["h_pub"], fid).status_code == 200


def test_files_survive_the_uploaders_purge(api_client, org):  # noqa: F811
    fid = upload(api_client, org["h_pub"], b"%PDF-1.7 letter", "خطاب.pdf").json()["id"]
    published(api_client, org, attachment_ids=[fid])
    purge(org["pub"])
    assert StoredFile.objects.get(id=fid).deleted_at is None
