"""/api/v1/task-orders/ — «إنشاء مهمة» من محادثة أو طلب.

A single order goes through services.get_viewable (its two sides). The
conversation list (?conversation=) is for whoever reads that conversation and
carries no notes, lateness or decisions unless the viewer is a side of it.
"""
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from django.conf import settings

from apps.correspondence.services import can_read, correspondence_content, file_meta

from .. import services

LIST_LIMIT = 200


def _user_ref(user) -> dict | None:
    if user is None:
        return None
    return {"id": str(user.id), "full_name": user.shown_name, "username": user.username}


def _iso(value):
    return value.isoformat() if value else None


def order_dict(order, viewer, *, full: bool = False) -> dict:
    out = {
        "id": str(order.id),
        "ordered_by": _user_ref(order.ordered_by),
        "assignee": _user_ref(order.assignee),
        "performer": _user_ref(order.performer),
        "status": order.status,
        "created_at": _iso(order.created_at),
        "done_at": _iso(order.done_at),
        "is_party": services.is_party(viewer, order),
    }
    if not out["is_party"]:
        return out
    action = order.meeting_action
    if action is not None:
        # A meeting's follow-up: its two sides read the item's text in the order's mail anyway.
        from apps.branch_meetings.services import is_member
        title = f"توصية {action.branch.name}: {services.action_text(action)}"[:200]
        readable = False
        meeting_id = str(action.meeting_id) if is_member(viewer, action.meeting) else None
    else:
        readable = can_read(viewer, order.source)  # the title follows the right to read the conversation
        title = (correspondence_content(order.source) or {}).get("subject", "") if readable else ""
        meeting_id = None
    out.update({
        "title": title,
        "source_id": str(order.source_id) if readable else None,
        "approval_id": str(order.approval_id) if readable and order.approval_id else None,
        "meeting_id": meeting_id,
        "late": order.status == "open" and order.escalated_at is not None,
        "due_at": _iso(order.escalate_at),
        "can_confirm": services.can_confirm(viewer, order),
        "can_decide": services.can_decide(viewer, order),
        "can_reassign": services.can_reassign(viewer, order),
        "can_comment": services.can_comment(viewer, order),
    })
    events = sorted(order.events.all(), key=lambda e: e.created_at)  # prefetched in lists
    waiting = services.waiting_question(order, events)
    out["question_waiting"] = None if waiting is None else ("me" if waiting == viewer.id else "other")
    if full:
        out["note"] = services.note_of(order)
        out["events"] = [
            {"id": str(e.id), "kind": e.kind, "actor": _user_ref(e.actor), "decision": e.decision,
             "amount": e.amount, "note": services.note_of(e), "created_at": _iso(e.created_at),
             "files": [file_meta(f) for f in e.files.all()]}
            for e in order.events.select_related("actor").prefetch_related("files").order_by("created_at")
        ]
        out["comments"] = sum(e.kind in ("comment", "question") for e in events)
    return out


