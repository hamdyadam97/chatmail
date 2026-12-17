"""Correspondence flow: compose/send, server-side drafts, reply, forward,
folders and content search — content sealed at rest, opened for participants."""
import uuid

import pytest

from apps.audit.models import AuditLog
from apps.correspondence.models import Correspondence, CorrespondenceParticipant
from apps.messaging.models import Conversation, Message

from .correspondence_utils import (  # noqa: F401  (fixtures)
    ATT_URL,
    CONV_URL,
    CORR_URL,
    _blob_root,
    auth,
    compose,
    forward,
    make_employee,
    office,
    prepare_and_send,
    reply,
    upload,
)

pytestmark = pytest.mark.django_db


def _get(api_client, h, corr_id):
    return api_client.get(f"{CORR_URL}{corr_id}/", **h)


def _folder(api_client, h, folder, q=""):
    r = api_client.get(f"{CORR_URL}?folder={folder}&q={q}", **h)
    assert r.status_code == 200, r.content
    return r.json()["results"]


def test_send_seals_content_and_delivers_it_to_recipients(api_client, office):
    sent = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"]],
                            subject="تقرير الموازنة", body="مرفق التقرير السنوي")
    assert sent["status"] == "sent" and sent["reference_number"].startswith("AHL-RYD-")
    assert sent["content"]["subject"] == "تقرير الموازنة"
    stored = bytes(Message.objects.get(conversation_id=sent["thread_id"]).content_enc)
    assert "الموازنة".encode() not in stored and stored.startswith(b"v1")
    row = Correspondence.objects.get(id=sent["id"])
    assert row.draft_enc is None and row.content_message_id
    for h in (office["h_r1"], office["h_r2"]):
        detail = _get(api_client, h, sent["id"]).json()
        assert detail["content"]["body"] == "مرفق التقرير السنوي"
    inbox = _folder(api_client, office["h_r1"], "inbox")
    assert inbox[0]["subject"] == "تقرير الموازنة" and inbox[0]["preview"].startswith("مرفق")
    assert _get(api_client, office["h_o"], sent["id"]).status_code == 403


def test_compose_is_idempotent_on_client_ref(api_client, office):
    ref = uuid.uuid4()
    first = compose(api_client, office["h_s"], [office["r1"]], client_ref=ref)
    again = compose(api_client, office["h_s"], [office["r1"]], client_ref=ref)
    assert first.status_code == 201 and again.status_code == 200
    assert first.json()["id"] == again.json()["id"]
    assert Correspondence.objects.filter(sender=office["s"]).count() == 1


@pytest.mark.parametrize("case", ["self", "unknown", "duplicate"])
def test_send_rejects_bad_recipients(api_client, office, case):
    to, cc = [office["r1"]], []
    if case == "self":
        to = [office["s"]]
    elif case == "duplicate":
        cc = [office["r1"]]
    data = {}
    if case == "unknown":
        data = {"to_user_ids": [str(uuid.uuid4())]}
    r = compose(api_client, office["h_s"], to, cc, **data)
    assert r.status_code == 400


def test_bcc_is_disabled_by_default(api_client, office):
    r = compose(api_client, office["h_s"], [office["r1"]], bcc_user_ids=[str(office["r2"].id)])
    assert r.status_code == 400


def test_send_requires_correspondence_send_permission(api_client, user_factory, branch_a, office):
    user_factory("no_role", membership_unit=branch_a)
    r = compose(api_client, auth(api_client, "no_role"), [office["r1"]])
    assert r.status_code == 403


