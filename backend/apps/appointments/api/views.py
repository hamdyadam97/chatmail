"""/api/v1/appointments/ — every appointment goes through services.get_viewable
(the requester, the host and the host's office manager). Free times show only
times: never what fills the rest of the host's day."""
from datetime import date

from django.db.models import Q
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from .. import services
from ..models import Appointment


def _user_ref(u) -> dict | None:
    if u is None:
        return None
    return {"id": str(u.id), "full_name": u.shown_name, "username": u.username}


def _job(user) -> str:
    from apps.org.models import EmployeeMembership

    m = (EmployeeMembership.objects.select_related("branch").filter(user=user, is_primary=True)
         .order_by("-started_on").first())
    if m is None:
        return user.position.name if user.position_id else ""
    position = user.position.name if user.position_id else m.job_title
    parts = [position, m.branch.name if m.branch_id else ""]
    return " · ".join(p for p in parts if p)


def _local(dt) -> str | None:
    """Times go out in the institutes' time (same form as the free times)."""
    return timezone.localtime(dt).isoformat() if dt else None


def appointment_dict(a: Appointment, viewer) -> dict:
    role = services.role_of(viewer, a)
    answering = role in ("host", "delegate")
    now = timezone.now()
    return {
        "id": str(a.id),
        "kind": a.kind,
        "status": a.status,
        "subject": services.subject_of(a),
        "start_at": _local(a.start_at),
        "end_at": _local(a.end_at),
        "proposed_start_at": _local(a.proposed_start_at),
        "host": _user_ref(a.host),
        "requester": _user_ref(a.requester),
        "requester_job": _job(a.requester) if answering else "",
        "decided_by": _user_ref(a.decided_by),
        "decided_at": a.decided_at.isoformat() if a.decided_at else None,
        "created_at": a.created_at.isoformat(),
        "role": role,
        "can_answer": answering and a.status in ("pending", "proposed"),
        "can_confirm": answering and a.status == "pending",
        "can_respond_proposal": role == "requester" and a.status == "proposed",
        "can_cancel": (role == "requester" and a.status in ("pending", "proposed", "confirmed") and a.end_at > now)
        or (answering and a.status == "confirmed" and a.start_at > now),
    }


def _profile_dict(user) -> dict:
    p = services.profile_for(user)
    return {
        "enabled": bool(p and p.enabled),
        "slot_minutes": p.slot_minutes if p else 30,
        "hours": p.hours if p else {},
        "kinds": p.kinds if p else [],
        "delegate": _user_ref(p.delegate) if p and p.delegate_id else None,
        "blocks": [
            {"id": str(b.id), "start_date": b.start_date.isoformat(), "end_date": b.end_date.isoformat(),
             "note": services.note_of(b)}
            for b in (p.blocks.filter(end_date__gte=timezone.localdate()) if p else [])
        ],
        "slot_choices": list(services.SLOT_CHOICES),
        # Whose requests I answer as office manager (shows «طلبات لي» even when I don't receive myself).
        "delegate_for": [_user_ref(u) for u in services.User.objects.filter(id__in=services.delegate_hosts(user))],
    }


class RequestThrottle(SimpleRateThrottle):
    scope = "appointment_request"
    rate = "30/hour"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": str(request.user.pk)}


