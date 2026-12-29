"""External mail: addressing, inbound ingestion (sealed with the server key,
nothing readable stored), Postfix exit codes, outbound via Brevo (mocked),
and the per-employee mailbox settings gate."""
import io
import json
import os
import sys
from email.message import EmailMessage

import pytest
from django.core.management import call_command

from apps.audit.models import AuditLog
from apps.correspondence.models import StoredFile
from apps.correspondence.services import read_blob
from apps.external_mail import services
from apps.external_mail.models import ExternalMailbox, ExternalMessage
from apps.notifications.models import Notification

from .conftest import assign_role, auth_headers, login_and_get_access
from .correspondence_utils import _blob_root  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db
DOMAIN = "m3had-system.cloud"
CANARY = "CANARY-external-7d1e-secret-body"
API = "/api/v1/external-mail/"


@pytest.fixture(autouse=True)
def _mail_settings(settings):
    settings.EXTERNAL_MAIL_DOMAIN = DOMAIN
    settings.BREVO_API_KEY = "test-key"
    settings.BREVO_API_BASE = "https://brevo.test"
    settings.CLAMD_SOCKET = ""


def open_copy(message) -> dict:
    return services.message_content(ExternalMessage.objects.get(id=message.id))


def mail(to="ahmed@" + DOMAIN, subject="عرض أسعار", body=CANARY, html=None, attachment=None, **headers) -> bytes:
    m = EmailMessage()
    m["From"] = "Supplier <sales@example.com>"
    m["To"] = to
    m["Subject"] = subject
    m["Message-ID"] = headers.get("message_id", "<abc123@example.com>")
    if "in_reply_to" in headers:
        m["In-Reply-To"] = headers["in_reply_to"]
    if html is not None:
        m.set_content(html, subtype="html")
    else:
        m.set_content(body)
    if attachment:
        m.add_attachment(attachment, maintype="application", subtype="pdf", filename="offer.pdf")
    return bytes(m)


@pytest.fixture
def ahmed(user_factory):
    return {"user": user_factory("ahmed")}


# --- addresses ------------------------------------------------------------------------------

def test_address_defaults_to_username_and_alias_overrides(ahmed, user_factory):
    assert services.address_for(ahmed["user"]) == f"ahmed@{DOMAIN}"
    assert services.resolve(f"Ahmed@{DOMAIN}") == ahmed["user"]
    assert services.resolve(f"ahmed+orders@{DOMAIN}") == ahmed["user"]  # plus-addressing
    services.set_local_part(ahmed["user"], "a.alotaibi")
    assert services.resolve(f"a.alotaibi@{DOMAIN}") == ahmed["user"]
    with pytest.raises(services.UnknownRecipient):
        services.resolve(f"ahmed@{DOMAIN}")  # the login name is no longer public
    with pytest.raises(services.UnknownRecipient):
        services.resolve("ahmed@other.example")
    other = user_factory("mohamed")
    with pytest.raises(Exception):
        services.set_local_part(other, "a.alotaibi")  # taken


def test_disabled_or_inactive_mailbox_is_unknown(ahmed):
    ExternalMailbox.objects.create(user=ahmed["user"], receiving_enabled=False)
    with pytest.raises(services.UnknownRecipient):
        services.resolve(f"ahmed@{DOMAIN}")
    ExternalMailbox.objects.filter(user=ahmed["user"]).update(receiving_enabled=True)
    ahmed["user"].is_active = False
    ahmed["user"].save()
    with pytest.raises(services.UnknownRecipient):
        services.resolve(f"ahmed@{DOMAIN}")


# --- inbound ---------------------------------------------------------------------------------

