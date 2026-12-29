"""/api/v1/external-mail/ — the caller's own external mail, plus per-employee
mailbox settings for account managers (same gate as the employee pages)."""
import base64
import binascii
import json
import uuid

from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.status import HTTP_201_CREATED
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from apps.accounts.api.admin_views import _get_target, _scope_unit_for_user
from apps.audit.services import log, request_context
from apps.authorization.services import has_permission
from apps.correspondence.services import file_meta, get_downloadable, read_blob

from .. import services
from ..models import ExternalMessage


class _Pagination(PageNumberPagination):
    page_size = 30
    page_size_query_param = "page_size"
    max_page_size = 100


class SendThrottle(SimpleRateThrottle):
    scope = "external_mail_send"
    rate = "20/min"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": str(request.user.pk)}


def _mailbox_dict(user) -> dict:
    mb = services.mailbox_for(user)
    return {
        "address": services.address_for(user),
        "local_part": mb.local_part,
        "receiving_enabled": mb.receiving_enabled,
        "sending_enabled": mb.sending_enabled,
        "receiving_configured": services.receiving_configured(),
        "sending_configured": services.sending_configured(),
    }


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        unread = ExternalMessage.objects.filter(owner=request.user, direction="in", read_at__isnull=True).count()
        return Response({**_mailbox_dict(request.user), "unread": unread})


class MessageListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        qs = ExternalMessage.objects.filter(owner=request.user).order_by("-created_at")
        box = request.query_params.get("box")
        if box in ("in", "out"):
            qs = qs.filter(direction=box)
        q = (request.query_params.get("q") or "").strip()
        if q:
            qs = services.search(qs, q)
        paginator = _Pagination()
        if request.query_params.get("threads") != "1":
            page = paginator.paginate_queryset(qs, request, view=self)
            return paginator.get_paginated_response([services.summary(m) for m in page])
        # One row per conversation: its latest message (in this box), with how
        # many messages it has and how many incoming ones are unread.
        latest, order = {}, []
        for mid, tid in qs.values_list("id", "thread_id"):
            key = tid or mid
            if key not in latest:
                latest[key] = mid
                order.append(key)
        counts, unread = {}, {}
        all_msgs = ExternalMessage.objects.filter(owner=request.user, thread_id__in=[k for k in order])
        for tid, direction, read_at in all_msgs.values_list("thread_id", "direction", "read_at"):
            counts[tid] = counts.get(tid, 0) + 1
            if direction == "in" and read_at is None:
                unread[tid] = unread.get(tid, 0) + 1
        page_keys = paginator.paginate_queryset(order, request, view=self)
        by_id = ExternalMessage.objects.in_bulk([latest[k] for k in page_keys])
        rows = []
        for k in page_keys:
            row = services.summary(by_id[latest[k]])
            row["thread_count"] = counts.get(k, 1)
            row["thread_unread"] = unread.get(k, 0)
            rows.append(row)
        return paginator.get_paginated_response(rows)


class MessageDetailView(APIView):
    """Metadata + content (owner only)."""

    permission_classes = [IsAuthenticated]

    def get(self, request, message_id):
        message = services.own_message(request.user, message_id)
        content = services.message_content(message)
        data = services.summary(message, content or {})
        data["content"] = services.with_html(message, content) if content else None
        data["images_allowed"] = services.images_allowed(request.user, message)
        # The whole conversation (oldest first), metadata + preview only.
        data["thread"] = [services.summary(m) for m in services.thread_messages(message)]
        return Response(data)


class ImageSenderView(APIView):
    """Always (or no longer) load remote images from one sender."""

    permission_classes = [IsAuthenticated]

    def post(self, request):
        senders = services.set_image_sender(request.user, request.data.get("address"), bool(request.data.get("allow")))
        return Response({"image_senders": senders})


class MessageReadView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, message_id):
        message = services.own_message(request.user, message_id)
        if message.read_at is None:
            message.read_at = timezone.now()
            message.save(update_fields=["read_at"])
        return Response(status=204)


def _decode_attachments(items) -> list[dict]:
    out = []
    for item in items or []:
        if not isinstance(item, dict):
            raise ValidationError({"attachments": "صيغة غير صالحة."})
        try:
            data = base64.b64decode(item.get("data") or "", validate=True)
        except (binascii.Error, ValueError):
            raise ValidationError({"attachments": "مرفق غير صالح."})
        out.append({"name": str(item.get("name") or "attachment")[:255],
                    "mime": str(item.get("mime") or "application/octet-stream")[:255], "data": data})
    return out