def test_draft_lives_on_the_server_and_follows_the_user(api_client, office):
    draft = compose(api_client, office["h_s"], [], send=False, subject="مسودة", body="أولى")
    assert draft.status_code == 201, draft.content
    d = draft.json()
    assert d["status"] == "draft" and d["reference_number"] is None
    row = Correspondence.objects.get(id=d["id"])
    assert "مسودة".encode() not in bytes(row.draft_enc)
    # another login of the same user sees and edits it
    other_session = auth(api_client, "c_sender")
    assert [x["id"] for x in _folder(api_client, other_session, "drafts")] == [d["id"]]
    edited = api_client.patch(f"{CORR_URL}{d['id']}/", {
        "to_user_ids": [str(office["r1"].id)], "subject": "مسودة معدلة", "body": "ثانية",
    }, format="json", **other_session)
    assert edited.status_code == 200 and edited.json()["content"]["subject"] == "مسودة معدلة"
    # recipients see nothing until it is sent
    assert _get(api_client, office["h_r1"], d["id"]).status_code == 403
    sent = api_client.post(f"{CORR_URL}{d['id']}/send/", **office["h_s"])
    assert sent.status_code == 200 and sent.json()["status"] == "sent"
    assert _get(api_client, office["h_r1"], d["id"]).json()["content"]["body"] == "ثانية"
    assert _folder(api_client, office["h_s"], "drafts") == []


def test_draft_without_recipient_cannot_be_sent(api_client, office):
    d = compose(api_client, office["h_s"], [], send=False, subject="x").json()
    assert api_client.post(f"{CORR_URL}{d['id']}/send/", **office["h_s"]).status_code == 400


def test_sent_correspondence_is_immutable(api_client, office):
    sent = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    r = api_client.patch(f"{CORR_URL}{sent['id']}/", {"subject": "تعديل"}, format="json", **office["h_s"])
    assert r.status_code == 409
    assert api_client.delete(f"{CORR_URL}{sent['id']}/", **office["h_s"]).status_code == 409


def test_only_sender_edits_or_sends_a_draft(api_client, office):
    d = compose(api_client, office["h_s"], [office["r1"]], send=False).json()
    assert api_client.post(f"{CORR_URL}{d['id']}/send/", **office["h_r1"]).status_code == 403


def test_thread_content_only_enters_through_send(api_client, office):
    sent = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    r = api_client.post(f"{CONV_URL}{sent['thread_id']}/messages/",
                        {"text": "خارج المسار", "client_msg_id": str(uuid.uuid4())}, format="json",
                        **office["h_s"])
    assert r.status_code == 403
    r = api_client.post(f"{CONV_URL}{sent['thread_id']}/members/", {"user_ids": [str(office["o"].id)]},
                        format="json", **office["h_s"])
    assert r.status_code == 403


def test_discard_draft_removes_thread(api_client, office):
    d = compose(api_client, office["h_s"], [office["r1"]], send=False).json()
    assert api_client.delete(f"{CORR_URL}{d['id']}/", **office["h_s"]).status_code == 204
    assert not Correspondence.objects.filter(id=d["id"]).exists()
    assert not Conversation.objects.filter(id=d["thread_id"]).exists()


def test_reference_numbers_are_sequential_per_institute(api_client, office, user_factory, branch_b):
    first = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    second = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    assert int(second["reference_number"][-6:]) == int(first["reference_number"][-6:]) + 1
    make_employee(user_factory, "faw_sender", branch_b)
    other = prepare_and_send(api_client, auth(api_client, "faw_sender"), [office["r1"]])
    assert other["reference_number"].startswith("FAW-") and other["reference_number"].endswith("000001")