def test_ingest_seals_content_and_stores_nothing_readable(ahmed, settings):
    pdf = b"%PDF-1.7 " + CANARY.encode() + os.urandom(64)
    m = services.ingest(mail(attachment=pdf), recipient=f"ahmed@{DOMAIN}")
    assert m.direction == "in" and m.mail_from == "sales@example.com" and m.attachment_count == 1

    content = open_copy(m)
    assert content["subject"] == "عرض أسعار" and CANARY in content["body"]
    assert content["from"]["address"] == "sales@example.com"
    att = {a["name"]: a for a in content["attachments"]}
    assert set(att) == {"offer.pdf", "original.eml"}
    assert read_blob(StoredFile.objects.get(id=att["offer.pdf"]["id"])) == pdf

    # nothing readable at rest: rows and blobs
    rows = repr(list(ExternalMessage.objects.values()))
    assert CANARY not in rows and "عرض أسعار" not in rows
    assert "عرض".encode() not in bytes(ExternalMessage.objects.get(id=m.id).content_enc)
    root = settings.ENCRYPTED_BLOB_ROOT
    for dirpath, _, files in os.walk(root):
        for f in files:
            assert CANARY.encode() not in open(os.path.join(dirpath, f), "rb").read()
    n = Notification.objects.get(user=ahmed["user"], kind="external_mail")
    assert "عرض" not in n.title_generic
    audit = AuditLog.objects.get(action="external_mail_received")
    assert CANARY not in json.dumps(audit.metadata, ensure_ascii=False) and "عرض" not in json.dumps(audit.metadata, ensure_ascii=False)


HOSTILE_HTML = (
    "<html><head><style>p{}</style><script>alert(1)</script></head><body>"
    "<table bgcolor='#0a6ed1'><tr><td style='color:#fff;font-weight:bold;position:fixed;background-image:url(https://t.example/p)'>"
    "مرحبا</td></tr></table>"
    "<p>  </p><p>  </p><p>  </p>"
    "<a href='https://x.example/a' onclick='steal()'>link</a> <a href='javascript:alert(2)'>js</a>"
    "<img src='https://t.example/pixel.gif' onerror='alert(3)'><img src='cid:logo'>"
    "<form action='https://evil.example'><input name=p></form><iframe src='https://evil.example'></iframe>"
    "</body></html>"
)


def test_html_mail_text_and_safe_formatted_view(ahmed, api_client):
    m = services.ingest(mail(html=HOSTILE_HTML), recipient=f"ahmed@{DOMAIN}")
    content = open_copy(m)
    assert "مرحبا" in content["body"] and "link" in content["body"] and content["html_converted"]
    assert "https://x.example/a" not in content["body"] and "alert(1)" not in content["body"]
    assert "\n\n\n" not in content["body"]

    login_and_get_access(api_client, "ahmed")
    html = api_client.get(f"{API}messages/{m.id}/").json()["content"]["html"]
    assert "مرحبا" in html and 'bgcolor="#0a6ed1"' in html and "font-weight:bold" in html.replace(" ", "")
    for bad in ("<script", "alert(", "onclick", "onerror", "javascript:", "position", "url(", "<form", "<input",
                "<iframe", "<style", "cid:"):
        assert bad not in html, bad
    assert 'href="https://x.example/a"' in html and 'target="_blank"' in html and "noreferrer" in html
    assert 'src="https://t.example/pixel.gif"' in html  # held back by the reader until asked


def test_always_show_images_only_for_trusted_verified_senders(ahmed, api_client):
    m = services.ingest(mail(html="<p>x</p>"), recipient=f"ahmed@{DOMAIN}")
    login_and_get_access(api_client, "ahmed")
    assert api_client.get(f"{API}messages/{m.id}/").json()["images_allowed"] is False
    assert api_client.post(f"{API}image-senders/", {"address": "Sales@Example.com", "allow": True}, format="json").status_code == 200
    assert api_client.get(f"{API}messages/{m.id}/").json()["images_allowed"] is False  # sender not verified
    ExternalMessage.objects.filter(id=m.id).update(auth_result="pass")
    assert api_client.get(f"{API}messages/{m.id}/").json()["images_allowed"] is True
    api_client.post(f"{API}image-senders/", {"address": "sales@example.com", "allow": False}, format="json")
    assert api_client.get(f"{API}messages/{m.id}/").json()["images_allowed"] is False
    assert api_client.post(f"{API}image-senders/", {"address": "not-an-address", "allow": True}, format="json").status_code == 400


def test_messages_from_before_the_formatted_view_get_it_from_the_original(ahmed, api_client):
    m = services.ingest(mail(html="<p><b>قديم</b> <a href='https://x.example/a'>link</a></p>"), recipient=f"ahmed@{DOMAIN}")
    old = open_copy(m)
    del old["html"]
    old["body"] = "قديم link [https://x.example/a]"
    services._seal_content(m, old)

    login_and_get_access(api_client, "ahmed")
    html = api_client.get(f"{API}messages/{m.id}/").json()["content"]["html"]
    assert "<b>قديم</b>" in html
    stored = open_copy(m)
    assert "html" in stored and "[https://" not in stored["body"]


