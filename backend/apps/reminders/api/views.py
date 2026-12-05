"""/api/v1/reminders/ — every object goes through services.get_viewable
(the creator and the people it is for)."""
from django.db.models import Q
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from .. import services
from ..models import Reminder


def _user_ref(u) -> dict:
    return {"id": str(u.id), "full_name": u.shown_name, "username": u.username}


def reminder_dict(r: Reminder, viewer) -> dict:
    content = services.content_of(r)
    targets = list(r.targets.select_related("user").order_by("user__full_name"))
    mine = next((t for t in targets if t.user_id == viewer.id), None)
    return {
        "id": str(r.id),
        "kind": r.kind,
        "title": content.get("title", ""),
        "details": content.get("details", ""),
        "at": r.at.isoformat(),
        "alerts": r.alerts or [],
        "repeat_minutes": r.repeat_minutes,
        "recurrence": r.recurrence,
        "created_by": _user_ref(r.created_by),
        "is_creator": r.created_by_id == viewer.id,
        "created_at": r.created_at.isoformat(),
        "cancelled_at": r.cancelled_at.isoformat() if r.cancelled_at else None,
        "mine": {
            "done_at": mine.done_at.isoformat() if mine.done_at else None,
            "next_at": mine.next_at.isoformat() if mine.next_at else None,
        } if mine else None,
        "people": [
            {"user": _user_ref(t.user), "done_at": t.done_at.isoformat() if t.done_at else None} for t in targets
        ],
    }


class CreateSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=[k for k, _ in Reminder.KINDS])
    title = serializers.CharField(max_length=services.MAX_TITLE)
    details = serializers.CharField(max_length=services.MAX_DETAILS, required=False, allow_blank=True, default="")
    at = serializers.DateTimeField()
    alerts = serializers.ListField(child=serializers.IntegerField(min_value=0), required=False, default=list)
    repeat_minutes = serializers.IntegerField(required=False, allow_null=True, default=None)
    recurrence = serializers.ChoiceField(choices=["none", "daily", "weekly"], required=False, default="none")
    user_ids = serializers.ListField(child=serializers.UUIDField(), required=False, default=list)
    include_me = serializers.BooleanField(required=False, default=True)


class CreateThrottle(SimpleRateThrottle):
    scope = "reminder_create"
    rate = "60/hour"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": str(request.user.pk)}


class ReminderListCreateView(APIView):
    """GET ?box=upcoming|done|created  ·  POST: a new reminder."""

    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        return [CreateThrottle()] if self.request.method == "POST" else []

    def get(self, request):
        box = request.query_params.get("box", "upcoming")
        me = request.user
        mine = Q(targets__user=me)
        qs = Reminder.objects.select_related("created_by").distinct()
        if box == "upcoming":
            # For me and not done, or set by me and still running — not cancelled.
            qs = qs.filter(cancelled_at__isnull=True).filter(
                Q(targets__user=me, targets__done_at__isnull=True) | Q(created_by=me, targets__done_at__isnull=True)
            ).order_by("at")
        elif box == "done":
            qs = qs.filter(Q(targets__user=me, targets__done_at__isnull=False) | Q(mine, cancelled_at__isnull=False)).order_by("-at")
        elif box == "created":
            qs = qs.filter(created_by=me).order_by("-created_at")
        else:
            raise ValidationError({"box": "upcoming | done | created"})
        return Response([reminder_dict(r, me) for r in qs[:300]])

    def post(self, request):
        s = CreateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        r = services.create(request.user, d, user_ids=d["user_ids"], include_me=d["include_me"])
        return Response(reminder_dict(r, request.user), status=status.HTTP_201_CREATED)


class ReminderDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, reminder_id):
        return Response(reminder_dict(services.get_viewable(request.user, reminder_id), request.user))


class DoneView(APIView):
    """POST {done: true|false}: «تمّت» (or back to not done) — for me only."""

    permission_classes = [IsAuthenticated]

    def post(self, request, reminder_id):
        r = services.get_viewable(request.user, reminder_id)
        services.mark_done(request.user, r, bool(request.data.get("done", True)))
        return Response(reminder_dict(r, request.user))


class CancelView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, reminder_id):
        r = services.get_viewable(request.user, reminder_id)
        services.cancel(request.user, r)
        return Response(reminder_dict(r, request.user))
