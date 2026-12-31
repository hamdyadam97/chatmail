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

from .. import (ai_compare, class_visits, employee_evals, marketers, month_report, services, visits, week_eval,
               weekly, wka, wka_analysis, wka_spec, wka_submit)
from ..models import (
    DEPARTMENTS,
    FIELD_KINDS,
    REMOTE_REASONS,
    BranchSite,
    ClassVisit,
    DepartmentHead,
    MeetingAttendance,
    MeetingHoliday,
    MeetingLeave,
    MeetingWitness,
    QualityFollower,
    ReportField,
)

DEPT_LABEL = dict(DEPARTMENTS)


def _field_ref(f) -> dict:
    return {"id": str(f.id), "department": f.department, "label": f.label, "kind": f.kind, "required": f.required,
            "attach": f.attach, "allow_none": f.allow_none, "scope": "branch" if f.branch_id else "shared",
            "program": f.program}


def action_dict(a, m, viewer) -> dict:
    manager = str(a.branch_id) in services.managed_branch_ids(viewer)
    return {
        "id": str(a.id),
        "date": a.meeting.date.isoformat(),
        "department": a.department,
        "text": weekly.action_text(a),
        "status": a.status,
        "created_by": _user_ref(a.created_by),
        "done_at": _iso(a.done_at),
        "done_by": _user_ref(a.done_by) if a.done_by_id else None,
        "carried": a.meeting_id != m.id,
        "can_done": a.status == "open" and weekly.can_settle_action(viewer, a),
        "can_manage": manager,
        # «إنشاء مهمة» on it: who was asked and whether the task was created — no notes.
        "orders": [{"id": str(o.id), "assignee": _user_ref(o.assignee), "status": o.status,
                    "mine": viewer.id in (o.ordered_by_id, o.assignee_id)}
                   for o in a.task_orders.exclude(status="replaced").select_related("assignee").order_by("created_at")],
        "can_order": manager and a.status == "open",
    }


def item_dict(m, key, item, fields, *, viewer, open_, is_manager, head, metas=None) -> dict:
    """One department's report: while open, the current fields with the saved
    values (and any saved value of a field removed since); once closed, the
    item's own copy only. Each box carries its files' names (`metas`)."""
    saved = services.item_values(item) if item else []
    metas = metas if metas is not None else (services.item_file_metas([item]) if item else {})

    def box_files(v):
        return [metas[i] for i in (v or {}).get("files") or [] if i in metas]

    def none_mark(v):
        return {"reason": v["none"], "note": v.get("none_note", "")} if (v or {}).get("none") else None
    by_field = {v.get("field_id"): v for v in saved if v.get("field_id")}
    can_fields = open_ and services.can_edit_fields(viewer, key, m.branch)
    rows = []
    if open_:
        for f in fields:
            v = by_field.get(str(f.id), {})
            rows.append({**_field_ref(f), "value": v.get("value", ""), "files": box_files(v), "none": none_mark(v),
                         "can_remove": can_fields and not f.program
                         and (f.branch_id is not None or services.can_manage(viewer))})
        live = {str(f.id) for f in fields}
        extra = [v for v in saved if v.get("field_id") not in live and (v.get("value") or v.get("files"))]
    else:
        extra = saved
    for v in extra:
        rows.append({"id": v.get("field_id") or "", "department": key, "label": v.get("label", ""),
                     "kind": v.get("kind", "text"), "required": False, "attach": "none", "allow_none": False,
                     "scope": "removed" if open_ else "saved",
                     "value": v.get("value", ""), "files": box_files(v), "none": none_mark(v), "can_remove": False})
    return {
        "department": key,
        "label": DEPT_LABEL[key],
        "author": _user_ref(item.author) if item else None,
        "head": head,
        "fields": rows,
        "written": item is not None,
        "updated_at": _iso(item.updated_at) if item else None,
        "approved_at": _iso(item.approved_at) if item else None,
        "approved_by": _user_ref(item.approved_by) if item and item.approved_by_id else None,
        "review": services.review_text(item) if item else "",
        "can_edit": open_ and services.can_write_item(viewer, m, key),
        "can_approve": open_ and is_manager and item is not None,
        "can_add_field": can_fields,
    }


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
    items = {i.department: i for i in m.items.select_related("author", "approved_by")}
    metas = services.item_file_metas(items.values())
    mine = services.headed_departments(viewer, m.branch)
    is_manager = m.manager_id == viewer.id
    fields = services.active_fields(m.branch)
    head_of = {h.department: _user_ref(h.user) for h in DepartmentHead.objects.filter(branch=m.branch).select_related("user")}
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
        "items": [item_dict(m, key, items.get(key), fields.get(key, []), viewer=viewer, open_=open_,
                            is_manager=is_manager, head=head_of.get(key), metas=metas)
                  for key in services.shown_departments(m.branch, items)],
        "decisions": services.decisions_text(m),
        "actions": [action_dict(a, m, viewer) for a in weekly.meeting_actions(m, now)],
        "can_add_action": weekly.can_add_action(viewer, m, now),
        "is_manager": is_manager,
        "my_departments": mine,
        "my_attendance": None if me is None else {"kind": me.kind, "confirmed_at": _iso(me.confirmed_at)},
        "can_close": open_ and is_manager,
        "can_check_in": open_ and not is_manager and me is None
                        and (bool(mine) or services.is_witness(viewer, m.branch)),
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
            "has_any": bool(cards) or services.can_manage(user) or wka.can_open_any(user),
            "can_manage": services.can_manage(user),
            "can_report": services.can_report(user),
            "can_wka": wka.can_open_any(user),
            "can_wka_config": wka.can_configure(user),
            "can_wka_analysis": wka.can_analyze(user),
            "can_class_visits": bool(class_visits.branches_for(user)),
            "can_marketers": bool(marketers.branches_for(user)),
            "can_employee_evals": bool(employee_evals.branches_for(user)),
            "window": {"start": cfg.window_start, "end": cfg.window_end, "remind_before": cfg.remind_before,
                       "close_grace": cfg.close_grace},
            "remote_days": cfg.remote_days,
            "departments": [{"key": k, "label": v} for k, v in DEPARTMENTS],
            "field_kinds": [{"key": k, "label": v} for k, v in FIELD_KINDS],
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
        if m.manager_id != request.user.id:
            return Response({"detail": "الكود يظهر لمن بدأ الاجتماع وهو مفتوح."}, status=status.HTTP_403_FORBIDDEN)
        if not services.is_open(m):
            # A poll racing the close: no code any more, and no error for the manager's screen.
            return Response({"code": None, "seconds": 0})
        code, seconds = services.current_code(m)
        return Response({"code": code, "seconds": seconds})


