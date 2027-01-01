"""External mail: addresses, inbound ingestion (from the local Postfix) and
outbound sending (through Brevo). Content and attachments are sealed with the
server key (apps.vault) as soon as they are parsed; nothing readable is
written to the database, the blob store or the logs.
"""
import json
import logging
import re
import socket
import uuid
import struct
from datetime import timedelta
from email import message_from_bytes, policy
from email.utils import formataddr, getaddresses, make_msgid, parseaddr
from html.parser import HTMLParser

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError

from apps import vault
from apps.accounts.models import User
from apps.audit.services import log
from apps.correspondence.services import store_blob
from apps.notifications.services import notify
from apps.textsearch import matches

from .models import ExternalAttachment, ExternalContact, ExternalMailbox, ExternalMessage

logger = logging.getLogger(__name__)

LOCAL_PART_RE = re.compile(r"^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$")
MSGID_RE = re.compile(r"<[^<>\s]{1,900}>")
EMAIL_RE = re.compile(r"^[^@\s<>\"']{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$")
MAX_BODY_CHARS = 200_000
MAX_RECIPIENTS = 20


class UnknownRecipient(Exception):
    """No (enabled) mailbox for this address — Postfix bounces (EX_NOUSER)."""


class TemporaryFailure(Exception):
    """Retry later (EX_TEMPFAIL)."""


class SendFailed(APIException):
    status_code = 502
    default_detail = "تعذر إرسال البريد الخارجي الآن، حاول لاحقًا."


def domain() -> str:
    return (settings.EXTERNAL_MAIL_DOMAIN or "").strip().lower()


def receiving_configured() -> bool:
    return bool(domain())


def sending_configured() -> bool:
    return bool(domain() and settings.BREVO_API_KEY)


# --- addresses -----------------------------------------------------------------------------

def mailbox_for(user) -> ExternalMailbox:
    return ExternalMailbox.objects.filter(user=user).first() or ExternalMailbox(user=user)


def local_part_for(user) -> str | None:
    mb = mailbox_for(user)
    lp = (mb.local_part or user.username or "").lower()
    return lp if LOCAL_PART_RE.match(lp) else None


def address_for(user) -> str | None:
    lp = local_part_for(user)
    return f"{lp}@{domain()}" if lp and domain() else None


def resolve(address: str):
    """Envelope recipient -> active user with receiving enabled, else UnknownRecipient."""
    address = (address or "").strip().lower()
    if "@" not in address:
        raise UnknownRecipient(address)
    lp, _, dom = address.rpartition("@")
    lp = lp.split("+", 1)[0]  # plus-addressing: ahmed+anything@ -> ahmed
    if dom != domain() or not LOCAL_PART_RE.match(lp):
        raise UnknownRecipient(address)
    mb = ExternalMailbox.objects.filter(local_part=lp).select_related("user").first()
    user = mb.user if mb else None
    if user is None:
        user = User.objects.filter(username__iexact=lp).first()
        if user is not None:
            own = ExternalMailbox.objects.filter(user=user).first()
            if own is not None and own.local_part and own.local_part != lp:
                user = None  # renamed: the username is no longer an address
    from apps.org import sandbox

    if user is None or not user.is_active or not mailbox_for(user).receiving_enabled or sandbox.is_sandbox(user):
        raise UnknownRecipient(address)
    return user


def set_local_part(user, local_part: str | None) -> ExternalMailbox:
    mb = mailbox_for(user)
    if local_part:
        local_part = local_part.strip().lower()
        if not LOCAL_PART_RE.match(local_part):
            raise ValidationError({"local_part": "اسم بريد غير صالح (حروف إنجليزية صغيرة وأرقام و . _ - فقط)."})
        taken = ExternalMailbox.objects.filter(local_part=local_part).exclude(user=user).exists() or (
            User.objects.filter(username__iexact=local_part).exclude(pk=user.pk)
            .exclude(external_mailbox__local_part__isnull=False).exists()
        )
        if taken:
            raise ValidationError({"local_part": "اسم البريد مستخدم لموظف آخر."})
    mb.local_part = local_part or None
    mb.save()
    return mb


MAX_IMAGE_SENDERS = 200


def images_allowed(user, message: ExternalMessage) -> bool:
    """Remote images load without asking only for a verified sender the owner trusts."""
    return (message.direction == "in" and message.auth_result == "pass"
            and message.mail_from.lower() in mailbox_for(user).image_senders)


