"""«مسودة الرد» (2027-01-02): the reply being written is saved as the employee types,
sealed, theirs alone, restored when they open the item again, and gone once the reply
is sent or discarded. Nothing of it touches the thread before sending."""
import pytest

from apps.correspondence.models import ReplyDraft
from apps.messaging.models import ConversationMember

from .correspondence_utils import (  # noqa: F401  (fixtures)
    CORR_URL,
    _blob_root,
    auth,
    make_employee,
    office,
    prepare_and_send,
    reply,
    upload,
)

pytestmark = pytest.mark.django_db


def _url(corr_id):
    return f"{CORR_URL}{corr_id}/reply-draft/"


def test_the_reply_draft_is_saved_restored_and_gone_after_sending(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"]], subject="طلب")
    url = _url(root["id"])
    assert api_client.get(url, **office["h_r1"]).json() == {"draft": None}
    assert api_client.get(f"{CORR_URL}{root['id']}/", **office["h_r1"]).json()["reply_draft"] is False

    att = upload(api_client, office["h_r1"]).json()["id"]
    body = {
        "subject": "رد: طلب", "body": "نص سري للرد", "marks": [{"s": 0, "e": 2, "t": "b"}],
        "to_user_ids": [str(office["s"].id)], "cc_user_ids": [str(office["o"].id)],
        "history_user_ids": [str(office["o"].id)], "priority": "high", "attachment_ids": [att],
    }
    r = api_client.put(url, body, format="json", **office["h_r1"])
    assert r.status_code == 200, r.content
    draft = r.json()["draft"]
    assert draft["body"] == "نص سري للرد" and draft["priority"] == "high"
    assert draft["cc_user_ids"] == [str(office["o"].id)] and draft["attachments"][0]["id"] == att

    # Sealed at rest; the outsider named in it has not joined the thread.
    row = ReplyDraft.objects.get()
    assert "نص سري".encode() not in bytes(row.content_enc)
    assert not ConversationMember.objects.filter(user=office["o"], conversation_id=root["thread_id"]).exists()

    # Restored (the item says it has one); another participant sees nothing of it.
    assert api_client.get(f"{CORR_URL}{root['id']}/", **office["h_r1"]).json()["reply_draft"] is True
    assert api_client.get(url, **office["h_r1"]).json()["draft"]["body"] == "نص سري للرد"
    assert api_client.get(url, **office["h_r2"]).json() == {"draft": None}
    assert api_client.get(f"{CORR_URL}{root['id']}/", **office["h_r2"]).json()["reply_draft"] is False

    # Saving again updates the same one.
    api_client.put(url, {**body, "body": "نص بعد التعديل"}, format="json", **office["h_r1"])
    assert ReplyDraft.objects.count() == 1

    # The reply goes out: its draft is done.
    assert reply(api_client, office["h_r1"], root["id"], body="نص بعد التعديل").status_code == 201
    assert not ReplyDraft.objects.exists()


def test_only_a_reader_and_only_own_files(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    url = _url(root["id"])
    assert api_client.get(url, **office["h_o"]).status_code in (403, 404)
    assert api_client.put(url, {"body": "x"}, format="json", **office["h_o"]).status_code in (403, 404)
    others = upload(api_client, office["h_o"]).json()["id"]
    r = api_client.put(url, {"body": "x", "attachment_ids": [others]}, format="json", **office["h_r1"])
    assert r.status_code == 403
    assert api_client.put(url, {"body": "x", "priority": "nope"}, format="json", **office["h_r1"]).status_code == 400


def test_discard(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    url = _url(root["id"])
    api_client.put(url, {"body": "مسودة"}, format="json", **office["h_r1"])
    assert api_client.delete(url, **office["h_r1"]).status_code == 204
    assert api_client.get(url, **office["h_r1"]).json() == {"draft": None}