class _ItemSerializer(serializers.Serializer):
    department = serializers.ChoiceField(choices=[k for k, _ in DEPARTMENTS])
    values = serializers.DictField(child=serializers.CharField(allow_blank=True, max_length=services.MAX_TEXT),
                                   required=False, default=dict)
    # {field_id: [file ids from /attachments/]}; left out by an older app = keep the saved files.
    files = serializers.DictField(child=serializers.ListField(child=serializers.UUIDField(),
                                                              max_length=services.MAX_BOX_FILES),
                                  required=False)
    # {field_id: {reason, note?}}: «مفيش جديد» on the box.
    none = serializers.DictField(child=serializers.DictField(), required=False, default=dict)

    def validate_values(self, value):
        if len(value) > 2 * services.MAX_FIELDS:
            raise serializers.ValidationError("خانات كثيرة.")
        return value

    def validate_none(self, value):
        if len(value) > 2 * services.MAX_FIELDS:
            raise serializers.ValidationError("خانات كثيرة.")
        return value

    def validate_files(self, value):
        if len(value) > 2 * services.MAX_FIELDS:
            raise serializers.ValidationError("خانات كثيرة.")
        return {k: [str(i) for i in v] for k, v in value.items()}


class _ApproveSerializer(serializers.Serializer):
    department = serializers.ChoiceField(choices=[k for k, _ in DEPARTMENTS])
    note = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_TEXT, default="")


class ActionView(APIView):
    """POST check-in {code, mode, reason?, location?} | decisions {text} | confirm {objection?} | close
    | item {department, values: {field_id: value}} | approve {department, note?}
    | add-action {text, department?}"""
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
            services.write_item(user, m, s.validated_data["department"], values=s.validated_data["values"],
                                files=s.validated_data.get("files"), none=s.validated_data["none"])
        elif action == "approve":
            s = _ApproveSerializer(data=request.data)
            s.is_valid(raise_exception=True)
            services.approve_item(user, m, s.validated_data["department"], note=s.validated_data["note"])
        elif action == "decisions":
            services.write_decisions(user, m, str(request.data.get("text", "")))
        elif action == "add-action":
            weekly.add_action(user, m, text=str(request.data.get("text", ""))[:weekly.MAX_ACTION + 10],
                              department=str(request.data.get("department", "") or ""))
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
    quality = serializers.DictField(child=serializers.ListField(child=serializers.UUIDField(), max_length=10), required=False)
    witnesses = serializers.DictField(child=serializers.ListField(child=serializers.UUIDField(), max_length=30), required=False)