def set_image_sender(user, address: str, allow: bool) -> list[str]:
    address = (address or "").strip().lower()
    if not EMAIL_RE.match(address):
        raise ValidationError({"address": "عنوان غير صالح."})
    mb = mailbox_for(user)
    senders = [a for a in mb.image_senders if a != address]
    if allow:
        senders = [address, *senders][:MAX_IMAGE_SENDERS]
    mb.image_senders = senders
    mb.save()
    return senders


def recipients_map_lines() -> list[str]:
    """For Postfix relay_recipient_maps: every address that may receive."""
    lines = []
    users = (User.objects.filter(is_active=True).select_related("external_mailbox")
             .exclude(memberships__institute__is_sandbox=True))  # the store-review sandbox gets no mail
    for user in users:
        mb = getattr(user, "external_mailbox", None)
        if mb is not None and not mb.receiving_enabled:
            continue
        address = address_for(user)
        if address:
            lines.append(f"{address} OK")
    return sorted(lines)


# --- sealing --------------------------------------------------------------------------------

def _seal_content(message: ExternalMessage, content: dict) -> None:
    message.content_enc = vault.seal_json(content, purpose="external-mail", owner=message.id)
    message.save(update_fields=["content_enc"])


def message_content(message: ExternalMessage) -> dict | None:
    if not message.content_enc:
        return None
    try:
        return vault.open_json(message.content_enc, purpose="external-mail", owner=message.id)
    except vault.VaultError:
        return None


def _store_attachments(owner, message: ExternalMessage, files: list[dict]) -> list[dict]:
    out = []
    for f in files:
        stored = store_blob(owner, f["data"], name=f["name"], mime=f["mime"])
        ExternalAttachment.objects.create(message=message, stored_file=stored)
        out.append({"id": str(stored.id), "name": f["name"][:255], "mime": f["mime"][:255],
                    "size": len(f["data"])})
    return out


# --- inbound --------------------------------------------------------------------------------

class _TextExtractor(HTMLParser):
    """HTML -> plain text, for the preview, search and reply quoting (the
    formatted view is safe_html)."""

    BLOCK = {"p", "div", "br", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "blockquote"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "head"):
            self.skip += 1
        elif tag in self.BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "head") and self.skip:
            self.skip -= 1
        elif tag in self.BLOCK:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def html_to_text(html: str) -> str:
    parser = _TextExtractor()
    parser.feed(html)
    lines = (re.sub(r"\s+", " ", line).strip() for line in "".join(parser.parts).split("\n"))
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


# Formatted view: a strict allowlist. No scripts, forms, frames, <style>
# blocks or CSS that can load anything or escape the message box; links open
# in a new tab without a referrer. Remote images stay off until the reader
# asks (the frontend holds their src back).
MAX_HTML_CHARS = 1_000_000
HTML_TAGS = {
    "a", "abbr", "b", "big", "blockquote", "br", "caption", "center", "code", "col", "colgroup", "dd", "del",
    "div", "dl", "dt", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "li", "ol",
    "p", "pre", "s", "small", "span", "strike", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th",
    "thead", "tr", "u", "ul",
}
HTML_ATTRIBUTES = {
    "*": {"style", "dir", "align", "valign", "width", "height", "bgcolor", "title", "lang"},
    "a": {"href"},
    "img": {"src", "alt", "border"},
    "font": {"color", "face", "size"},
    "table": {"border", "cellpadding", "cellspacing"},
    "td": {"colspan", "rowspan", "nowrap"},
    "th": {"colspan", "rowspan", "nowrap"},
    "col": {"span"},
    "colgroup": {"span"},
    "ol": {"start", "type"},
}
STYLE_PROPERTIES = {
    "color", "background-color", "font", "font-family", "font-size", "font-style", "font-weight", "line-height",
    "letter-spacing", "text-align", "text-decoration", "text-transform", "text-indent", "vertical-align",
    "white-space", "word-break", "direction", "unicode-bidi",
    "width", "min-width", "max-width", "height", "min-height", "max-height",
    "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
    "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "border", "border-top", "border-right", "border-bottom", "border-left", "border-color", "border-style",
    "border-width", "border-radius", "border-collapse", "border-spacing",
    "display", "float", "clear", "list-style-type", "table-layout",
}