def test_reply_stays_in_thread_and_addresses_original_sender(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"]], subject="طلب")
    r = reply(api_client, office["h_r1"], root["id"], subject="رد: طلب", body="تم")
    assert r.status_code == 201, r.content
    rep = r.json()
    assert rep["thread_id"] == root["thread_id"] and rep["reply_to_id"] == root["id"]
    kinds = {(p["user"]["id"], p["kind"]) for p in rep["participants"]}
    assert kinds == {(str(office["s"].id), "to"), (str(office["r2"].id), "cc")}
    detail = _get(api_client, office["h_s"], root["id"]).json()
    bodies = [i["body"] for i in detail["thread_items"]]
    assert bodies == ["نص المراسلة", "تم"]


def test_reply_with_edited_recipients_adds_and_drops_people(api_client, office):
    """Edited To/Cc on a reply: the dropped person gets nothing of it, the
    added one reads this reply only — never the thread's earlier history,
    neither through the correspondence API nor the chat API."""
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"]],
                            subject="طلب", body="سر قديم")
    r = reply(api_client, office["h_r1"], root["id"], body="رد جديد",
              to_user_ids=[str(office["s"].id)], cc_user_ids=[str(office["o"].id)])
    assert r.status_code == 201, r.content
    rep = r.json()
    kinds = {(p["user"]["id"], p["kind"]) for p in rep["participants"]}
    assert kinds == {(str(office["s"].id), "to"), (str(office["o"].id), "cc")}
    # r2 was left out: no access to the reply, its thread view stays as before
    assert _get(api_client, office["h_r2"], rep["id"]).status_code == 403
    assert [i["body"] for i in _get(api_client, office["h_r2"], root["id"]).json()["thread_items"]] == ["سر قديم"]
    # o was added: reads the reply only
    seen = _get(api_client, office["h_o"], rep["id"]).json()
    assert [i["body"] for i in seen["thread_items"]] == ["رد جديد"]
    assert _get(api_client, office["h_o"], root["id"]).status_code == 403
    assert api_client.get(f"{CONV_URL}{root['thread_id']}/messages/", **office["h_o"]).status_code == 403
    # o can answer in the thread in turn (default reply-all = this reply's people)
    again = reply(api_client, office["h_o"], rep["id"], body="شكرًا")
    assert again.status_code == 201, again.content
    # validation as for a new correspondence
    assert reply(api_client, office["h_r1"], root["id"], to_user_ids=[]).status_code == 400
    assert reply(api_client, office["h_r1"], root["id"], to_user_ids=[str(office["r1"].id)]).status_code == 400


def test_reply_can_give_the_added_person_the_earlier_messages(api_client, office):
    """«يرى الرسائل السابقة»: chosen per person; only what the sender reads."""
    ids = {k: str(office[k].id) for k in ("s", "r1", "r2", "o")}
    pdf = upload(api_client, office["h_s"]).json()["id"]
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"]], body="الأصل",
                            attachment_ids=[pdf])
    # a side reply s ↔ r2 that r1 never got
    side = reply(api_client, office["h_s"], root["id"], body="جانبي", to_user_ids=[ids["r2"]], cc_user_ids=[]).json()
    r = reply(api_client, office["h_r1"], root["id"], body="مع الجديد",
              to_user_ids=[ids["s"]], cc_user_ids=[ids["o"]], history_user_ids=[ids["o"]])
    assert r.status_code == 201, r.content
    seen = _get(api_client, office["h_o"], r.json()["id"]).json()["thread_items"]
    assert [i["body"] for i in seen] == ["الأصل", "مع الجديد"]
    assert all(ids["o"] in i["reader_ids"] for i in seen)
    assert [a["id"] for a in seen[0]["attachments"]] == [pdf]
    assert api_client.get(f"{ATT_URL}{pdf}/", **office["h_o"]).status_code == 200
    assert _get(api_client, office["h_o"], side["id"]).status_code == 403
    row = AuditLog.objects.get(action="correspondence_history_shared")
    assert row.metadata == {"people": 1, "items": 1}
    # shown to the others as a CC of the original
    kinds = {(p["user"]["id"], p["kind"]) for p in _get(api_client, office["h_s"], root["id"]).json()["participants"]}
    assert (ids["o"], "cc") in kinds