def test_unknown_and_too_large(ahmed, user_factory, settings):
    with pytest.raises(services.UnknownRecipient):
        services.ingest(mail(), recipient=f"nobody@{DOMAIN}")
    user_factory("sara")  # a user who never signed in still receives mail
    assert services.ingest(mail(), recipient=f"sara@{DOMAIN}").owner.username == "sara"
    settings.EXTERNAL_MAIL_MAX_BYTES = 100
    with pytest.raises(Exception):
        services.ingest(mail(), recipient=f"ahmed@{DOMAIN}")


def test_authentication_result(ahmed):
    unsigned = services.ingest(mail(), recipient=f"ahmed@{DOMAIN}")
    assert unsigned.auth_result == "none"
    spf = b"Received-SPF: Pass (mailfrom) identity=mailfrom\r\n" + mail(message_id="<x2@example.com>")
    assert services.ingest(spf, recipient=f"ahmed@{DOMAIN}").auth_result == "pass"


def test_postfix_command_exit_codes(ahmed, monkeypatch):
    def run(raw, recipient):
        monkeypatch.setattr(sys, "stdin", type("S", (), {"buffer": io.BytesIO(raw)})())
        with pytest.raises(SystemExit) as exc:
            call_command("ingest_external_mail", "--recipient", recipient)
        return exc.value.code

    assert run(mail(), f"ahmed@{DOMAIN}") == 0
    assert run(mail(), f"ghost@{DOMAIN}") == 67


def test_unexpected_failure_is_retried_and_logs_no_content(ahmed, monkeypatch, capsys):
    """A crash must never become a permanent bounce: one hard bounce makes the
    sender's provider block the address for good (seen 2026-11-11)."""
    def boom(*a, **kw):
        raise RuntimeError(CANARY)

    monkeypatch.setattr(services, "ingest", boom)
    monkeypatch.setattr(sys, "stdin", type("S", (), {"buffer": io.BytesIO(mail())})())
    with pytest.raises(SystemExit) as exc:
        call_command("ingest_external_mail", "--recipient", f"ahmed@{DOMAIN}")
    assert exc.value.code == 75
    err = capsys.readouterr().err
    assert "RuntimeError" in err and "test_external_mail.py" in err and CANARY not in err


def test_recipient_map(ahmed, user_factory, tmp_path):
    user_factory("sara")
    off = user_factory("old")
    ExternalMailbox.objects.create(user=off, receiving_enabled=False)
    out = tmp_path / "recipients"
    call_command("export_mail_recipients", "--output", str(out))
    lines = out.read_text().split()
    assert f"ahmed@{DOMAIN}" in lines and f"sara@{DOMAIN}" in lines and f"old@{DOMAIN}" not in lines


# --- outbound ----------------------------------------------------------------------------------

class FakeResponse:
    def __init__(self, status=201):
        self.status_code = status


def test_send_requires_permission_then_goes_out_as_the_employee(ahmed, monkeypatch, api_client):
    calls = []
    monkeypatch.setattr("requests.post", lambda url, **kw: calls.append((url, kw)) or FakeResponse())
    login_and_get_access(api_client, "ahmed")
    body = {"to": ["client@gmail.com"], "subject": "رد", "body": CANARY}
    # on by default (user decision 2026-11-08); the admin can switch it off per employee
    box = ExternalMailbox.objects.create(user=ahmed["user"], sending_enabled=False, local_part="a.alotaibi")
    assert api_client.post(f"{API}send/", body, format="json").status_code == 403
    box.sending_enabled = True
    box.save()

    inbound = services.ingest(mail(to=f"a.alotaibi@{DOMAIN}"), recipient=f"a.alotaibi@{DOMAIN}")
    r = api_client.post(f"{API}send/", {**body, "reply_to_id": str(inbound.id)}, format="json")
    assert r.status_code == 201, r.content
    url, kw = calls[0]
    assert url == "https://brevo.test/v3/smtp/email" and kw["headers"]["api-key"] == "test-key"
    payload = kw["json"]
    assert payload["sender"]["email"] == f"a.alotaibi@{DOMAIN}" and payload["replyTo"]["email"] == f"a.alotaibi@{DOMAIN}"
    assert payload["headers"]["In-Reply-To"] == "<abc123@example.com>"

    sent = ExternalMessage.objects.get(id=r.json()["id"])
    assert sent.direction == "out" and sent.in_reply_to_id == inbound.id
    assert CANARY in open_copy(sent)["body"]
    assert CANARY not in repr(list(ExternalMessage.objects.values()))