def _keep_url(tag, attr, value):
    if (tag, attr) in (("a", "href"), ("img", "src")):
        ok = ("http://", "https://", "mailto:") if tag == "a" else ("http://", "https://")
        return value if value.strip().lower().startswith(ok) else None
    return value


def safe_html(html: str) -> str:
    import nh3

    if not html or len(html) > MAX_HTML_CHARS:
        return ""
    return nh3.clean(
        html,
        tags=HTML_TAGS,
        clean_content_tags={"script", "style", "head", "title", "template", "noscript", "iframe", "object", "svg", "math"},
        attributes=HTML_ATTRIBUTES,
        attribute_filter=_keep_url,
        url_schemes={"http", "https", "mailto"},
        url_relative="deny",
        filter_style_properties=STYLE_PROPERTIES,
        set_tag_attribute_values={"a": {"target": "_blank"}},
        link_rel="noopener noreferrer nofollow",
    )


def _html_part(msg) -> str:
    part = msg.get_body(preferencelist=("html",))
    if part is None:
        return ""
    try:
        html = part.get_content()
    except (LookupError, UnicodeError):
        html = (part.get_payload(decode=True) or b"").decode("utf-8", errors="replace")
    return html if len(html) <= MAX_HTML_CHARS else ""


def _addresses(values) -> list[dict]:
    return [{"name": n, "address": a.lower()} for n, a in getaddresses(values or []) if a]


def _authenticate(raw: bytes, msg, from_domain: str) -> str:
    """'pass' if a valid DKIM signature aligns with the From domain or our
    Postfix's SPF check (topmost Received-SPF) passed; else 'fail' / 'none'."""
    try:
        import dkim

        signatures = msg.get_all("DKIM-Signature") or []
        if signatures and dkim.verify(raw):
            for sig in signatures:
                d = re.search(r"\bd=([^;\s]+)", str(sig))
                if d and (from_domain == d.group(1).lower() or from_domain.endswith("." + d.group(1).lower())):
                    return "pass"
        spf = (msg.get_all("Received-SPF") or [""])[0].strip().lower()
        if spf.startswith("pass"):
            return "pass"
        return "fail" if signatures or spf.startswith(("fail", "softfail")) else "none"
    except Exception:  # DNS errors etc. must never block delivery
        return "none"


def _virus_scan(data: bytes) -> str:
    """'clean' | 'infected' | 'unscanned' via clamd INSTREAM, if configured."""
    path = settings.CLAMD_SOCKET
    if not path:
        return "unscanned"
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(30)
            s.connect(path)
            s.sendall(b"zINSTREAM\0")
            for i in range(0, len(data), 65536):
                chunk = data[i:i + 65536]
                s.sendall(struct.pack("!L", len(chunk)) + chunk)
            s.sendall(struct.pack("!L", 0))
            reply = s.recv(4096).decode(errors="replace")
        return "infected" if "FOUND" in reply else "clean"
    except OSError:
        return "unscanned"


def parse(raw: bytes) -> dict:
    msg = message_from_bytes(raw, policy=policy.default)
    from_name, from_addr = parseaddr(str(msg.get("From", "")))
    body_part = msg.get_body(preferencelist=("plain", "html"))
    body, converted = "", False
    if body_part is not None:
        try:
            text = body_part.get_content()
        except (LookupError, UnicodeError):
            text = body_part.get_payload(decode=True).decode("utf-8", errors="replace")
        if body_part.get_content_type() == "text/html":
            text, converted = html_to_text(text), True
        body = text[:MAX_BODY_CHARS]
    files = []
    for part in msg.iter_attachments():
        data = part.get_payload(decode=True) or b""
        if data:
            files.append({"name": part.get_filename() or "attachment", "mime": part.get_content_type(), "data": data})
    return {
        "msg": msg,
        "from": {"name": from_name, "address": from_addr.lower()},
        "to": _addresses(msg.get_all("To")),
        "cc": _addresses(msg.get_all("Cc")),
        "subject": str(msg.get("Subject", ""))[:998],
        "date": str(msg.get("Date", "")),
        "message_id": str(msg.get("Message-ID", "")).strip(),
        "in_reply_to": str(msg.get("In-Reply-To", "")).strip(),
        "references": MSGID_RE.findall(str(msg.get("References", "")))[-30:],
        "body": body,
        "html": _html_part(msg),
        "html_converted": converted,
        "files": files,
    }


