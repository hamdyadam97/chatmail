"""«مسودة الرد» — a reply being written, saved as the employee types (user decision
2027-01-02). Read access is the item's own (``get_readable``); the draft is the
writer's alone; content sealed; nothing of it in logs or notifications."""
from django.conf import settings
from django.db import transaction
from rest_framework.exceptions import ValidationError

from apps import vault

from . import richtext
from .models import Correspondence, ReplyDraft, StoredFile
from .services import MAX_BODY, MAX_RECIPIENTS, MAX_SUBJECT, _resolve_attachments, file_meta

PURPOSE = "correspondence-reply-draft"
PRIORITIES = {c for c, _ in Correspondence.PRIORITIES}


def _open(row: ReplyDraft) -> dict:
    try:
        return vault.open_json(bytes(row.content_enc), purpose=PURPOSE, owner=row.id)
    except (vault.VaultError, TypeError):
        return {}


def get(user, correspondence) -> dict | None:
    row = ReplyDraft.objects.filter(user=user, correspondence=correspondence).first()
    if row is None:
        return None
    data = _open(row)
    ids = [str(i) for i in data.get("attachments", [])]
    files = {str(f.id): f for f in StoredFile.objects.filter(id__in=ids, deleted_at__isnull=True)}
    return {
        "subject": data.get("subject", ""),
        "body": data.get("body", ""),
        "marks": data.get("marks", []),
        "to_user_ids": data.get("to", []),
        "cc_user_ids": data.get("cc", []),
        "history_user_ids": data.get("history", []),
        "priority": data.get("priority", "normal"),
        "attachments": [file_meta(files[i]) for i in ids if i in files],
        "updated_at": row.updated_at.isoformat(),
    }


def _ids(raw, field):
    ids = [str(i) for i in (raw or [])]
    if len(ids) > MAX_RECIPIENTS:
        raise ValidationError({field: f"الحد الأقصى {MAX_RECIPIENTS} مستلمًا."})
    return list(dict.fromkeys(ids))


def save(user, correspondence, *, subject, body, marks, to_ids, cc_ids, history_ids, priority, attachment_ids) -> dict:
    subject = (subject or "").strip()
    if len(subject) > MAX_SUBJECT:
        raise ValidationError({"subject": f"الحد الأقصى {MAX_SUBJECT} حرف."})
    if len(body or "") > MAX_BODY:
        raise ValidationError({"body": "النص طويل جدًا."})
    if priority not in PRIORITIES:
        raise ValidationError({"priority": "أولوية غير معروفة."})
    if len(attachment_ids) > settings.CORRESPONDENCE_MAX_ATTACHMENTS:
        raise ValidationError({"attachment_ids": "too many attachments."})
    files = _resolve_attachments(user, attachment_ids)  # only files this employee may share
    data = {
        "subject": subject,
        "body": body or "",
        "marks": richtext.clean_marks(body or "", marks) or [],
        "to": _ids(to_ids, "to_user_ids"),
        "cc": _ids(cc_ids, "cc_user_ids"),
        "history": _ids(history_ids, "history_user_ids"),
        "priority": priority,
        "attachments": [str(f.id) for f in files],
    }
    with transaction.atomic():
        row = ReplyDraft.objects.filter(user=user, correspondence=correspondence).first()
        if row is None:
            row = ReplyDraft(user=user, correspondence=correspondence, content_enc=b"")
        row.content_enc = vault.seal_json(data, purpose=PURPOSE, owner=row.id)
        row.save()
    return get(user, correspondence)


def discard(user, correspondence) -> None:
    ReplyDraft.objects.filter(user=user, correspondence=correspondence).delete()


def has_draft(user, correspondence) -> bool:
    return ReplyDraft.objects.filter(user=user, correspondence=correspondence).exists()