def test_send_rejects_internal_and_failures_leave_no_row(ahmed, monkeypatch, api_client):
    ExternalMailbox.objects.create(user=ahmed["user"], sending_enabled=True)
    login_and_get_access(api_client, "ahmed")
    r = api_client.post(f"{API}send/", {"to": [f"x@{DOMAIN}"], "subject": "s", "body": "b"}, format="json")
    assert r.status_code == 400  # colleagues: use internal E2EE correspondence
    monkeypatch.setattr("requests.post", lambda url, **kw: FakeResponse(400))
    r = api_client.post(f"{API}send/", {"to": ["a@gmail.com"], "subject": "s", "body": "b"}, format="json")
    assert r.status_code == 502 and not ExternalMessage.objects.filter(direction="out").exists()


def test_sent_addresses_are_remembered_with_sealed_names(ahmed, user_factory, monkeypatch, api_client):
    from apps.external_mail.models import ExternalContact

    calls = []
    monkeypatch.setattr("requests.post", lambda url, **kw: calls.append(kw["json"]) or FakeResponse())
    login_and_get_access(api_client, "ahmed")
    r = api_client.post(f"{API}send/", {"to": ["Ahmed.Salah@ArarHni.com"], "cc": ["boss@gmail.com"], "subject": "s",
                                        "body": "b", "names": {"ahmed.salah@ararhni.com": "أحمد\nصلاح <x>"}}, format="json")
    assert r.status_code == 201, r.content
    assert calls[0]["to"] == [{"email": "Ahmed.Salah@ArarHni.com", "name": "أحمد صلاح x"}]  # no header injection
    book = api_client.get(f"{API}contacts/").json()
    assert {c["address"]: c["name"] for c in book} == {"ahmed.salah@ararhni.com": "أحمد صلاح x", "boss@gmail.com": ""}
    assert "أحمد" not in repr(list(ExternalContact.objects.values("address", "name_enc")))  # name sealed

    # next send without a name: the remembered one is used, and the count grows
    api_client.post(f"{API}send/", {"to": ["ahmed.salah@ararhni.com"], "subject": "s2", "body": "b"}, format="json")
    assert calls[1]["to"] == [{"email": "ahmed.salah@ararhni.com", "name": "أحمد صلاح x"}]
    assert ExternalContact.objects.get(address="ahmed.salah@ararhni.com").use_count == 2
    assert "htmlContent" not in calls[1]  # plain text stays plain

    # formatting ranges go out as escaped HTML beside the text
    r = api_client.post(f"{API}send/", {"to": ["boss@gmail.com"], "subject": "s3", "body": "عاجل <x>",
                                        "marks": [{"s": 0, "e": 4, "t": "red"}]}, format="json")
    assert r.status_code == 201
    assert calls[2]["textContent"] == "عاجل <x>" and "color:#DC2626" in calls[2]["htmlContent"]
    assert "&lt;x&gt;" in calls[2]["htmlContent"]

    # private to the owner; forgetting removes it
    user_factory("mallory")
    login_and_get_access(api_client, "mallory")
    assert api_client.get(f"{API}contacts/").json() == []
    assert api_client.delete(f"{API}contacts/?address=boss@gmail.com").status_code == 404
    login_and_get_access(api_client, "ahmed")
    assert api_client.delete(f"{API}contacts/?address=BOSS@gmail.com").status_code == 204
    assert [c["address"] for c in api_client.get(f"{API}contacts/").json()] == ["ahmed.salah@ararhni.com"]


# --- API -----------------------------------------------------------------------------------------