def ingest(raw: bytes, *, recipient: str, sender: str = "") -> ExternalMessage:
    """Deliver one inbound message to its recipient (called by Postfix's pipe)."""
    if len(raw) > settings.EXTERNAL_MAIL_MAX_BYTES:
        raise ValidationError("message too large")
    user = resolve(recipient)
    p = parse(raw)
    from_domain = p["from"]["address"].rpartition("@")[2]
    auth = _authenticate(raw, p["msg"], from_domain)
    scanned, dropped = [], []
    for f in p["files"]:
        verdict = _virus_scan(f["data"])
        (dropped if verdict == "infected" else scanned).append({**f, "scan": verdict})
    # The original message, as a (sealed) attachment — full fidelity for records.
    scanned.append({"name": "original.eml", "mime": "message/rfc822", "data": raw, "scan": "n/a"})

    parent = find_parent(user, [p["in_reply_to"], *reversed(p["references"])], p["subject"], p["from"]["address"])

    new_id = uuid.uuid4()
    with transaction.atomic():
        message = ExternalMessage.objects.create(
            id=new_id,
            owner=user,
            direction="in",
            mail_from=p["from"]["address"][:320] or (sender or "")[:320],
            recipients=[a["address"] for a in p["to"] + p["cc"]][:50],
            message_id=p["message_id"][:998],
            in_reply_to=parent,
            thread_id=thread_of(parent) or new_id,
            auth_result=auth,
            size=len(raw),
            attachment_count=len(scanned) - 1,
        )
        attachments = _store_attachments(user, message, scanned)
        content = {
            "v": 1,
            "kind": "external",
            "direction": "in",
            "from": p["from"],
            "to": p["to"],
            "cc": p["cc"],
            "subject": p["subject"],
            "date": p["date"],
            "body": p["body"],
            "html": p["html"],
            "html_converted": p["html_converted"],
            "auth": auth,
            "attachments": attachments,
            "removed_infected": [f["name"] for f in dropped],
            "virus_scan": "on" if settings.CLAMD_SOCKET else "off",
        }
        _seal_content(message, content)
        notify([user.id], "external_mail", ref_type="external_message", ref_id=message.id)
    log(actor=None, action="external_mail_received", target_type="external_message", target_id=message.id,
        metadata={"size": len(raw), "attachments": len(scanned) - 1, "auth": auth, "infected": len(dropped)})
    return message


# --- outbound -------------------------------------------------------------------------------

def _clean_recipients(values, field) -> list[str]:
    out = []
    for v in values or []:
        v = str(v).strip()
        if not EMAIL_RE.match(v):
            raise ValidationError({field: f"عنوان غير صالح: {v}"})
        if v.lower().endswith("@" + domain()):
            raise ValidationError({field: "للزملاء داخل النظام استخدم المراسلات الداخلية."})
        out.append(v)
    return out


# --- address book ---------------------------------------------------------------------------

CONTACTS_LIMIT = 500
MAX_CONTACT_NAME = 200


def _clean_name(name) -> str:
    return " ".join(str(name or "").replace("<", " ").replace(">", " ").split())[:MAX_CONTACT_NAME]


def _contact_name(c: ExternalContact) -> str:
    if not c.name_enc:
        return ""
    try:
        return vault.open_json(c.name_enc, purpose="external-contact", owner=c.id) or ""
    except vault.VaultError:
        return ""


def remember_contacts(user, addresses, names: dict | None = None) -> None:
    """Upsert the owner's address book after a send. A name given now
    replaces the stored one; an address sent without a name keeps its name."""
    names = {str(k).strip().lower(): _clean_name(v) for k, v in (names or {}).items()}
    now = timezone.now()
    for address in {a.strip().lower() for a in addresses if a}:
        contact, _ = ExternalContact.objects.get_or_create(owner=user, address=address)
        contact.use_count += 1
        contact.last_used_at = now
        fields = ["use_count", "last_used_at"]
        if names.get(address):
            contact.name_enc = vault.seal_json(names[address], purpose="external-contact", owner=contact.id)
            fields.append("name_enc")
        contact.save(update_fields=fields)


def contacts(user) -> list[dict]:
    rows = ExternalContact.objects.filter(owner=user).order_by("-last_used_at", "address")[:CONTACTS_LIMIT]
    return [
        {"address": c.address, "name": _contact_name(c), "use_count": c.use_count,
         "last_used_at": c.last_used_at.isoformat() if c.last_used_at else None}
        for c in rows
    ]