def settings_payload() -> dict:
    cfg = services.config()
    sites = {str(s.branch_id): s for s in BranchSite.objects.all()}
    heads: dict[str, dict] = {}
    for h in DepartmentHead.objects.select_related("user"):
        heads.setdefault(str(h.branch_id), {})[h.department] = _user_ref(h.user)
    quality: dict[str, list] = {}
    for q in QualityFollower.objects.select_related("user").order_by("created_at"):
        quality.setdefault(str(q.branch_id), []).append(_user_ref(q.user))
    witnesses: dict[str, list] = {}
    for w in MeetingWitness.objects.select_related("user").order_by("created_at"):
        witnesses.setdefault(str(w.branch_id), []).append(_user_ref(w.user))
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
            "quality": quality.get(str(b.id), []),
            "witnesses": witnesses.get(str(b.id), []),
        })
    since = services.local_today() - timedelta(days=30)
    return {
        "window_start": cfg.window_start, "window_end": cfg.window_end, "remind_before": cfg.remind_before,
        "close_grace": cfg.close_grace, "off_days": cfg.off_days, "remote_days": cfg.remote_days,
        "absence_limit": cfg.absence_limit, "radius_m": cfg.radius_m,
        "branches": branches,
        "fields": [_field_ref(f) for f in ReportField.objects.filter(active=True, branch__isnull=True)
                   .order_by("department", "order", "created_at")],
        "leaves": [{"id": str(lv.id), "user": _user_ref(lv.user), "start": lv.start.isoformat(), "end": lv.end.isoformat()}
                   for lv in MeetingLeave.objects.filter(end__gte=since).select_related("user").order_by("start")],
        "holidays": [{"id": str(h.id), "date": h.date.isoformat(), "label": h.label}
                     for h in MeetingHoliday.objects.filter(date__gte=since).order_by("date")],
        "programs": month_report.programs(cfg),
    }


class SettingsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not services.can_manage(request.user):
            return Response({"detail": "للمسؤول والمدير التنفيذي فقط."}, status=status.HTTP_403_FORBIDDEN)
        return Response({**settings_payload(), "can_assign": services.can_assign(request.user)})

    def put(self, request):
        s = _SettingsSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = dict(s.validated_data)
        sites = d.pop("sites", None)
        heads = d.pop("heads", None)
        quality = d.pop("quality", None)
        witnesses = d.pop("witnesses", None)
        services.save_settings(
            request.user, values=d, sites=sites,
            heads={b: {k: (str(v) if v else None) for k, v in depts.items()} for b, depts in (heads or {}).items()},
            quality={b: [str(u) for u in ids] for b, ids in (quality or {}).items()},
            witnesses={b: [str(u) for u in ids] for b, ids in (witnesses or {}).items()},
        )
        return Response({**settings_payload(), "can_assign": services.can_assign(request.user)})


class MonthDetailView(APIView):
    """GET ?branch=<id>&month=YYYY-MM: «تقرير الشهر المفصّل» of one branch — the
    members of its meetings that month; a head sees their department only."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        raw = request.query_params.get("branch")
        branch = Branch.objects.select_related("institute").filter(id=raw).first() if _is_uuid(raw) else None
        if branch is None:
            raise ValidationError({"branch": "اختر الفرع."})
        return Response(month_report.detail(request.user, branch, _month(request)))


class ProgramsView(APIView):
    """GET ?month=YYYY-MM: the marketing programmes per branch the viewer follows
    (their whole month); PUT {programs: [{key?, label}]}: the list (administrators)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(month_report.programs_overview(request.user, _month(request)))

    def put(self, request):
        items = request.data.get("programs") if isinstance(request.data, dict) else None
        return Response({"programs": month_report.save_programs(request.user, items)})


class ProgramTargetsView(APIView):
    """PUT {branch_id, month: YYYY-MM, targets: {programme: number | null}}: the
    month's registration targets — the branch manager or the executive."""
    permission_classes = [IsAuthenticated]

    def put(self, request):
        d = request.data if isinstance(request.data, dict) else {}
        branch = Branch.objects.filter(id=d.get("branch_id"), is_active=True).first() if _is_uuid(d.get("branch_id")) else None
        if branch is None:
            raise ValidationError({"branch_id": "اختر الفرع."})
        try:
            month = date.fromisoformat(f"{d.get('month')}-01")
        except (TypeError, ValueError):
            raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})
        month_report.save_targets(request.user, branch, month, d.get("targets"))
        return Response({"programs": month_report.program_stats(branch, month)})


def _is_uuid(raw) -> bool:
    import uuid

    try:
        uuid.UUID(str(raw))
        return True
    except ValueError:
        return False


class MeetingActionView(APIView):
    """POST {status: done | open | dropped}: a follow-up item — «تمت» by the branch
    manager or the head of its department; reopen / drop by the manager."""
    permission_classes = [IsAuthenticated]

    def post(self, request, action_id):
        a = weekly.settle_action(request.user, action_id, status=str(request.data.get("status", "")))
        return Response({"id": str(a.id), "status": a.status})


class _ActionOrderSerializer(serializers.Serializer):
    assignee_id = serializers.UUIDField()
    performer_id = serializers.UUIDField(required=False, allow_null=True)
    note = serializers.CharField(required=False, allow_blank=True, max_length=4000)