def test_earlier_messages_only_for_recipients_of_the_reply(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    r = reply(api_client, office["h_r1"], root["id"], to_user_ids=[str(office["s"].id)], cc_user_ids=[],
              history_user_ids=[str(office["o"].id)])
    assert r.status_code == 400 and "history_user_ids" in r.json()
    assert _get(api_client, office["h_o"], root["id"]).status_code == 403
    assert len(_get(api_client, office["h_s"], root["id"]).json()["thread_items"]) == 1


def test_outsider_cannot_reply_and_closed_refuses(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    assert reply(api_client, office["h_o"], root["id"]).status_code == 403
    api_client.post(f"{CORR_URL}{root['id']}/close/", **office["h_s"])
    assert reply(api_client, office["h_r1"], root["id"]).status_code == 400


def test_forward_opens_new_thread_carrying_the_source_content(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]], subject="أصل", body="نص الأصل")
    r = forward(api_client, office["h_r1"], root["id"], [office["o"]], body="للاطلاع")
    assert r.status_code == 201, r.content
    fwd = r.json()
    assert fwd["thread_id"] != root["thread_id"] and fwd["is_forward"]
    seen = _get(api_client, office["h_o"], fwd["id"]).json()
    assert seen["content"]["forwarded"]["body"] == "نص الأصل"
    assert seen["content"]["forwarded"]["reference_number"] == root["reference_number"]
    assert seen["forwarded_from_reference"] == root["reference_number"]
    assert _get(api_client, office["h_o"], root["id"]).status_code == 403
    assert forward(api_client, office["h_o"], root["id"], [office["r2"]]).status_code == 403


def test_formatting_marks_travel_with_the_body_and_are_validated(api_client, office):
    from apps.correspondence import richtext

    body = "مهم: سلّم التقرير اليوم 😀 <b>"
    marks = [{"s": 0, "e": 3, "t": "red"}, {"s": 0, "e": 3, "t": "b"}, {"s": 5, "e": 99, "t": "hl"}]
    sent = prepare_and_send(api_client, office["h_s"], [office["r1"]], body=body, marks=marks)
    seen = _get(api_client, office["h_r1"], sent["id"]).json()
    assert seen["content"]["body"] == body  # plain text untouched (preview, search)
    end = richtext.utf16_len(body)
    assert seen["content"]["marks"] == [{"s": 0, "e": 3, "t": "b"}, {"s": 0, "e": 3, "t": "red"},
                                        {"s": 5, "e": end, "t": "hl"}]
    assert seen["thread_items"][0]["marks"] == seen["content"]["marks"]
    # The forward keeps the source formatting; a reply has its own.
    fwd = forward(api_client, office["h_r1"], sent["id"], [office["o"]]).json()
    assert _get(api_client, office["h_o"], fwd["id"]).json()["content"]["forwarded"]["marks"]
    r = reply(api_client, office["h_r1"], sent["id"], body="تم", marks=[{"s": 0, "e": 2, "t": "green"}])
    assert r.status_code == 201 and r.json()["content"]["marks"] == [{"s": 0, "e": 2, "t": "green"}]
    # Unknown kinds or non-integers are refused — no HTML or CSS ever comes from the client.
    for bad in ([{"s": 0, "e": 2, "t": "style"}], [{"s": "0", "e": 2, "t": "b"}], ["x"]):
        assert compose(api_client, office["h_s"], [office["r1"]], marks=bad).status_code == 400
    # E-mail HTML escapes the text and styles only the marked ranges.
    html = richtext.to_html(body, seen["content"]["marks"])
    assert "&lt;b&gt;" in html and "<b>" not in html and "color:#DC2626" in html


def test_folder_flags_are_per_user(api_client, office):
    sent = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"]])
    api_client.post(f"{CORR_URL}{sent['id']}/flags/", {"archived": True}, format="json", **office["h_r1"])
    assert _folder(api_client, office["h_r1"], "inbox") == []
    assert len(_folder(api_client, office["h_r1"], "archived")) == 1
    assert len(_folder(api_client, office["h_r2"], "inbox")) == 1


