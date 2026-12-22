"""/api/v1/branch-meetings/ — «اجتماعات الفروع».

Every meeting object goes through services.get_viewable (its members only).
Check-in and an in-branch start need the app (`X-Corr-Client: app`): the
location is read from the phone, used for the distance, and dropped.
"""
from datetime import date, timedelta

from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.api.views import is_app
from apps.accounts.models import User
from apps.branch_audits.services import branch_manager_ids
from apps.org.models import Branch

from .. import services
from ..models import (
    DEPARTMENTS,
    REMOTE_REASONS,
    BranchSite,
    DepartmentHead,
    MeetingAttendance,
    MeetingHoliday,
    MeetingLeave,
)


def _user_ref(user) -> dict | None:
    if user is None:
        return None
    return {"id": str(user.id), "full_name": user.shown_name, "username": user.username}


def _people(ids) -> list[dict]:
    by_id = {str(u.id): u for u in User.objects.filter(id__in=list(ids))}
    return [_user_ref(by_id[i]) for i in ids if i in by_id]


def _branch_ref(branch) -> dict:
    return {"id": str(branch.id), "name": branch.name, "institute": branch.institute.name}


def _iso(dt):
    return dt.isoformat() if dt else None


def meeting_dict(m, viewer) -> dict:
    now = services._now()
    open_ = services.is_open(m, now)
    w = services.window(m.date)
    heads = services.heads_of(m.branch)
    rows = list(MeetingAttendance.objects.filter(meeting=m).select_related("user").order_by("checked_at"))
    by_user = {str(a.user_id): a for a in rows}
    on_leave = services.on_leave_ids(heads, m.date)
    expected = []
    for uid, depts in heads.items():
        if uid == str(m.manager_id):
            continue
        a = by_user.get(uid)
        state = ("leave" if uid in on_leave and a is None else
                 "absent" if a is None and (m.closed_at or not open_) else
                 "pending" if a is None else a.kind)
        expected.append({"user_id": uid, "departments": depts, "state": state})
    people = {str(u.id): u for u in User.objects.filter(id__in=[e["user_id"] for e in expected])}
    for e in expected:
        e["user"] = _user_ref(people.get(e["user_id"]))
    items = {i.department: i for i in m.items.select_related("author")}
    mine = services.headed_departments(viewer, m.branch)
    is_manager = m.manager_id == viewer.id
    me = by_user.get(str(viewer.id))
    return {
        "id": str(m.id),
        "branch": _branch_ref(m.branch),
        "date": m.date.isoformat(),
        "status": m.status,
        "open": open_,
        "mode": m.mode,
        "remote_reason": m.remote_reason,
        "over_remote_limit": m.over_remote_limit,
        "manager": _user_ref(m.manager),
        "start_distance_m": m.start_distance_m,
        "started_at": _iso(m.started_at),
        "closed_at": _iso(m.closed_at),
        "closed_by_system": m.closed_by_system,
        "close_by": w["close"].isoformat(),
        "proofs": m.proofs if m.closed_at else sum(1 for a in rows if a.kind == "in_branch" and a.confirmed_at),
        "min_proofs": services.MIN_PROOFS,
        "absent": _people(m.absent_ids or []),
        "excused": _people(m.excused_ids or []),
        "expected": expected,
        "attendance": [{
            "user": _user_ref(a.user),
            "role": a.role,
            "kind": a.kind,
            "remote_reason": a.remote_reason,
            "over_remote_limit": a.over_remote_limit,
            "distance_m": a.distance_m,
            "checked_at": a.checked_at.isoformat(),
            "confirmed_at": _iso(a.confirmed_at),
            "objection": services.objection_text(a),
        } for a in rows],
        "items": [{
            "department": key,
            "label": label,
            "author": _user_ref(items[key].author) if key in items else None,
            **(services.item_body(items[key]) if key in items else {"done": "", "today": "", "blockers": ""}),
            "updated_at": _iso(items[key].updated_at) if key in items else None,
            "can_edit": open_ and services.can_write_item(viewer, m, key),
            "head": next((_user_ref(h.user) for h in DepartmentHead.objects.filter(branch=m.branch, department=key)
                          .select_related("user")), None),
        } for key, label in DEPARTMENTS],
        "decisions": services.decisions_text(m),
        "is_manager": is_manager,
        "my_departments": mine,
        "my_attendance": None if me is None else {"kind": me.kind, "confirmed_at": _iso(me.confirmed_at)},
        "can_close": open_ and is_manager,
        "can_check_in": open_ and not is_manager and me is None
                        and (bool(mine) or services.is_branch_employee(viewer, m.branch)),
        "can_confirm": open_ and me is not None,
    }