class MeetingActionOrderView(APIView):
    """POST {assignee_id, performer_id?, note?}: «إنشاء مهمة» on a follow-up item —
    the branch manager; it is a regular order of «إنشاء مهمة» (deadlines, «تم إنشاء المهمة»)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, action_id):
        from apps.task_orders import services as task_orders

        s = _ActionOrderSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        order = task_orders.give_action_order(
            request.user, action_id=action_id, assignee_id=str(d["assignee_id"]),
            performer_id=str(d["performer_id"]) if d.get("performer_id") else None, note=d.get("note", ""),
        )
        return Response({"id": str(order.id), "status": order.status}, status=status.HTTP_201_CREATED)


def _week(request) -> date:
    raw = request.query_params.get("week") or services.local_today().isoformat()
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise ValidationError({"week": "الأسبوع بصيغة YYYY-MM-DD."})


class WeeklyOverviewView(APIView):
    """GET ?week=YYYY-MM-DD: per branch, counts only (who may see the monthly report)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        start = weekly.week_of(_week(request))
        cfg = services.config()
        return Response({"week_start": start.isoformat(), "week_end": (start + timedelta(days=6)).isoformat(),
                         "rows": weekly.overview(request.user, week=start),
                         "evaluation": {"weights": week_eval.weights(cfg), "alert": week_eval.alert_line(cfg),
                                        "parts": [{"key": k, "label": label} for k, label, _w in week_eval.PARTS],
                                        "can_edit": services.can_manage(request.user)}})


class WeekEvalConfigView(APIView):
    """PUT {weights?: {part: 0–100}, alert?: 1–100}: «تقييم الأسبوع» (the executive and the administrators)."""
    permission_classes = [IsAuthenticated]

    def put(self, request):
        d = request.data or {}
        return Response(week_eval.save_config(request.user, weights_=d.get("weights"), alert=d.get("alert")))


class WeeklyView(APIView):
    """GET ?branch=<id>&week=YYYY-MM-DD: the branch's weekly report (members of the week's meetings)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        r = weekly.get_report(request.user, branch_id=request.query_params.get("branch"), week=_week(request))
        return Response(weekly.report_payload(r, request.user))


class WeeklyDetailView(APIView):
    """GET the report; PUT {notes}: the manager's notes before submitting."""
    permission_classes = [IsAuthenticated]

    def get(self, request, report_id):
        r = weekly.get_report(request.user, report_id=report_id)
        return Response(weekly.report_payload(r, request.user))

    def put(self, request, report_id):
        r = weekly.get_report(request.user, report_id=report_id)
        weekly.save_notes(request.user, r, str(request.data.get("notes", ""))[:weekly.MAX_NOTES + 10])
        return Response(weekly.report_payload(weekly.get_report(request.user, report_id=report_id), request.user))


class WeeklySubmitView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, report_id):
        r = weekly.get_report(request.user, report_id=report_id)
        weekly.submit(request.user, r)
        return Response(weekly.report_payload(weekly.get_report(request.user, report_id=report_id), request.user))


class _FieldSerializer(serializers.Serializer):
    department = serializers.ChoiceField(choices=[k for k, _ in DEPARTMENTS])
    label = serializers.CharField(max_length=services.MAX_LABEL)
    kind = serializers.ChoiceField(choices=[k for k, _ in FIELD_KINDS], default="text")
    required = serializers.BooleanField(required=False, default=False)
    attach = serializers.ChoiceField(choices=["none", "optional", "required"], required=False, default="none")
    allow_none = serializers.BooleanField(required=False, default=True)
    branch_id = serializers.UUIDField(required=False, allow_null=True)


class FieldsView(APIView):
    """POST {department, label, kind, required?, branch_id?}: a report field —
    shared (no branch, the administrators) or the branch's own (its manager or
    that department's head)."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        s = _FieldSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        f = services.add_field(request.user, department=d["department"], label=d["label"], kind=d["kind"],
                               required=d["required"], attach=d["attach"], allow_none=d["allow_none"],
                               branch_id=str(d["branch_id"]) if d.get("branch_id") else None)
        return Response(_field_ref(f), status=status.HTTP_201_CREATED)


class FieldDetailView(APIView):
    """PATCH {attach?, allow_none?}: «إرفاق ملف» of the box and whether «مفيش جديد»
    is allowed. DELETE: hide the field from new reports (past reports keep it)."""
    permission_classes = [IsAuthenticated]

    def patch(self, request, field_id):
        allow = request.data.get("allow_none")
        f = services.update_field(request.user, field_id,
                                  attach=str(request.data["attach"]) if "attach" in request.data else None,
                                  allow_none=None if allow is None else allow in (True, "true", "1", 1))
        return Response(_field_ref(f))

    def delete(self, request, field_id):
        f = services.remove_field(request.user, field_id)
        return Response(_field_ref(f))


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


# --- «معيار WKA» --------------------------------------------------------------------------

def _month(request) -> date:
    raw = request.query_params.get("month") or services.local_today().strftime("%Y-%m")
    try:
        return date.fromisoformat(f"{raw}-01")
    except ValueError:
        raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})


class WkaOverviewView(APIView):
    """GET ?month=YYYY-MM: the branches the viewer may open — scores only."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        month = _month(request)
        return Response({"month": month.strftime("%Y-%m"), "trial": wka.config().trial,
                         "rows": wka.overview(request.user, month=month)})