def test_messages_are_private_to_their_owner(ahmed, user_factory, api_client):
    m = services.ingest(mail(), recipient=f"ahmed@{DOMAIN}")
    user_factory("mallory")
    login_and_get_access(api_client, "mallory")
    assert api_client.get(f"{API}messages/").json()["count"] == 0
    assert api_client.get(f"{API}messages/{m.id}/").status_code == 403
    login_and_get_access(api_client, "ahmed")
    detail = api_client.get(f"{API}messages/{m.id}/").json()
    assert detail["content"]["subject"] == "عرض أسعار" and detail["subject"] == "عرض أسعار"
    listing = api_client.get(f"{API}messages/?q=اسعار").json()
    assert [x["id"] for x in listing["results"]] == [str(m.id)]
    me = api_client.get(f"{API}me/").json()
    assert me["address"] == f"ahmed@{DOMAIN}" and me["unread"] == 1 and me["sending_enabled"] is True
    api_client.post(f"{API}messages/{m.id}/read/")
    assert api_client.get(f"{API}me/").json()["unread"] == 0


def test_mailbox_settings_need_manage_users(ahmed, user_factory, api_client, branch_a):
    admin = user_factory("acct_admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    plain = user_factory("plain_user", membership_unit=branch_a)
    url = f"{API}mailboxes/{ahmed['user'].id}/"
    login_and_get_access(api_client, "plain_user")
    assert api_client.patch(url, {"sending_enabled": False}, format="json").status_code == 403
    login_and_get_access(api_client, "acct_admin")
    r = api_client.patch(url, {"sending_enabled": False, "local_part": "A.Alotaibi"}, format="json")
    assert r.status_code == 200 and r.json()["address"] == f"a.alotaibi@{DOMAIN}" and not r.json()["sending_enabled"]
    assert api_client.patch(url, {"local_part": "bad name!"}, format="json").status_code == 400
    assert AuditLog.objects.filter(action="external_mailbox_updated", target_id=ahmed["user"].id).exists()
    del plain


# --- conversations ----------------------------------------------------------------------------

class BrevoResponse(FakeResponse):
    def json(self):
        return {"messageId": "<202611260900.111@smtp-relay.mailin.fr>"}


def test_reply_quoting_brevos_message_id_joins_the_conversation(ahmed, monkeypatch, api_client):
    monkeypatch.setattr("requests.post", lambda url, **kw: BrevoResponse())
    login_and_get_access(api_client, "ahmed")
    r = api_client.post(f"{API}send/", {"to": ["client@gmail.com"], "subject": "عرض السعر", "body": "b"}, format="json")
    sent = ExternalMessage.objects.get(id=r.json()["id"])
    assert sent.thread_id == sent.id and sent.provider_message_id == "<202611260900.111@smtp-relay.mailin.fr>"

    # Gmail answers the id Brevo put on the message, not ours
    reply = services.ingest(mail(subject="Re: عرض السعر", message_id="<r1@gmail.com>",
                                 in_reply_to="<202611260900.111@smtp-relay.mailin.fr>"), recipient=f"ahmed@{DOMAIN}")
    assert reply.in_reply_to_id == sent.id and reply.thread_id == sent.id

    # my answer to the reply stays in it, quoting the whole chain
    calls = []
    monkeypatch.setattr("requests.post", lambda url, **kw: calls.append(kw["json"]) or BrevoResponse())
    r2 = api_client.post(f"{API}send/", {"to": ["sales@example.com"], "subject": "Re: عرض السعر", "body": "b",
                                         "reply_to_id": str(reply.id)}, format="json")
    again = ExternalMessage.objects.get(id=r2.json()["id"])
    assert again.thread_id == sent.id
    assert calls[0]["headers"]["References"].split() == [sent.message_id, "<r1@gmail.com>"]

    # the list shows one conversation row; the reader gets all three
    rows = api_client.get(f"{API}messages/?threads=1").json()["results"]
    assert len(rows) == 1 and rows[0]["id"] == str(again.id)
    assert rows[0]["thread_count"] == 3 and rows[0]["thread_unread"] == 1
    detail = api_client.get(f"{API}messages/{reply.id}/").json()
    assert [t["id"] for t in detail["thread"]] == [str(sent.id), str(reply.id), str(again.id)]
    # without threads=1 the flat list is unchanged
    assert len(api_client.get(f"{API}messages/").json()["results"]) == 3


def test_reply_found_by_references_or_by_subject(ahmed):
    first = services.ingest(mail(subject="طلب عرض", message_id="<m1@example.com>"), recipient=f"ahmed@{DOMAIN}")
    # In-Reply-To unknown, but References names the first message
    raw = mail(subject="Re: طلب عرض", message_id="<m2@example.com>", in_reply_to="<lost@example.com>")
    raw = raw.replace(b"In-Reply-To:", b"References: <m1@example.com> <lost@example.com>\nIn-Reply-To:")
    second = services.ingest(raw, recipient=f"ahmed@{DOMAIN}")
    assert second.in_reply_to_id == first.id and second.thread_id == first.id
    # no ids at all: "رد: …" from the same address within 60 days
    third = services.ingest(mail(subject="رد: طلب عرض", message_id="<m3@example.com>"), recipient=f"ahmed@{DOMAIN}")
    assert third.thread_id == first.id
    # the same subject WITHOUT a reply prefix is a new conversation
    fresh = services.ingest(mail(subject="طلب عرض", message_id="<m4@example.com>"), recipient=f"ahmed@{DOMAIN}")
    assert fresh.thread_id == fresh.id and fresh.in_reply_to_id is None


def test_relink_command_groups_old_unlinked_replies(ahmed):
    first = services.ingest(mail(subject="فاتورة", message_id="<f1@example.com>"), recipient=f"ahmed@{DOMAIN}")
    old = services.ingest(mail(subject="Re: فاتورة", message_id="<f2@example.com>"), recipient=f"ahmed@{DOMAIN}")
    ExternalMessage.objects.filter(id=old.id).update(in_reply_to=None, thread_id=None)  # as before this feature
    call_command("relink_external_threads", stdout=io.StringIO())
    old.refresh_from_db()
    assert old.in_reply_to_id == first.id and old.thread_id == first.id


def test_big_attachments_go_as_multipart_and_stored_files_by_id(ahmed, user_factory, monkeypatch, api_client, settings):
    """A phone sending ~7 MB to the outside failed with a bare «خطأ في الإرسال»: base64
    in JSON passed the 4 MB JSON cap. Multipart carries the files; files already in the
    system (the internal copy of the same message) go by id, only the caller's own."""
    from django.core.files.uploadedfile import SimpleUploadedFile

    from apps.correspondence.services import store_blob

    settings.DATA_UPLOAD_MAX_MEMORY_SIZE = 4 * 1024 * 1024  # as in prod
    calls = []
    monkeypatch.setattr("requests.post", lambda url, **kw: calls.append(kw["json"]) or FakeResponse())
    login_and_get_access(api_client, "ahmed")
    big = b"%PDF-1.4 " + b"x" * (5 * 1024 * 1024)
    saved = store_blob(ahmed["user"], b"%PDF-1.4 saved", name="جلسة رقم 1.pdf", mime="application/pdf")
    payload = {"to": ["lawyer@gmail.com"], "subject": "القضية", "body": "مرفق", "stored": [str(saved.id)]}
    r = api_client.post(f"{API}send/", {"payload": json.dumps(payload),
                                        "files": [SimpleUploadedFile("اثبات.pdf", big, content_type="application/pdf")]},
                        format="multipart")
    assert r.status_code == 201, r.content
    sent = calls[0]["attachment"]
    assert [a["name"] for a in sent] == ["جلسة رقم 1.pdf", "اثبات.pdf"]
    import base64
    assert base64.b64decode(sent[1]["content"]) == big
    assert ExternalMessage.objects.get(id=r.json()["id"]).attachment_count == 2

    # Someone else's stored file: refused, nothing sent.
    other = store_blob(user_factory("sara"), b"secret", name="x.pdf", mime="application/pdf")
    r = api_client.post(f"{API}send/", {"payload": json.dumps({**payload, "stored": [str(other.id)]})}, format="multipart")
    assert r.status_code == 403 and len(calls) == 1
    # Over the outside cap: a clear message with the limit.
    settings.EXTERNAL_MAIL_MAX_SEND_BYTES = 1024 * 1024
    r = api_client.post(f"{API}send/", {"payload": json.dumps(payload),
                                        "files": [SimpleUploadedFile("اثبات.pdf", big, content_type="application/pdf")]},
                        format="multipart")
    assert r.status_code == 400 and "1 م.ب" in str(r.json()["attachments"]) and len(calls) == 1