def forget_contact(user, address: str) -> bool:
    deleted, _ = ExternalContact.objects.filter(owner=user, address=(address or "").strip().lower()).delete()
    return bool(deleted)


def too_big_text() -> str:
    mb = settings.EXTERNAL_MAIL_MAX_SEND_BYTES / (1024 * 1024)
    return f"مرفقات البريد الخارجي حتى {mb:g} م.ب في الرسالة — قلّلها أو ابعتها على رسالتين."


def send(user, *, to, cc=(), subject: str, body: str, attachments=(), reply_to_id=None, names=None,
         marks=None) -> ExternalMessage:
    import requests

    from apps.correspondence import richtext

    if not sending_configured():
        raise ValidationError({"detail": "الإرسال الخارجي غير مُعد على هذا الخادم."})
    from apps.org import sandbox

    if sandbox.is_sandbox(user):
        raise PermissionDenied("البريد الخارجي غير متاح للحساب التجريبي.")
    if not mailbox_for(user).sending_enabled:
        raise PermissionDenied("الإرسال للخارج غير مفعّل لحسابك — اطلبه من مسؤول النظام.")
    address = address_for(user)
    if not address:
        raise ValidationError({"detail": "لا عنوان خارجي صالح لحسابك."})
    to_list, cc_list = _clean_recipients(to, "to"), _clean_recipients(cc, "cc")
    if not to_list or len(to_list) + len(cc_list) > MAX_RECIPIENTS:
        raise ValidationError({"to": f"من مستلم واحد إلى {MAX_RECIPIENTS} مستلمًا."})
    subject, body = (subject or "").strip()[:998], (body or "")[:MAX_BODY_CHARS]
    marks = richtext.clean_marks(body, marks)
    html = richtext.to_html(body, marks) if marks else ""
    if not subject:
        raise ValidationError({"subject": "العنوان مطلوب."})
    since = timezone.now() - timedelta(days=1)
    if ExternalMessage.objects.filter(owner=user, direction="out", created_at__gte=since).count() >= settings.EXTERNAL_MAIL_DAILY_LIMIT:
        raise PermissionDenied("بلغت الحد اليومي للإرسال الخارجي.")
    files = list(attachments)
    if sum(len(f["data"]) for f in files) > settings.EXTERNAL_MAIL_MAX_SEND_BYTES:
        raise ValidationError({"attachments": too_big_text()})

    parent = None
    headers = {}
    if reply_to_id:
        parent = ExternalMessage.objects.filter(owner=user, id=reply_to_id).first()
        if parent is not None and parent.message_id:
            headers = {"In-Reply-To": parent.message_id, "References": " ".join(_chain_ids(parent))}
    message_id = make_msgid(domain=domain())
    # Display names typed by the sender (or remembered) — {address: name}.
    known = {c["address"]: c["name"] for c in contacts(user) if c["name"]}
    given = {str(k).strip().lower(): _clean_name(v) for k, v in (names or {}).items() if _clean_name(v)}
    name_of = lambda a: given.get(a.lower()) or known.get(a.lower(), "")  # noqa: E731

    def party(a):
        return {"email": a, **({"name": name_of(a)} if name_of(a) else {})}

    payload = {
        "sender": {"name": user.shown_name, "email": address},
        "replyTo": {"email": address, "name": user.shown_name},
        "to": [party(a) for a in to_list],
        "subject": subject,
        "textContent": body or " ",
        "headers": {"Message-ID": message_id, **headers},
    }
    if html:
        payload["htmlContent"] = html
    if cc_list:
        payload["cc"] = [party(a) for a in cc_list]
    if files:
        import base64

        payload["attachment"] = [{"name": f["name"], "content": base64.b64encode(f["data"]).decode()} for f in files]
    try:
        resp = requests.post(
            f"{settings.BREVO_API_BASE.rstrip('/')}/v3/smtp/email",
            json=payload,
            headers={"api-key": settings.BREVO_API_KEY, "accept": "application/json"},
            timeout=30,
        )
    except requests.RequestException:
        logger.warning("brevo request failed")
        raise SendFailed()
    if resp.status_code >= 300:
        # Brevo's error code only (e.g. «unauthorized», «not_enough_credits», «invalid_parameter»):
        # never its message, which may echo addresses.
        try:
            code = str((resp.json() or {}).get("code") or "")[:60]
        except (ValueError, AttributeError, TypeError):
            code = ""
        logger.warning("brevo rejected the message (status=%s code=%s)", resp.status_code, code)
        if resp.status_code == 413 or (files and resp.status_code == 400 and "size" in (getattr(resp, "text", "") or "").lower()):
            raise ValidationError({"attachments": "مزوّد البريد رفض حجم المرفقات — قلّلها أو ابعتها على رسالتين."})
        raise SendFailed()
    try:
        provider_id = str((resp.json() or {}).get("messageId") or "").strip()[:998]
    except (ValueError, AttributeError, TypeError):
        provider_id = ""

    new_id = uuid.uuid4()
    with transaction.atomic():
        message = ExternalMessage.objects.create(
            id=new_id, owner=user, direction="out", mail_from=address, recipients=to_list + cc_list,
            message_id=message_id, provider_message_id=provider_id if provider_id != message_id else "",
            in_reply_to=parent, thread_id=thread_of(parent) or new_id, auth_result="pass",
            size=len(body.encode()) + sum(len(f["data"]) for f in files), attachment_count=len(files),
            read_at=timezone.now(),
        )
        attachments = _store_attachments(user, message, files)
        _seal_content(message, {
            "v": 1, "kind": "external", "direction": "out",
            "from": {"name": user.shown_name, "address": address},
            "to": [{"name": name_of(a), "address": a} for a in to_list],
            "cc": [{"name": name_of(a), "address": a} for a in cc_list],
            "subject": subject, "date": timezone.now().isoformat(), "body": body,
            "html_converted": False, "auth": "pass", "attachments": attachments,
            "removed_infected": [], "virus_scan": "off",
            **({"html": html} if html else {}),
        })
        remember_contacts(user, to_list + cc_list, given)
    log(actor=user, action="external_mail_sent", target_type="external_message", target_id=message.id,
        metadata={"recipients": len(to_list) + len(cc_list), "attachments": len(files)})
    return message