class WkaAnalysisView(APIView):
    """GET ?month=YYYY-MM: «تحليل الأداء» — every branch beside its previous months,
    for the executives and the system administrators; with their AI analyses."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        month = _month(request)
        if month > services.next_month(services.local_today()):
            raise ValidationError({"month": "لا يُحلَّل شهر بعد الشهر القادم."})
        data = wka_analysis.analyse(request.user, month)
        return Response({**data, "ai_enabled": wka_analysis.ai_enabled(),
                         "analyses": wka_analysis.my_analyses(request.user, month)})


class WkaAnalysisPdfView(APIView):
    """GET ?month=YYYY-MM[&ai=<id>]: «تحليل الأداء» as a PDF (with one of my
    finished AI write-ups of that month, if chosen)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from urllib.parse import quote

        from django.http import HttpResponse

        month = _month(request)
        pdf, name = wka_analysis.export_pdf(request.user, month, request.query_params.get("ai") or None)
        response = HttpResponse(pdf, content_type="application/pdf")
        response["Content-Disposition"] = (f'attachment; filename="wka-analysis-{month:%Y-%m}.pdf"; '
                                           f"filename*=UTF-8''{quote(name)}")
        response["Cache-Control"] = "no-store"
        return response


class WkaAnalysisSendView(APIView):
    """POST {month, to_ids, cc_ids?, note?, ai?}: the same PDF as a new correspondence."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        body = request.data or {}
        raw = str(body.get("month") or "")
        try:
            month = date.fromisoformat(f"{raw}-01")
        except ValueError:
            raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})
        to_ids, cc_ids = body.get("to_ids") or [], body.get("cc_ids") or []
        if not isinstance(to_ids, list) or not isinstance(cc_ids, list) or len(to_ids) + len(cc_ids) > 50:
            raise ValidationError({"to_ids": "قائمة المستلمين غير صالحة."})
        c = wka_analysis.send_pdf(request.user, month, to_ids=to_ids, cc_ids=cc_ids,
                                  note=str(body.get("note") or ""), ai_id=body.get("ai") or None)
        return Response({"correspondence_id": str(c.id), "reference_number": c.reference_number},
                        status=status.HTTP_201_CREATED)


class WkaAiView(APIView):
    """POST {month: "YYYY-MM"}: «حلّل بالذكاء الاصطناعي» — starts it (in the
    background) and returns it pending; GET <id> while it runs."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        raw = str((request.data or {}).get("month") or "")
        try:
            month = date.fromisoformat(f"{raw}-01")
        except ValueError:
            raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})
        row = wka_analysis.start(request.user, month)
        return Response(wka_analysis.analysis_dict(row), status=status.HTTP_201_CREATED)


class CompareView(APIView):
    """GET ?kind=weeks|months&periods=a,b[&branches=id,id]: the numbers side by
    side (no model) — the page draws its charts from them; with whether the AI
    is on and my recent comparisons."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        q = request.query_params
        kind, starts, ids = ai_compare.parse(q.get("kind"), q.get("periods") or "", q.get("branches") or "")
        return Response({"data": ai_compare.dataset(request.user, kind, starts, ids),
                         "ai_enabled": wka_analysis.ai_enabled(), "comparisons": ai_compare.mine(request.user)})


class CompareAiView(APIView):
    """POST {kind, periods: [...], branches: [...]}: «قارن بالذكاء الاصطناعي» —
    starts it (in the background) and returns it pending; GET <id> while it runs."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        body = request.data or {}
        row = ai_compare.start(request.user, body.get("kind"), body.get("periods") or [], body.get("branches") or [])
        return Response(ai_compare.as_dict(row), status=status.HTTP_201_CREATED)


class CompareAiDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, comparison_id):
        return Response(ai_compare.as_dict(ai_compare.get(request.user, comparison_id)))


class WkaAiDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, analysis_id):
        return Response(wka_analysis.analysis_dict(wka_analysis.get_analysis(request.user, analysis_id)))