def _location(request):
    raw = request.data.get("location")
    return raw if isinstance(raw, dict) else None


class MetaView(APIView):
    """GET: whether the viewer has anything here (the nav item), and the labels."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = request.user
        cfg = services.config()
        cards = services.today_cards(user)
        return Response({
            "has_any": bool(cards) or services.can_manage(user),
            "can_manage": services.can_manage(user),
            "can_report": services.can_report(user),
            "window": {"start": cfg.window_start, "end": cfg.window_end, "remind_before": cfg.remind_before,
                       "close_grace": cfg.close_grace},
            "remote_days": cfg.remote_days,
            "departments": [{"key": k, "label": v} for k, v in DEPARTMENTS],
            "reasons": [{"key": k, "label": v} for k, v in REMOTE_REASONS],
        })


class TodayView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        day = services.local_today()
        return Response({"date": day.isoformat(), "working_day": services.is_working_day(day),
                         "cards": services.today_cards(request.user)})


class StartView(APIView):
    """POST {branch_id, mode: in_branch|remote, reason?, location?{latitude, longitude, accuracy, mocked}}"""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        m = services.start(
            request.user, branch_id=request.data.get("branch_id"), mode=request.data.get("mode", ""),
            reason=request.data.get("reason", ""), location=_location(request), from_app=is_app(request),
        )
        m = services.get_viewable(request.user, m.id)
        return Response(meeting_dict(m, request.user), status=status.HTTP_201_CREATED)


class DetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, meeting_id):
        m = services.get_viewable(request.user, meeting_id)
        return Response(meeting_dict(m, request.user))


class CodeView(APIView):
    """GET: the code now and the seconds it stays — the manager who started it, while open."""
    permission_classes = [IsAuthenticated]

    def get(self, request, meeting_id):
        m = services.get_viewable(request.user, meeting_id)
        if m.manager_id != request.user.id or not services.is_open(m):
            return Response({"detail": "الكود يظهر لمن بدأ الاجتماع وهو مفتوح."}, status=status.HTTP_403_FORBIDDEN)
        code, seconds = services.current_code(m)
        return Response({"code": code, "seconds": seconds})


class _ItemSerializer(serializers.Serializer):
    done = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_TEXT)
    today = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_TEXT)
    blockers = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_TEXT)


class ActionView(APIView):
    """POST check-in {code, mode, reason?, location?} | decisions {text} | confirm {objection?} | close
    | item {department, done?, today?, blockers?}"""
    permission_classes = [IsAuthenticated]

    def post(self, request, meeting_id, action):
        user = request.user
        if action == "check-in":
            m = services.get_for_check_in(user, meeting_id)
            services.check_in(user, m, code=request.data.get("code", ""), mode=request.data.get("mode", ""),
                              reason=request.data.get("reason", ""), location=_location(request), from_app=is_app(request))
            return Response(meeting_dict(services.get_viewable(user, meeting_id), user))
        m = services.get_viewable(user, meeting_id)
        if action == "item":
            s = _ItemSerializer(data=request.data)
            s.is_valid(raise_exception=True)
            services.write_item(user, m, str(request.data.get("department", "")), **s.validated_data)
        elif action == "decisions":
            services.write_decisions(user, m, str(request.data.get("text", "")))
        elif action == "confirm":
            services.confirm(user, m, objection=str(request.data.get("objection", "")))
        elif action == "close":
            services.close(user, m)
        else:
            return Response({"detail": "إجراء غير معروف."}, status=status.HTTP_404_NOT_FOUND)
        m = services.get_viewable(user, meeting_id)
        return Response(meeting_dict(m, user))


def _month(request) -> date:
    raw = request.query_params.get("month") or services.local_today().strftime("%Y-%m")
    try:
        return date.fromisoformat(f"{raw}-01")
    except ValueError:
        raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})


class ReportView(APIView):
    """GET ?month=YYYY-MM: per-branch counts for the month."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        month = _month(request)
        return Response({"month": month.strftime("%Y-%m"), "rows": services.report(request.user, month=month)})