class HostListView(APIView):
    """GET: who receives appointment requests (name, job, kinds, length)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response([
            {"user": _user_ref(p.user), "job": _job(p.user), "kinds": p.kinds, "slot_minutes": p.slot_minutes}
            for p in services.hosts(request.user)
        ])


class FreeSlotsView(APIView):
    """GET ?from=YYYY-MM-DD&days=N[&exclude=<appointment id>]: free times only."""

    permission_classes = [IsAuthenticated]

    def get(self, request, host_id):
        host = services.get_host(host_id)
        try:
            start = date.fromisoformat(request.query_params.get("from") or timezone.localdate().isoformat())
            days = int(request.query_params.get("days") or 14)
        except ValueError:
            raise ValidationError({"from": "YYYY-MM-DD"})
        exclude = request.query_params.get("exclude")
        if exclude:
            # Only whoever answers that appointment may look past its own hold (to propose).
            appt = services.get_viewable(request.user, exclude)
            if not services.can_answer(request.user, appt) or appt.host_id != host.id:
                exclude = None
        days_out = services.free_slots(host, start, days, exclude_id=exclude)
        return Response({
            "slot_minutes": services.profile_for(host).slot_minutes,
            "days": [{"date": d["date"].isoformat(), "slots": [s.isoformat() for s in d["slots"]]} for d in days_out],
        })


class CreateSerializer(serializers.Serializer):
    host_id = serializers.UUIDField()
    kind = serializers.ChoiceField(choices=services.KINDS)
    subject = serializers.CharField(max_length=services.MAX_SUBJECT)
    start_at = serializers.DateTimeField()


class AppointmentListCreateView(APIView):
    """GET ?box=mine|incoming[&state=open|upcoming|past] · POST: ask for a time."""

    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        return [RequestThrottle()] if self.request.method == "POST" else []

    def get(self, request):
        me = request.user
        box = request.query_params.get("box", "mine")
        qs = Appointment.objects.select_related("host", "requester", "decided_by")
        if box == "mine":
            qs = qs.filter(requester=me)
        elif box == "incoming":
            qs = qs.filter(Q(host=me) | Q(host_id__in=services.delegate_hosts(me)))
        else:
            raise ValidationError({"box": "mine | incoming"})
        state = request.query_params.get("state", "upcoming")
        now = timezone.now()
        if state == "open":
            qs = qs.filter(status__in=("pending", "proposed")).order_by("start_at")
        elif state == "upcoming":
            qs = qs.filter(status__in=Appointment.HOLDING, end_at__gt=now).order_by("start_at")
        elif state == "past":
            qs = qs.filter(Q(end_at__lte=now) | ~Q(status__in=Appointment.HOLDING)).order_by("-start_at")
        else:
            raise ValidationError({"state": "open | upcoming | past"})
        return Response([appointment_dict(a, me) for a in qs[:300]])

    def post(self, request):
        s = CreateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        a = services.request(request.user, d["host_id"], d["kind"], d["subject"], d["start_at"])
        return Response(appointment_dict(a, request.user), status=status.HTTP_201_CREATED)


class AppointmentDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, appt_id):
        return Response(appointment_dict(services.get_viewable(request.user, appt_id), request.user))


class AppointmentActionView(APIView):
    """POST …/<action>/: confirm · decline · propose {start_at} · accept · reject · cancel."""

    permission_classes = [IsAuthenticated]
    ACTIONS = {
        "confirm": services.confirm,
        "decline": services.decline,
        "accept": services.accept_proposal,
        "reject": services.reject_proposal,
        "cancel": services.cancel,
    }

    def post(self, request, appt_id, action):
        a = services.get_viewable(request.user, appt_id)
        if action == "propose":
            field = serializers.DateTimeField()
            raw = request.data.get("start_at")
            if not raw:
                raise ValidationError({"start_at": "اختر الوقت المقترح."})
            services.propose(request.user, a, field.to_internal_value(raw))
        elif action in self.ACTIONS:
            self.ACTIONS[action](request.user, a)
        else:
            raise ValidationError({"action": "unknown"})
        a.refresh_from_db()
        return Response(appointment_dict(a, request.user))


class SettingsView(APIView):
    """GET / PUT my receiving hours."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(_profile_dict(request.user))

    def put(self, request):
        services.update_profile(request.user, request.data)
        return Response(_profile_dict(request.user))


class BlockSerializer(serializers.Serializer):
    start_date = serializers.DateField()
    end_date = serializers.DateField()
    note = serializers.CharField(max_length=services.MAX_NOTE, required=False, allow_blank=True, default="")


class BlockListView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        s = BlockSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        services.add_block(request.user, d["start_date"], d["end_date"], d["note"])
        return Response(_profile_dict(request.user), status=status.HTTP_201_CREATED)


class BlockDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, block_id):
        services.remove_block(request.user, block_id)
        return Response(_profile_dict(request.user))