class WkaView(APIView):
    """GET ?branch=<id>&month=YYYY-MM: the branch's WKA of the month (opened —
    and joined — by its managers, regional managers and the executives)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        w = wka.get_month(request.user, branch_id=request.query_params.get("branch"), month=_month(request))
        return Response(wka.payload(w, request.user))


class WkaDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, wka_id):
        return Response(wka.payload(wka.get_month(request.user, wka_id=wka_id), request.user))


class WkaEditView(APIView):
    """PUT values {values: {key: number|null}} (the manager) | targets {targets:
    {key: number|null}} | off {off: [keys]} (the executive).
    POST submit {password} (the manager signs the pledge) | reopen {reason}
    (the executive)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, wka_id, action):
        w = wka.get_month(request.user, wka_id=wka_id)
        if action == "submit":
            wka_submit.submit(request.user, w, password=str(request.data.get("password") or ""))
        elif action == "reopen":
            wka_submit.reopen(request.user, w, reason=str(request.data.get("reason") or ""))
        else:
            return Response({"detail": "إجراء غير معروف."}, status=status.HTTP_404_NOT_FOUND)
        return Response(wka.payload(wka.get_month(request.user, wka_id=wka_id), request.user))

    def put(self, request, wka_id, action):
        w = wka.get_month(request.user, wka_id=wka_id)
        data = request.data.get(action)
        if action in ("values", "targets"):
            if not isinstance(data, dict) or len(data) > 500:
                raise ValidationError({action: "قيم غير صالحة."})
            (wka.save_values if action == "values" else wka.save_targets)(request.user, w, data)
        elif action == "off":
            if not isinstance(data, list) or len(data) > 200:
                raise ValidationError({"off": "قائمة غير صالحة."})
            wka.save_off(request.user, w, data)
        else:
            return Response({"detail": "إجراء غير معروف."}, status=status.HTTP_404_NOT_FOUND)
        return Response(wka.payload(wka.get_month(request.user, wka_id=wka_id), request.user))


class WkaProofsView(APIView):
    """POST multipart {section, files[]}: «كشف إثبات» for a section (the manager)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, wka_id):
        from django.conf import settings as dj

        w = wka.get_month(request.user, wka_id=wka_id)
        uploads = request.FILES.getlist("files")
        if len(uploads) > wka.MAX_PROOFS:
            raise ValidationError({"files": f"حتى {wka.MAX_PROOFS} ملفات."})
        if sum(u.size for u in uploads) > dj.ENCRYPTED_ATTACHMENT_MAX_BYTES:
            raise ValidationError({"files": "مجموع الملفات أكبر من الحد المسموح."})
        files = [(u.read(), u.name or "ملف", u.content_type or "application/octet-stream") for u in uploads]
        wka.add_proofs(request.user, w, str(request.data.get("section", "")), files)
        return Response(wka.payload(wka.get_month(request.user, wka_id=wka_id), request.user),
                        status=status.HTTP_201_CREATED)


class WkaProofDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, wka_id, proof_id):
        w = wka.get_month(request.user, wka_id=wka_id)
        wka.remove_proof(request.user, w, proof_id)
        return Response(wka.payload(wka.get_month(request.user, wka_id=wka_id), request.user))


def _visit_at(raw):
    from django.utils.dateparse import parse_datetime

    try:
        at = parse_datetime(str(raw or "").strip())
    except ValueError:
        at = None
    if at is None:
        raise ValidationError({"at": "حدد موعد الزيارة (تاريخ ووقت)."})
    return at if timezone.is_aware(at) else timezone.make_aware(at)


class WkaVisitsView(APIView):
    """POST {at, mode: in_person|remote, link?}: the executive schedules a
    supervisory visit in the month."""
    permission_classes = [IsAuthenticated]

    def post(self, request, wka_id):
        w = wka.get_month(request.user, wka_id=wka_id)
        visits.schedule(request.user, w, at=_visit_at(request.data.get("at")),
                        mode=str(request.data.get("mode", "")), link=str(request.data.get("link") or ""))
        return Response(wka.payload(wka.get_month(request.user, wka_id=wka_id), request.user),
                        status=status.HTTP_201_CREATED)


class WkaVisitActionView(APIView):
    """POST record {minutes?, score, file?[]} (json or multipart — the executive
    or their office) | respond {comment?} (the branch manager) | cancel."""
    permission_classes = [IsAuthenticated]

    def post(self, request, visit_id, action):
        from apps.approvals import receipts

        v = visits.get_visit(request.user, visit_id)
        if action == "record":
            uploads = [*request.FILES.getlist("file"), *request.FILES.getlist("files")]
            if len(uploads) > receipts.MAX_FILES:
                raise ValidationError({"file": f"حتى {receipts.MAX_FILES} ملفات للمحضر."})
            if sum(u.size for u in uploads) > receipts.MAX_TOTAL_BYTES:
                raise ValidationError({"file": "مجموع الملفات أكبر من 25 م.ب."})
            visits.record(request.user, v, minutes=str(request.data.get("minutes") or ""),
                          score=request.data.get("score"), files=[(u.read(), u.name or "") for u in uploads])
        elif action == "respond":
            visits.respond(request.user, v, comment=str(request.data.get("comment") or ""))
        elif action == "cancel":
            visits.cancel(request.user, v)
        else:
            return Response({"detail": "إجراء غير معروف."}, status=status.HTTP_404_NOT_FOUND)
        return Response(wka.payload(wka.get_month(request.user, wka_id=v.wka_id), request.user))


def wka_config_payload() -> dict:
    cfg = wka.config()
    office = User.objects.filter(id__in=wka.office_ids(cfg)).order_by("full_name")
    return {"trial": cfg.trial, "programs": wka.programs(cfg), "tunable": wka_spec.tunable(*wka.model(cfg)),
            "office": [_user_ref(u) for u in office],
            "defaults": {t["key"]: t["value"] for t in wka_spec.tunable(*wka_spec.tree(wka.programs(cfg)))}}


class WkaConfigView(APIView):
    """GET/PUT {overrides?: {key: number}, programs?: [{key?, label}], trial?}:
    the model's standards and weights (the executive and the administrators)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not wka.can_configure(request.user):
            return Response({"detail": "للمدير التنفيذي والمسؤول فقط."}, status=status.HTTP_403_FORBIDDEN)
        return Response(wka_config_payload())

    def put(self, request):
        overrides, programs = request.data.get("overrides"), request.data.get("programs")
        if overrides is not None and not isinstance(overrides, dict):
            raise ValidationError({"overrides": "قيم غير صالحة."})
        if programs is not None and not isinstance(programs, list):
            raise ValidationError({"programs": "قائمة غير صالحة."})
        trial = request.data.get("trial")
        office = request.data.get("office")
        if office is not None and not isinstance(office, list):
            raise ValidationError({"office": "قائمة غير صالحة."})
        wka.save_config(request.user, overrides=overrides, programs_=programs,
                        trial=None if trial is None else bool(trial), office_=office)
        return Response(wka_config_payload())