# --- conversations ----------------------------------------------------------------------------

REPLY_PREFIX_RE = re.compile(r"^\s*((re|fw|fwd|aw|sv|wg|rv|tr|رد|إعادة توجيه|اعادة توجيه|توجيه)\s*(\[\d+\])?\s*[:：]\s*)+", re.I)
SUBJECT_MATCH_DAYS = 60


def normalize_subject(subject: str) -> str:
    return " ".join(REPLY_PREFIX_RE.sub("", subject or "").split()).casefold()


def thread_of(parent):
    if parent is None:
        return None
    return parent.thread_id or parent.id


def _chain_ids(message, limit: int = 20) -> list[str]:
    """Message-IDs from the conversation's start down to `message` (for References)."""
    ids, seen, m = [], set(), message
    while m is not None and m.id not in seen and len(ids) < limit:
        seen.add(m.id)
        if m.message_id:
            ids.append(m.message_id)
        m = m.in_reply_to
    return list(reversed(ids))


def find_parent(user, ids, subject: str, counterpart: str, *, before=None):
    """The message an inbound reply answers: by Message-ID (ours or the one
    Brevo put on it), newest reference first; failing that, a reply-looking
    subject ("Re: …") matching a message exchanged with the same address in
    the last 60 days."""
    ids = [i for i in dict.fromkeys(ids) if i]
    if ids:
        found = {}
        for m in ExternalMessage.objects.filter(owner=user).filter(Q(message_id__in=ids) | Q(provider_message_id__in=ids)):
            for key in (m.message_id, m.provider_message_id):
                if key:
                    found.setdefault(key, m)
        for i in ids:
            if i in found:
                return found[i]
    if not REPLY_PREFIX_RE.match(subject or ""):
        return None
    wanted, who = normalize_subject(subject), (counterpart or "").strip().lower()
    if not wanted or not who:
        return None
    since = timezone.now() - timedelta(days=SUBJECT_MATCH_DAYS)
    candidates = ExternalMessage.objects.filter(owner=user, created_at__gte=since)
    if before is not None:  # relinking an old message: only what came before it
        candidates = candidates.filter(created_at__lte=before.created_at).exclude(id=before.id)
    for m in candidates.order_by("-created_at")[:300]:
        exchanged = (m.direction == "out" and who in [r.lower() for r in m.recipients]) or (
            m.direction == "in" and m.mail_from.lower() == who)
        if exchanged and normalize_subject((message_content(m) or {}).get("subject", "")) == wanted:
            return m
    return None