class MetaView(APIView):
    """GET: what the viewer can do here (the button, the list's link)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        mine = services.visible_to(request.user)
        return Response({
            "can_order": services.can_order(request.user),
            "can_manage": services.can_manage(request.user),
            "has_any": mine.exists(),
            "waiting": mine.filter(assignee=request.user, status="open").count(),
        })


class _OrderSerializer(serializers.Serializer):
    source_id = serializers.UUIDField()
    approval_id = serializers.UUIDField(required=False, allow_null=True)
    assignee_id = serializers.UUIDField()
    performer_id = serializers.UUIDField(required=False, allow_null=True)
    note = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_NOTE)


class ListCreateView(APIView):
    """GET ?conversation=<correspondence id>  |  ?status=open|late|created
    POST {source_id, approval_id?, assignee_id, performer_id?, note?}"""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        conversation = request.query_params.get("conversation")
        if conversation:
            rows = services.for_conversation(request.user, serializers.UUIDField().run_validation(conversation))
        else:
            rows = services.visible_to(request.user).order_by("-created_at")
            st = request.query_params.get("status", "")
            if st == "late":
                rows = rows.filter(status="open", escalated_at__isnull=False)
            elif st in ("open", "created"):
                rows = rows.filter(status=st)
            elif st:
                raise ValidationError({"status": "حالة غير معروفة."})
        return Response([order_dict(o, request.user) for o in rows.prefetch_related("events")[:LIST_LIMIT]])

    def post(self, request):
        s = _OrderSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        order = services.give_order(request.user, **s.validated_data)
        return Response(order_dict(order, request.user, full=True), status=status.HTTP_201_CREATED)


class DetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, order_id):
        return Response(order_dict(services.get_viewable(request.user, order_id), request.user, full=True))


class _DecideSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=list(services.DECISIONS))
    amount = serializers.IntegerField(required=False, allow_null=True, min_value=1, max_value=services.MAX_HOURS)
    note = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_NOTE)


class _ReassignSerializer(serializers.Serializer):
    assignee_id = serializers.UUIDField()


class _CommentSerializer(serializers.Serializer):
    text = serializers.CharField(max_length=services.MAX_NOTE, required=False, allow_blank=True, default="")
    question = serializers.BooleanField(required=False, default=False)


def _uploads(request) -> list[tuple[bytes, str, str]]:
    """`files` (the web, several) or `file` (the app, one)."""
    uploads = request.FILES.getlist("files") + request.FILES.getlist("file")
    if len(uploads) > services.MAX_FILES:
        raise ValidationError({"files": f"حتى {services.MAX_FILES} ملفات في الرسالة."})
    if sum(u.size for u in uploads) > settings.ENCRYPTED_ATTACHMENT_MAX_BYTES:
        raise ValidationError({"files": "مجموع الملفات أكبر من الحد المسموح."})
    return [(u.read(), u.name or "ملف", u.content_type or "application/octet-stream") for u in uploads]


class ActionView(APIView):
    """POST created | decide {decision, amount?, note?} | reassign {assignee_id} (answers the new order)
    | comment {text, question?, files[]?} (JSON or multipart) — «النقاش» between the two sides only"""
    permission_classes = [IsAuthenticated]

    def post(self, request, order_id, action):
        order = services.get_viewable(request.user, order_id)
        if action == "created":
            services.confirm(request.user, order)
        elif action == "decide":
            s = _DecideSerializer(data=request.data)
            s.is_valid(raise_exception=True)
            services.decide(request.user, order, **s.validated_data)
        elif action == "reassign":
            s = _ReassignSerializer(data=request.data)
            s.is_valid(raise_exception=True)
            order_id = services.reassign(request.user, order, **s.validated_data).id
        elif action == "comment":
            s = _CommentSerializer(data=request.data)
            s.is_valid(raise_exception=True)
            services.comment(request.user, order, **s.validated_data, files=_uploads(request))
        else:
            return Response({"detail": "إجراء غير معروف."}, status=status.HTTP_404_NOT_FOUND)
        return Response(order_dict(services.get_viewable(request.user, order_id), request.user, full=True))


class _SettingsSerializer(serializers.Serializer):
    remind_hours = serializers.IntegerField(required=False, min_value=1, max_value=services.MAX_HOURS)
    escalate_hours = serializers.IntegerField(required=False, min_value=1, max_value=services.MAX_HOURS)
    work_start = serializers.IntegerField(required=False, min_value=0, max_value=23)
    work_end = serializers.IntegerField(required=False, min_value=1, max_value=24)
    off_days = serializers.ListField(
        child=serializers.IntegerField(min_value=0, max_value=6), required=False, max_length=7)


class SettingsView(APIView):
    """GET/PUT: the two limits and the working hours (off_days: Monday = 0)."""
    permission_classes = [IsAuthenticated]

    def _out(self):
        cfg = services.config()
        return {f: getattr(cfg, f) for f in _SettingsSerializer().fields}

    def get(self, request):
        if not services.can_manage(request.user):
            return Response({"detail": "للمسؤول فقط."}, status=status.HTTP_403_FORBIDDEN)
        return Response(self._out())

    def put(self, request):
        s = _SettingsSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        services.save_settings(request.user, **s.validated_data)
        return Response(self._out())