MAX_STORED = 20  # files already in the system, sent by id


def _send_input(request) -> tuple[dict, list[dict]]:
    """JSON (attachments as base64 — small messages, older clients) or multipart:
    `payload` = the same JSON without attachments, and `files` repeated. Multipart
    keeps big attachments out of the JSON body cap (DATA_UPLOAD_MAX_MEMORY_SIZE)."""
    if request.content_type.startswith("multipart/"):
        try:
            body = json.loads(request.data.get("payload") or "{}")
        except ValueError:
            raise ValidationError({"payload": "صيغة غير صالحة."})
        if not isinstance(body, dict):
            raise ValidationError({"payload": "صيغة غير صالحة."})
        uploads = request.FILES.getlist("files")
        if sum(u.size for u in uploads) > settings.EXTERNAL_MAIL_MAX_SEND_BYTES:
            raise ValidationError({"attachments": services.too_big_text()})
        files = [{"name": (u.name or "attachment")[:255], "mime": (u.content_type or "application/octet-stream")[:255],
                  "data": u.read()} for u in uploads]
    else:
        body = request.data if isinstance(request.data, dict) else {}
        files = _decode_attachments(body.get("attachments"))
    # Files already stored (e.g. the internal copy of the same message): by id, never re-uploaded.
    stored = body.get("stored") or []
    if not isinstance(stored, list) or len(stored) > MAX_STORED:
        raise ValidationError({"stored": "صيغة غير صالحة."})
    picked = []
    for sid in stored:
        try:
            picked.append(get_downloadable(request.user, uuid.UUID(str(sid))))
        except ValueError:
            raise ValidationError({"stored": "مرفق غير صالح."})
    metas = [file_meta(f) for f in picked]
    if sum(int(m.get("size") or 0) for m in metas) + sum(len(f["data"]) for f in files) > settings.EXTERNAL_MAIL_MAX_SEND_BYTES:
        raise ValidationError({"attachments": services.too_big_text()})
    head = [{"name": m["name"], "mime": m["mime"], "data": read_blob(f)} for f, m in zip(picked, metas)]
    return body, head + files


class SendView(APIView):
    """The text leaves the system through Brevo (plain Internet mail)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [SendThrottle]

    def post(self, request):
        body, attachments = _send_input(request)
        message = services.send(
            request.user,
            to=body.get("to") or [],
            cc=body.get("cc") or [],
            subject=body.get("subject") or "",
            body=body.get("body") or "",
            attachments=attachments,
            reply_to_id=body.get("reply_to_id") or None,
            names=body.get("names") if isinstance(body.get("names"), dict) else None,
            marks=body.get("marks") or None,
        )
        return Response(services.summary(message), status=HTTP_201_CREATED)


class ContactsView(APIView):
    """The caller's own address book (filled automatically on each send)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(services.contacts(request.user))

    def delete(self, request):
        if not services.forget_contact(request.user, request.query_params.get("address") or ""):
            raise NotFound("العنوان غير محفوظ.")
        return Response(status=204)


class MailboxAdminView(APIView):
    """GET/PATCH an employee's external mailbox — accounts.manage_users on that employee."""

    permission_classes = [IsAuthenticated]

    def _target(self, request, user_id):
        target = _get_target(request, user_id)
        if not has_permission(request.user, "accounts.manage_users", unit=_scope_unit_for_user(target)):
            raise PermissionDenied("لا تملك صلاحية إدارة هذا الحساب.")
        return target

    def get(self, request, user_id):
        return Response(_mailbox_dict(self._target(request, user_id)))

    def patch(self, request, user_id):
        target = self._target(request, user_id)
        body = request.data if isinstance(request.data, dict) else {}
        if "local_part" in body:
            services.set_local_part(target, body.get("local_part") or None)
        mb = services.mailbox_for(target)
        changed = {}
        for flag in ("receiving_enabled", "sending_enabled"):
            if flag in body:
                if not isinstance(body[flag], bool):
                    raise ValidationError({flag: "قيمة منطقية مطلوبة."})
                setattr(mb, flag, body[flag])
                changed[flag] = body[flag]
        mb.save()
        log(actor=request.user, action="external_mailbox_updated", target_type="user", target_id=target.id,
            metadata={**changed, "local_part": mb.local_part}, **request_context(request))
        return Response(_mailbox_dict(target))