def thread_messages(message) -> list[ExternalMessage]:
    if message.thread_id is None:
        return [message]
    return list(ExternalMessage.objects.filter(owner_id=message.owner_id, thread_id=message.thread_id).order_by("created_at"))


def relink_threads(user_ids=None) -> int:
    """Old inbound replies that were not linked: link them by subject and
    sender, then give every message its conversation id. Idempotent."""
    qs = ExternalMessage.objects.all()
    if user_ids is not None:
        qs = qs.filter(owner_id__in=user_ids)
    linked = 0
    for m in qs.filter(direction="in", in_reply_to__isnull=True).select_related("owner").order_by("created_at"):
        subject = (message_content(m) or {}).get("subject", "")
        if not REPLY_PREFIX_RE.match(subject or ""):
            continue
        parent = find_parent(m.owner, [], subject, m.mail_from, before=m)
        if parent is not None:
            m.in_reply_to = parent
            m.save(update_fields=["in_reply_to"])
            linked += 1
    # conversation ids follow the reply chains (parents first)
    root_of = {}
    for m in qs.order_by("created_at").only("id", "in_reply_to_id", "thread_id"):
        root = root_of.get(m.in_reply_to_id) if m.in_reply_to_id else None
        root_of[m.id] = root or m.id
        if m.thread_id != root_of[m.id]:
            ExternalMessage.objects.filter(id=m.id).update(thread_id=root_of[m.id])
    return linked


def summary(m: ExternalMessage, content: dict | None = None) -> dict:
    content = content if content is not None else message_content(m) or {}
    body = " ".join((content.get("body") or "").split())
    return {
        "id": str(m.id),
        "subject": content.get("subject", ""),
        "preview": body[:160],
        "from_name": (content.get("from") or {}).get("name", ""),
        "direction": m.direction,
        "from": m.mail_from,
        "recipients": m.recipients,
        "auth": m.auth_result,
        "size": m.size,
        "attachment_count": m.attachment_count,
        "in_reply_to_id": str(m.in_reply_to_id) if m.in_reply_to_id else None,
        "thread_id": str(m.thread_id or m.id),
        "created_at": m.created_at.isoformat(),
        "read_at": m.read_at.isoformat() if m.read_at else None,
    }


def with_html(message: ExternalMessage, content: dict) -> dict:
    """Content for the reader, with "html" sanitized. Messages received
    before the formatted view get theirs once from the sealed original.eml."""
    if "html" not in content and message.direction == "in":
        from apps.correspondence.services import file_meta, read_blob

        html = ""
        for att in ExternalAttachment.objects.filter(message=message).select_related("stored_file"):
            meta = file_meta(att.stored_file)
            if meta.get("name") == "original.eml" and meta.get("mime") == "message/rfc822":
                try:
                    html = _html_part(message_from_bytes(read_blob(att.stored_file), policy=policy.default))
                except Exception:  # unreadable original: keep the text view
                    logger.warning("original.eml unreadable for an external message")
                break
        content = {**content, "html": html}
        if html and content.get("html_converted"):  # the old text kept every link as [url]
            content["body"] = html_to_text(html)[:MAX_BODY_CHARS]
        _seal_content(message, content)
    return {**content, "html": safe_html(content.get("html") or "")}


def own_message(user, message_id) -> ExternalMessage:
    m = ExternalMessage.objects.filter(owner=user, id=message_id).first()
    if m is None:
        raise PermissionDenied("الرسالة غير موجودة.")
    return m


SEARCH_SCAN_LIMIT = 2000


def search(qs, q: str):
    """Match over opened content (sealed at rest), most recent first."""
    hits = []
    for m in qs[:SEARCH_SCAN_LIMIT]:
        c = message_content(m) or {}
        people = " ".join(f"{a.get('name', '')} {a.get('address', '')}" for a in
                          [c.get("from") or {}, *(c.get("to") or []), *(c.get("cc") or [])])
        if matches(q, m.mail_from, " ".join(m.recipients), people, c.get("subject", ""), c.get("body", "")):
            hits.append(m.id)
    return qs.filter(id__in=hits)