def test_pending_replies_clear_on_no_reply_later_answer_or_closed_thread(api_client, office):
    def pending(h):
        return {x["id"] for x in _folder(api_client, h, "pending_replies")}

    # «لا تحتاج رد»: the recipient's own choice, the message stays in the inbox
    thanks = prepare_and_send(api_client, office["h_s"], [office["r1"]], subject="شكرًا")
    assert thanks["id"] in pending(office["h_r1"])
    r = api_client.post(f"{CORR_URL}{thanks['id']}/flags/", {"no_reply": True}, format="json", **office["h_r1"])
    assert r.status_code == 200 and r.json()["no_reply"] is True
    assert thanks["id"] not in pending(office["h_r1"])
    assert thanks["id"] in {x["id"] for x in _folder(api_client, office["h_r1"], "inbox")}
    assert _get(api_client, office["h_r1"], thanks["id"]).json()["no_reply"] is True
    api_client.post(f"{CORR_URL}{thanks['id']}/flags/", {"no_reply": False}, format="json", **office["h_r1"])
    assert thanks["id"] in pending(office["h_r1"])
    # the sender has nothing to dismiss
    r = api_client.post(f"{CORR_URL}{thanks['id']}/flags/", {"no_reply": True}, format="json", **office["h_s"])
    assert r.status_code == 400

    # answering a later message of the same thread answers the earlier ones too
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]], subject="طلب")
    follow = reply(api_client, office["h_s"], root["id"], body="تذكير").json()
    assert {root["id"], follow["id"]} <= pending(office["h_r1"])
    assert reply(api_client, office["h_r1"], follow["id"], body="تم").status_code == 201
    assert not {root["id"], follow["id"]} & pending(office["h_r1"])

    # the sender closing any message of the thread ends the wait for all of it
    other = prepare_and_send(api_client, office["h_s"], [office["r1"]], subject="معاملة")
    nudge = reply(api_client, office["h_s"], other["id"], body="؟").json()
    assert api_client.post(f"{CORR_URL}{nudge['id']}/close/", **office["h_s"]).status_code == 200
    assert not {other["id"], nudge["id"]} & pending(office["h_r1"])


def test_search_matches_content_reference_and_arabic_variants(api_client, office):
    prepare_and_send(api_client, office["h_s"], [office["r1"]], subject="الموازنة السنوية", body="إعداد الميزانية")
    other = prepare_and_send(api_client, office["h_s"], [office["r1"]], subject="إجازة", body="طلب")
    assert [x["subject"] for x in _folder(api_client, office["h_r1"], "inbox", "موازنه")] == ["الموازنة السنوية"]
    assert [x["subject"] for x in _folder(api_client, office["h_r1"], "inbox", "اعداد الميزانيه")] == [
        "الموازنة السنوية"]
    assert [x["id"] for x in _folder(api_client, office["h_r1"], "inbox", other["reference_number"])] == [other["id"]]
    assert _folder(api_client, office["h_o"], "inbox", "الموازنة") == []


def test_unknown_folder_is_rejected(api_client, office):
    assert api_client.get(f"{CORR_URL}?folder=nope", **office["h_s"]).status_code == 400


def test_thread_items_carry_my_unread_flag_only(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]], [office["r2"]])
    items = _get(api_client, office["h_r1"], root["id"]).json()["thread_items"]
    assert [i["unread"] for i in items] == [True]
    api_client.post(f"{CORR_URL}{root['id']}/read/", **office["h_r1"])
    assert [i["unread"] for i in _get(api_client, office["h_r1"], root["id"]).json()["thread_items"]] == [False]
    assert CorrespondenceParticipant.objects.get(correspondence_id=root["id"], user=office["r2"]).read_at is None


def test_list_rows_carry_whole_conversation_stats(api_client, office):
    root = prepare_and_send(api_client, office["h_s"], [office["r1"]])
    reply(api_client, office["h_r1"], root["id"])
    [row] = [r for r in _folder(api_client, office["h_s"], "sent") if r["id"] == root["id"]]
    assert row["thread_count"] == 2