# --- «زيارات الفصول» ----------------------------------------------------------------------

def _class_page(request, branch, month=None):
    return class_visits.page(request.user, branch, month or services.local_today())


class ClassVisitsView(APIView):
    """GET ?branch=&month=: the branches the viewer follows and one branch's month
    (trainers, visits, today's suggestion, the progress WKA counts).
    POST {branch, trainer, date, scores: {item: 1–5}, course?, present?, notes?}: a visit."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        branches = class_visits.branches_for(request.user)
        listed = [{"id": str(b.id), "name": b.name, "institute": b.institute.name} for b in branches]
        wanted = request.query_params.get("branch")
        if wanted:
            branch = class_visits.get_branch(request.user, wanted)
        elif branches:
            branch = branches[0]
        else:
            return Response({"branches": [], "page": None})
        return Response({"branches": listed, "page": _class_page(request, branch, _month(request))})

    def post(self, request):
        d = request.data or {}
        branch = class_visits.get_branch(request.user, d.get("branch"))
        class_visits.record(request.user, branch, trainer_id=d.get("trainer"), day=d.get("date"),
                            scores=d.get("scores"), course=d.get("course", ""), present=d.get("present"),
                            notes=d.get("notes", ""))
        return Response(_class_page(request, branch), status=status.HTTP_201_CREATED)


class ClassVisitDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, visit_id):
        v = ClassVisit.objects.select_related("branch").filter(id=visit_id).first()
        class_visits.delete_visit(request.user, visit_id)
        return Response(_class_page(request, v.branch))


class TrainersView(APIView):
    """POST {branch, name}: add a trainer to the branch's list."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        d = request.data or {}
        branch = class_visits.get_branch(request.user, d.get("branch"))
        class_visits.add_trainer(request.user, branch, d.get("name", ""))
        return Response(_class_page(request, branch), status=status.HTTP_201_CREATED)


class TrainerDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, trainer_id):
        t = class_visits.remove_trainer(request.user, trainer_id)
        return Response(_class_page(request, t.branch))


class ClassVisitConfigView(APIView):
    """PUT {items?: [{key?, label}], target?}: the visit form and the visits a trainer needs a month."""
    permission_classes = [IsAuthenticated]

    def put(self, request):
        d = request.data or {}
        return Response(class_visits.save_config(request.user, items=d.get("items"), target_=d.get("target")))


# --- «أرقام المسوقين» ----------------------------------------------------------------------

def _week_param(raw) -> date:
    try:
        return date.fromisoformat(str(raw)) if raw else services.local_today()
    except ValueError:
        raise ValidationError({"week": "التاريخ بصيغة YYYY-MM-DD."})