class HistoryView(APIView):
    """GET ?branch=<id>&month=YYYY-MM: the branch's meetings the viewer is a member of."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from ..models import BranchMeeting, MeetingMember

        month = _month(request)
        qs = BranchMeeting.objects.filter(
            id__in=MeetingMember.objects.filter(user=request.user).values("meeting_id"),
            date__gte=month, date__lt=services.next_month(month),
        ).select_related("branch", "branch__institute", "manager").order_by("-date", "branch__name")
        branch = request.query_params.get("branch")
        if branch:
            qs = qs.filter(branch_id=branch)
        return Response([{
            "id": str(m.id), "branch": _branch_ref(m.branch), "date": m.date.isoformat(), "status": m.status,
            "mode": m.mode, "remote_reason": m.remote_reason, "over_remote_limit": m.over_remote_limit,
            "manager": _user_ref(m.manager), "proofs": m.proofs, "absent": len(m.absent_ids or []),
            "closed_by_system": m.closed_by_system,
        } for m in qs[:400]])


class _SiteSerializer(serializers.Serializer):
    enabled = serializers.BooleanField(required=False, default=False)
    latitude = serializers.FloatField(required=False, allow_null=True)
    longitude = serializers.FloatField(required=False, allow_null=True)
    radius_m = serializers.IntegerField(required=False, allow_null=True)


class _SettingsSerializer(serializers.Serializer):
    window_start = serializers.IntegerField(required=False)
    window_end = serializers.IntegerField(required=False)
    remind_before = serializers.IntegerField(required=False)
    close_grace = serializers.IntegerField(required=False)
    off_days = serializers.ListField(child=serializers.IntegerField(min_value=0, max_value=6), required=False, max_length=6)
    remote_days = serializers.IntegerField(required=False)
    absence_limit = serializers.IntegerField(required=False)
    radius_m = serializers.IntegerField(required=False)
    sites = serializers.DictField(child=_SiteSerializer(), required=False)
    heads = serializers.DictField(child=serializers.DictField(child=serializers.UUIDField(allow_null=True)), required=False)


def settings_payload() -> dict:
    cfg = services.config()
    sites = {str(s.branch_id): s for s in BranchSite.objects.all()}
    heads: dict[str, dict] = {}
    for h in DepartmentHead.objects.select_related("user"):
        heads.setdefault(str(h.branch_id), {})[h.department] = _user_ref(h.user)
    branches = []
    for b in Branch.objects.filter(is_active=True).select_related("institute").order_by("institute__name", "name"):
        s = sites.get(str(b.id))
        branches.append({
            **_branch_ref(b),
            "enabled": bool(s and s.enabled),
            "latitude": s.latitude if s else None,
            "longitude": s.longitude if s else None,
            "radius_m": s.radius_m if s else None,
            "managers": _people(branch_manager_ids(b)),
            "heads": heads.get(str(b.id), {}),
        })
    since = services.local_today() - timedelta(days=30)
    return {
        "window_start": cfg.window_start, "window_end": cfg.window_end, "remind_before": cfg.remind_before,
        "close_grace": cfg.close_grace, "off_days": cfg.off_days, "remote_days": cfg.remote_days,
        "absence_limit": cfg.absence_limit, "radius_m": cfg.radius_m,
        "branches": branches,
        "leaves": [{"id": str(lv.id), "user": _user_ref(lv.user), "start": lv.start.isoformat(), "end": lv.end.isoformat()}
                   for lv in MeetingLeave.objects.filter(end__gte=since).select_related("user").order_by("start")],
        "holidays": [{"id": str(h.id), "date": h.date.isoformat(), "label": h.label}
                     for h in MeetingHoliday.objects.filter(date__gte=since).order_by("date")],
    }


class SettingsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not services.can_manage(request.user):
            return Response({"detail": "للمسؤول والمدير التنفيذي فقط."}, status=status.HTTP_403_FORBIDDEN)
        return Response(settings_payload())

    def put(self, request):
        s = _SettingsSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = dict(s.validated_data)
        sites = d.pop("sites", None)
        heads = d.pop("heads", None)
        services.save_settings(
            request.user, values=d, sites=sites,
            heads={b: {k: (str(v) if v else None) for k, v in depts.items()} for b, depts in (heads or {}).items()},
        )
        return Response(settings_payload())


class _LeaveSerializer(serializers.Serializer):
    user_id = serializers.UUIDField()
    start = serializers.DateField()
    end = serializers.DateField()


class LeavesView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        s = _LeaveSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        services.add_leave(request.user, user_id=str(s.validated_data["user_id"]), start=s.validated_data["start"],
                           end=s.validated_data["end"])
        return Response(settings_payload(), status=status.HTTP_201_CREATED)


class LeaveDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, leave_id):
        services.remove_leave(request.user, leave_id)
        return Response(settings_payload())


class _HolidaySerializer(serializers.Serializer):
    date = serializers.DateField()
    label = serializers.CharField(required=False, allow_blank=True, max_length=120)


class HolidaysView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        s = _HolidaySerializer(data=request.data)
        s.is_valid(raise_exception=True)
        services.add_holiday(request.user, day=s.validated_data["date"], label=s.validated_data.get("label", ""))
        return Response(settings_payload(), status=status.HTTP_201_CREATED)


class HolidayDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, holiday_id):
        services.remove_holiday(request.user, holiday_id)
        return Response(settings_payload())