class MarketersView(APIView):
    """GET ?branch=&week=YYYY-MM-DD: the branches the viewer follows and one branch's
    week (each marketer's figures, the month so far, targets, scores).
    POST {branch, name}: add a marketer."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        branches = marketers.branches_for(request.user)
        listed = [{"id": str(b.id), "name": b.name, "institute": b.institute.name} for b in branches]
        wanted = request.query_params.get("branch")
        if wanted:
            branch = marketers.get_branch(request.user, wanted)
        elif branches:
            branch = branches[0]
        else:
            return Response({"branches": [], "page": None})
        week = _week_param(request.query_params.get("week"))
        return Response({"branches": listed, "page": marketers.page(request.user, branch, week)})

    def post(self, request):
        d = request.data or {}
        branch = marketers.get_branch(request.user, d.get("branch"))
        marketers.add_marketer(request.user, branch, d.get("name", ""))
        return Response(marketers.page(request.user, branch, services.local_today()), status=status.HTTP_201_CREATED)


class MarketerDetailView(APIView):
    """DELETE: off the list. PUT {week, values} | {month, targets}: a week's figures or the month's targets."""
    permission_classes = [IsAuthenticated]

    def delete(self, request, marketer_id):
        m = marketers.remove_marketer(request.user, marketer_id)
        return Response(marketers.page(request.user, m.branch, services.local_today()))

    def put(self, request, marketer_id):
        d = request.data or {}
        if "targets" in d:
            m = marketers.save_targets(request.user, marketer_id, d.get("month"), d.get("targets"))
            week = _week_param(d.get("week")) if d.get("week") else date.fromisoformat(f"{d.get('month')}-01")
        else:
            m = marketers.save_week(request.user, marketer_id, d.get("week"), d.get("values"))
            week = _week_param(d.get("week"))
        return Response(marketers.page(request.user, m.branch, week))


class MarketerConfigView(APIView):
    """PUT {items: [{key?, label}]}: the figures each marketer reports (the executive)."""
    permission_classes = [IsAuthenticated]

    def put(self, request):
        return Response({"metrics": marketers.save_config(request.user, items=(request.data or {}).get("items"))})


def _month_param(raw) -> date:
    if not raw:
        return services.month_start(services.local_today())
    try:
        return services.month_start(date.fromisoformat(f"{raw}-01"))
    except ValueError:
        raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})


class EmployeeEvalsView(APIView):
    """GET ?branch=&month=YYYY-MM: the branches the viewer evaluates or approves
    in (with what waits for them) and one branch's month.
    POST {branch, month, employee, scores, notes, submit?}: write (and send for approval)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = request.user
        branches = employee_evals.branches_for(user)
        listed = [{"id": str(b.id), "name": b.name, "institute": b.institute.name,
                   "pending": employee_evals.pending_count(user, b)} for b in branches]
        wanted = request.query_params.get("branch")
        if wanted:
            branch = employee_evals.get_branch(user, wanted)
        elif branches:
            branch = next((b for b, x in zip(branches, listed) if x["pending"]), branches[0])
        else:
            return Response({"branches": [], "page": None})
        month = _month_param(request.query_params.get("month"))
        return Response({"branches": listed, "page": employee_evals.page(user, branch, month)})

    def post(self, request):
        d = request.data or {}
        branch = employee_evals.get_branch(request.user, d.get("branch"))
        ev = employee_evals.save(request.user, branch, employee_id=d.get("employee"), month=d.get("month"),
                                 scores=d.get("scores") or {}, notes=d.get("notes", ""))
        if d.get("submit"):
            employee_evals.submit(request.user, ev)
        return Response(employee_evals.page(request.user, branch, ev.month))


class EmployeeEvalActionView(APIView):
    """POST {action: submit|approve|return|send, reason?}; DELETE: a draft."""
    permission_classes = [IsAuthenticated]

    def post(self, request, eval_id):
        ev = employee_evals.get_readable(request.user, eval_id)
        d = request.data or {}
        action = d.get("action")
        if action == "submit":
            ev = employee_evals.submit(request.user, ev)
        elif action == "approve":
            ev = employee_evals.approve(request.user, ev)
        elif action == "return":
            ev = employee_evals.return_(request.user, ev, reason=d.get("reason", ""))
        elif action == "send":
            ev = employee_evals.send(request.user, ev)
        else:
            raise ValidationError({"action": "إجراء غير معروف."})
        return Response(employee_evals.page(request.user, ev.branch, ev.month))

    def delete(self, request, eval_id):
        ev = employee_evals.get_readable(request.user, eval_id)
        branch, month = ev.branch, ev.month
        employee_evals.delete(request.user, ev)
        return Response(employee_evals.page(request.user, branch, month))


class EmployeeEvalConfigView(APIView):
    """PUT {items: [{key?, label, weight}]}: the evaluation's items (the executive)."""
    permission_classes = [IsAuthenticated]

    def put(self, request):
        return Response({"criteria": employee_evals.save_config(request.user, items=(request.data or {}).get("items"))})
