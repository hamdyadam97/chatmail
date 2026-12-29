"""Employee administration: managed-user listing, memberships (add / end /
transfer / multi-branch), and remote session revocation.

Permissions (docs/phase1/05 §5.2):
  * listing/inspecting accounts — accounts.manage_users, scoped by the
    employee's primary membership unit;
  * memberships — org.manage_structure on every unit touched (a transfer
    needs it on both the source and the destination);
  * session revocation — accounts.manage_sessions (login only).

None of these paths reads or writes devices or crypto identities: account
administration stays technically separate from E2EE (SEC-08). Nothing here
exposes content, mailboxes or keys.
"""
import uuid

from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.services import log, request_context
from apps.authorization.services import active_assignments, grant_default_role, has_permission
from apps.org.models import Branch, Department, EmployeeMembership, Institute

from .. import tasks_sync
from ..models import User
from .services import revoke_all_user_sessions
from .user_views import _scope_unit_for_user


def _unit_of(m: EmployeeMembership):
    return m.department or m.branch or m.institute


def _membership_dict(m: EmployeeMembership) -> dict:
    return {
        "id": str(m.id),
        "institute": {"id": str(m.institute_id), "name": m.institute.name, "code": m.institute.code},
        "branch": {"id": str(m.branch_id), "name": m.branch.name, "code": m.branch.code} if m.branch_id else None,
        "department": {"id": str(m.department_id), "name": m.department.name, "code": m.department.code}
        if m.department_id
        else None,
        "job_title": m.job_title,
        "employment_type": m.employment_type,
        "is_primary": m.is_primary,
        "started_on": m.started_on.isoformat(),
        "ended_on": m.ended_on.isoformat() if m.ended_on else None,
        "is_current": m.ended_on is None or m.ended_on >= timezone.localdate(),
    }


def managed_user_dict(u: User) -> dict:
    memberships = sorted(u.memberships.all(), key=lambda m: (not m.is_primary, m.started_on))
    return {
        "id": str(u.id),
        "username": u.username,
        "first_name": u.first_name,
        "last_name": u.last_name,
        "full_name": u.full_name,
        "display_name": u.shown_name,
        "honorific": {"id": str(u.honorific_id), "name": u.honorific.name} if u.honorific_id else None,
        "position": {"id": str(u.position_id), "name": u.position.name} if u.position_id else None,
        "phone": u.phone,
        "optional_email": u.optional_email,
        "notify_email": u.notify_email,
        "is_active": u.is_active,
        "must_change_password": u.must_change_password,
        "mfa_enabled": u.mfa_enabled,
        "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
        "last_active_at": u.last_active_at.isoformat() if u.last_active_at else None,
        "created_at": u.created_at.isoformat(),
        "deactivated_at": u.deactivated_at.isoformat() if u.deactivated_at else None,
        "active_sessions": getattr(u, "active_sessions", None),
        "memberships": [_membership_dict(m) for m in memberships],
    }


def managed_scope_q(user) -> Q | None:
    """Q over users whose PRIMARY membership lies in a unit where `user` holds
    accounts.manage_users. None = nothing; Q() = everyone (central)."""
    q = None
    for a in active_assignments(user).filter(role__role_permissions__permission__code="accounts.manage_users"):
        if a.institute_id is None and a.branch_id is None and a.department_id is None:
            return Q()
        if a.department_id:
            part = Q(memberships__is_primary=True, memberships__department_id=a.department_id)
        elif a.branch_id:
            part = Q(memberships__is_primary=True, memberships__branch_id=a.branch_id)
        else:
            part = Q(memberships__is_primary=True, memberships__institute_id=a.institute_id)
        q = part if q is None else q | part
    return q



def _deliver_announcements(user, actor):
    """Joined a unit: announcements already published to it reach them too."""
    from apps.announcements.services import deliver_to_member

    deliver_to_member(user, actor=actor)

class _Pagination(PageNumberPagination):
    page_size = 25
    page_size_query_param = "page_size"
    max_page_size = 100


def filtered_managed_users(request):
    """The caller's managed users with the list filters (q, status, branch)."""
    scope = managed_scope_q(request.user)
    if scope is None:
        raise PermissionDenied("لا تملك صلاحية إدارة الحسابات.")
    # Permanently deleted accounts are only shells kept for others' records.
    qs = User.objects.filter(scope, purged_at__isnull=True).distinct()
    state = request.query_params.get("status", "all")
    if state == "active":
        qs = qs.filter(is_active=True)
    elif state == "inactive":
        qs = qs.filter(is_active=False)
    branch = (request.query_params.get("branch") or "").strip()
    if branch == "none":
        qs = qs.exclude(memberships__is_primary=True, memberships__branch__isnull=False)
    elif branch:
        try:
            qs = qs.filter(memberships__is_primary=True, memberships__branch_id=uuid.UUID(branch))
        except ValueError:
            raise ValidationError({"branch": "فرع غير صالح."})
    login = request.query_params.get("login", "")
    if login == "never":  # never signed in
        qs = qs.filter(last_login_at__isnull=True)
    elif login == "must_change":  # still on a temporary password
        qs = qs.filter(must_change_password=True)
    elif login == "done":  # signed in and chose their own password
        qs = qs.filter(last_login_at__isnull=False, must_change_password=False)
    elif login:
        raise ValidationError({"login": "never | must_change | done"})
    announcement = announcement_filter(request)
    if announcement is not None:
        from apps.announcements.models import AnnouncementRecipient

        from apps.announcements.services import COUNTED

        rows = AnnouncementRecipient.objects.filter(COUNTED, announcement=announcement)
        ack = request.query_params.get("ack", "")
        if ack == "yes":
            rows = rows.filter(acknowledged_at__isnull=False)
        elif ack == "no":
            rows = rows.filter(acknowledged_at__isnull=True)
        elif ack == "read":
            rows = rows.filter(read_at__isnull=False)
        elif ack == "unread":
            rows = rows.filter(read_at__isnull=True)
        elif ack:
            raise ValidationError({"ack": "yes | no | read | unread"})
        qs = qs.filter(id__in=rows.values("user_id"))
    term = (request.query_params.get("q") or "").strip()
    if term:
        qs = qs.filter(Q(full_name__icontains=term) | Q(username__icontains=term) | Q(phone__icontains=term))
    return qs


def announcement_filter(request):
    """?announcement=<id>: only its recipients — for someone who may follow that
    announcement's compliance (announcements.track_ack in its scope, or its
    publisher); the same gate as its compliance report. Never its content."""
    raw = (request.query_params.get("announcement") or "").strip()
    if not raw:
        return None
    from apps.announcements import services as announcements

    try:
        return announcements.get_trackable(request.user, uuid.UUID(raw))
    except ValueError:
        raise ValidationError({"announcement": "تعميم غير صالح."})


class ManagedUsersView(APIView):
    """GET /users/managed/?q=&status=active|inactive|all&branch=<id>|none
    &login=never|must_change|done&announcement=<id>&ack=yes|no|read|unread
    (branch = of the primary membership; "none" = no branch yet)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        qs = filtered_managed_users(request)
        now = timezone.now()
        qs = (
            qs.annotate(
                active_sessions=Count(
                    "sessions",
                    filter=Q(sessions__revoked_at__isnull=True, sessions__expires_at__gt=now),
                    distinct=True,
                )
            )
            .select_related("honorific", "position")
            .prefetch_related("memberships__institute", "memberships__branch", "memberships__department")
            .order_by("full_name", "username")
        )
        paginator = _Pagination()
        page = paginator.paginate_queryset(qs, request, view=self)
        items = [managed_user_dict(u) for u in page]
        announcement = announcement_filter(request)
        if announcement is not None:
            # Each listed employee's state for that announcement (read / acknowledged).
            from apps.announcements.models import AnnouncementRecipient

            states = {
                str(r.user_id): r
                for r in AnnouncementRecipient.objects.filter(announcement=announcement, user_id__in=[u.id for u in page])
            }
            for item in items:
                r = states.get(item["id"])
                item["announcement_state"] = {
                    "read_at": r.read_at.isoformat() if r and r.read_at else None,
                    "acknowledged_at": r.acknowledged_at.isoformat() if r and r.acknowledged_at else None,
                }
        return paginator.get_paginated_response(items)


def _get_target(request, user_id) -> User:
    target = User.objects.filter(id=user_id).first()
    if target is None:
        raise PermissionDenied("المستخدم غير موجود.")
    return target


def _require_structure(request, unit) -> None:
    if not has_permission(request.user, "org.manage_structure", unit=unit):
        raise PermissionDenied("لا تملك صلاحية إدارة الهيكل في هذه الوحدة.")


class MembershipInputSerializer(serializers.Serializer):
    institute = serializers.PrimaryKeyRelatedField(queryset=Institute.objects.all())
    branch = serializers.PrimaryKeyRelatedField(queryset=Branch.objects.all(), required=False, allow_null=True)
    department = serializers.PrimaryKeyRelatedField(
        queryset=Department.objects.all(), required=False, allow_null=True
    )
    job_title = serializers.CharField(max_length=128, required=False, allow_blank=True, default="")
    employment_type = serializers.ChoiceField(
        choices=[c for c, _ in EmployeeMembership.EMPLOYMENT_TYPES], default="full_time"
    )
    is_primary = serializers.BooleanField(default=False)
    started_on = serializers.DateField(required=False)


def _build_membership(target, data) -> EmployeeMembership:
    m = EmployeeMembership(
        user=target,
        institute=data["institute"],
        branch=data.get("branch"),
        department=data.get("department"),
        job_title=data.get("job_title", ""),
        employment_type=data.get("employment_type", "full_time"),
        is_primary=data.get("is_primary", False),
        started_on=data.get("started_on") or timezone.localdate(),
    )
    from django.core.exceptions import ValidationError as DjangoValidationError

    try:
        m.clean()
    except DjangoValidationError as exc:
        raise ValidationError(exc.message_dict)
    return m


def _audit(request, action, target, **metadata):
    log(actor=request.user, action=action, target_type="user", target_id=target.id,
        metadata=metadata, **request_context(request))


class MembershipsView(APIView):
    """GET (manage_users or structure on the user) / POST add membership."""

    permission_classes = [IsAuthenticated]

    def get(self, request, user_id):
        target = _get_target(request, user_id)
        if not (
            has_permission(request.user, "accounts.manage_users", unit=_scope_unit_for_user(target))
            or has_permission(request.user, "org.manage_structure", unit=_scope_unit_for_user(target))
        ):
            raise PermissionDenied("لا تملك صلاحية على هذا الحساب.")
        ms = target.memberships.select_related("institute", "branch", "department").order_by("-is_primary", "started_on")
        return Response([_membership_dict(m) for m in ms])

    def post(self, request, user_id):
        target = _get_target(request, user_id)
        s = MembershipInputSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        m = _build_membership(target, s.validated_data)
        _require_structure(request, _unit_of(m))
        with transaction.atomic():
            if m.is_primary:
                current = target.memberships.filter(is_primary=True).first()
                if current is not None:
                    _require_structure(request, _unit_of(current))
                    current.is_primary = False
                    current.save(update_fields=["is_primary"])
            m.save()
            if m.is_primary:
                grant_default_role(target, m.institute, granted_by=request.user, request=request)
            _deliver_announcements(target, request.user)
        _audit(request, "membership_added", target, membership_id=str(m.id), is_primary=m.is_primary)
        return Response({**_membership_dict(m), "tasks_sync": tasks_sync.send_users([target.id])},
                        status=status.HTTP_201_CREATED)


class MembershipDetailSerializer(serializers.Serializer):
    job_title = serializers.CharField(max_length=128, required=False, allow_blank=True)
    make_primary = serializers.BooleanField(required=False)
    end = serializers.BooleanField(required=False)


class MembershipDetailView(APIView):
    """PATCH: edit job title, make primary, or end (secondary memberships)."""

    permission_classes = [IsAuthenticated]

    def patch(self, request, user_id, membership_id):
        target = _get_target(request, user_id)
        m = target.memberships.select_related("institute", "branch", "department").filter(id=membership_id).first()
        if m is None:
            raise PermissionDenied("العضوية غير موجودة.")
        _require_structure(request, _unit_of(m))
        s = MembershipDetailSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        with transaction.atomic():
            if "job_title" in d:
                m.job_title = d["job_title"]
                m.save(update_fields=["job_title"])
            if d.get("make_primary") and not m.is_primary:
                if m.ended_on is not None:
                    if m.ended_on < timezone.localdate():
                        raise ValidationError({"make_primary": "لا تصبح عضوية منتهية رئيسية."})
                    # Still current (ends today or later — e.g. a transfer made by
                    # mistake today): making it primary again reopens it.
                    m.ended_on = None
                    m.save(update_fields=["ended_on"])
                current = target.memberships.filter(is_primary=True).first()
                if current is not None:
                    _require_structure(request, _unit_of(current))
                    current.is_primary = False
                    current.save(update_fields=["is_primary"])
                m.is_primary = True
                m.save(update_fields=["is_primary"])
                grant_default_role(target, m.institute, granted_by=request.user, request=request)
            if d.get("end"):
                if m.is_primary:
                    raise ValidationError({"end": "لا تُنهى العضوية الرئيسية مباشرة — استخدم النقل أو اجعل عضوية أخرى رئيسية."})
                m.ended_on = timezone.localdate()
                m.save(update_fields=["ended_on"])
        _audit(request, "membership_changed", target, membership_id=str(m.id),
               ops=sorted(k for k, v in d.items() if v not in (None, False)))
        return Response({**_membership_dict(m), "tasks_sync": tasks_sync.send_users([target.id])})


class BulkDepartmentView(APIView):
    """POST /users/managed/bulk-department/?<the list filters>  {ids: [...] | all: true, department: "المالية"}
    Each one gets the department of that meaning in the branch of their main membership,
    set on that membership (2026-12-27: the user's departments were never filled in). Those
    whose branch has no such department are counted, not changed. Then sent to the tasks system."""

    permission_classes = [IsAuthenticated]
    MAX_IDS = 5000

    def post(self, request):
        wanted = tasks_sync.department_name(str(request.data.get("department") or ""))
        if not wanted:
            raise ValidationError({"department": "اختر القسم."})
        users = filtered_managed_users(request)
        if request.data.get("all") is not True:
            ids = request.data.get("ids")
            if not isinstance(ids, list) or not ids or len(ids) > self.MAX_IDS:
                raise ValidationError({"ids": "حدد الموظفين."})
            try:
                users = users.filter(id__in=[uuid.UUID(str(i)) for i in ids])
            except ValueError:
                raise ValidationError({"ids": "معرّف غير صالح."})
        users = User.objects.filter(id__in=users.values("id"))  # plain queryset (the list's is distinct)
        today = timezone.localdate()
        memberships = (EmployeeMembership.objects
                       .filter(user_id__in=users.values("id"), is_primary=True, branch__isnull=False)
                       .filter(Q(ended_on__isnull=True) | Q(ended_on__gte=today))
                       .select_related("user", "branch", "institute", "department"))
        by_branch: dict = {}
        for d in Department.objects.filter(branch_id__in=memberships.values("branch_id")).order_by("created_at"):
            if tasks_sync.department_name(d.name) == wanted:
                by_branch.setdefault(d.branch_id, d)
        changed, missing, not_allowed, seen = [], 0, 0, set()
        with transaction.atomic():
            for m in memberships:
                seen.add(m.user_id)
                dept = by_branch.get(m.branch_id)
                if dept is None:
                    missing += 1
                    continue
                if m.department_id == dept.id:
                    continue
                if not (has_permission(request.user, "org.manage_structure", unit=dept)
                        and has_permission(request.user, "org.manage_structure", unit=_unit_of(m))):
                    not_allowed += 1
                    continue
                m.department = dept
                m.save(update_fields=["department"])
                changed.append(m.user)
        for user in changed:
            _deliver_announcements(user, request.user)
        no_branch = users.exclude(id__in=seen).count()
        log(actor=request.user, action="users_department_bulk_set", target_type="user", target_id=None,
            metadata={"count": len(changed), "missing": missing, "no_branch": no_branch, "not_allowed": not_allowed,
                      "all": request.data.get("all") is True},
            **request_context(request))
        sync = tasks_sync.send_users([u.id for u in changed]) if changed else None
        return Response({"changed": len(changed), "no_department": missing, "no_branch": no_branch,
                         "not_allowed": not_allowed, "tasks_sync": sync})


class TransferView(APIView):
    """POST: end the primary membership today and open a new primary one."""

    permission_classes = [IsAuthenticated]

    def post(self, request, user_id):
        target = _get_target(request, user_id)
        s = MembershipInputSerializer(data={**request.data, "is_primary": True})
        s.is_valid(raise_exception=True)
        new = _build_membership(target, s.validated_data)
        current = target.memberships.filter(is_primary=True).select_related("institute", "branch", "department").first()
        _require_structure(request, _unit_of(new))
        if current is not None:
            _require_structure(request, _unit_of(current))
        with transaction.atomic():
            if current is not None:
                current.is_primary = False
                current.ended_on = timezone.localdate()
                current.save(update_fields=["is_primary", "ended_on"])
            new.save()
            grant_default_role(target, new.institute, granted_by=request.user, request=request)
            _deliver_announcements(target, request.user)
        _audit(request, "employee_transferred", target,
               from_membership=str(current.id) if current else None, to_membership=str(new.id))
        return Response({**_membership_dict(new), "tasks_sync": tasks_sync.send_users([target.id])},
                        status=status.HTTP_201_CREATED)


class RevokeSessionsView(APIView):
    """Sign the user out everywhere (login sessions only — devices and keys
    are untouched; revoking a device is the user's own E2EE action)."""

    permission_classes = [IsAuthenticated]

    def post(self, request, user_id):
        target = _get_target(request, user_id)
        if not has_permission(request.user, "accounts.manage_sessions", unit=_scope_unit_for_user(target)):
            raise PermissionDenied("لا تملك صلاحية إدارة جلسات هذا الحساب.")
        count = revoke_all_user_sessions(target, reason="admin_revoked")
        _audit(request, "sessions_revoked_by_admin", target, count=count)
        return Response({"revoked": count})



class EmployeeImportView(APIView):
    """POST /users/import/ (multipart: file, apply=0|1, create_branches=0|1,
    include_test=0|1) — preview, then create, employees from a spreadsheet
    (apps.accounts.employee_import). Each row is created only where the caller
    holds accounts.manage_users on its branch (central for branch-less rows);
    creating missing branches needs central org.manage_structure. The
    temporary passwords appear once in the apply response, never in the audit."""

    permission_classes = [IsAuthenticated]
    MAX_BYTES = 5 * 1024 * 1024

    def get_parsers(self):
        from rest_framework.parsers import MultiPartParser

        return [MultiPartParser()]

    def post(self, request):
        from .. import employee_import as imp

        if managed_scope_q(request.user) is None:
            raise PermissionDenied("لا تملك صلاحية إدارة الموظفين.")
        flag = lambda k: str(request.data.get(k, "")).lower() in ("1", "true")  # noqa: E731
        create_branches = flag("create_branches")
        if create_branches and not has_permission(request.user, "org.manage_structure", unit=None):
            raise PermissionDenied("إنشاء الفروع يحتاج صلاحية إدارة الهيكل المركزية.")
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": "ارفع ملف Excel."})
        if upload.size > self.MAX_BYTES:
            raise ValidationError({"file": "الملف أكبر من 5 ميجابايت."})
        try:
            records = imp.read_records(upload)
        except imp.ImportError_ as exc:
            raise ValidationError({"file": str(exc)})

        def allowed(branch):
            return has_permission(request.user, "accounts.manage_users", unit=branch)

        rows, new_branches = imp.plan(records, include_test=flag("include_test"),
                                      create_branches=create_branches, allowed=allowed)
        applied = flag("apply")
        new_branch_names = [f"{b.name} ({b.institute.name})" for b in new_branches.values() if b._state.adding]
        created = 0
        if applied:
            created = imp.apply(rows, new_branches, admin=request.user, via="employees_page",
                                request_ctx=request_context(request))
        out = [
            {
                "name": p["name"], "username": p["username"], "branch": p["branch"],
                "branch_matched": p["branch_obj"].name if p["branch_obj"] is not None else None,
                "status": p["status"],
                "will_create": p["status"] in (imp.CREATE, imp.CREATE_NO_BRANCH),
                "created": p.get("password") is not None,
                **({"temp_password": p["password"]} if p.get("password") and not p.get("shared_password") else {}),
            }
            for p in rows
        ]
        shared = next((p["password"] for p in rows if p.get("shared_password")), None)
        return Response({
            "applied": applied, "created": created, "rows": out, "shared_temp_password": shared,
            "new_branches": new_branch_names,
            "tasks_sync": tasks_sync.send_users([p["user_id"] for p in rows if p.get("user_id")]) if created else None,
        })


class EmployeeImportTemplateView(APIView):
    """GET /users/import/template/ — an empty spreadsheet with the columns."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from django.http import HttpResponse

        from ..employee_import import template_workbook

        if managed_scope_q(request.user) is None:
            raise PermissionDenied("لا تملك صلاحية إدارة الموظفين.")
        import io

        buf = io.BytesIO()
        template_workbook().save(buf)
        response = HttpResponse(buf.getvalue(),
                                content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        response["Content-Disposition"] = 'attachment; filename="employees-template.xlsx"'
        response["Cache-Control"] = "no-store"
        return response


class ManagedUsersPdfView(APIView):
    """GET /users/managed/export/pdf/ — the filtered list as a printable PDF:
    name, workplace, sign-in state (and the chosen announcement's state).
    Same filters, scope and gates as the list. Audited."""

    permission_classes = [IsAuthenticated]

    LOGIN_LABELS = {"never": "لم يدخلوا بعد", "must_change": "لم يغيّروا كلمة المرور", "done": "دخلوا وغيّروا كلمة المرور"}
    ACK_LABELS = {"yes": "أقرّوا", "no": "لم يقرّوا", "read": "اطّلعوا", "unread": "لم يطّلعوا"}

    def get(self, request):
        from django.http import HttpResponse

        from .. import employees_pdf

        qs = (
            filtered_managed_users(request)
            .prefetch_related("memberships__institute", "memberships__branch", "memberships__department")
            .order_by("full_name", "username")
        )
        announcement = announcement_filter(request)
        states = {}
        if announcement is not None:
            from apps.announcements.models import AnnouncementRecipient

            states = {r.user_id: r for r in AnnouncementRecipient.objects.filter(announcement=announcement)}
        header = ["الاسم", "جهة العمل", "الحالة"]
        widths = [0.32, 0.43, 0.25]
        if announcement is not None:
            header.append("التعميم")
            widths = [0.28, 0.36, 0.18, 0.18]
        rows = []
        by_branch: dict[tuple, list] = {}
        for u in qs.iterator(chunk_size=500):
            m = next((m for m in u.memberships.all() if m.is_primary), None)
            row = [u.shown_name, employees_pdf.workplace(m), employees_pdf.sign_in_state(u)]
            if announcement is not None:
                row.append(employees_pdf.announcement_state(states.get(u.id)))
            rows.append(row)
            by_branch.setdefault(employees_pdf.group_key(m), []).append(row)
        # Grouped by branch (user decision 2026-11-29): each branch under its band, names sorted inside.
        groups = [(key[2], by_branch[key]) for key in sorted(by_branch)]

        lines = [f"التاريخ: {timezone.localtime().strftime('%Y-%m-%d %H:%M')}   ·   العدد: {len(rows)}"]
        branch = (request.query_params.get("branch") or "").strip()
        if branch == "none":
            lines.append("الفرع: بلا فرع")
        elif branch:
            from apps.org.models import Branch

            b = Branch.objects.filter(id=branch).first()
            if b:
                lines.append(f"الفرع: {b.name}")
        login = request.query_params.get("login", "")
        if login in self.LOGIN_LABELS:
            lines.append(f"الدخول: {self.LOGIN_LABELS[login]}")
        if announcement is not None:
            ack = request.query_params.get("ack", "")
            pub = announcement.publisher.shown_name
            lines.append(f"التعميم: {announcement.reference_number} — {pub}"
                         + (f" — {self.ACK_LABELS[ack]}" if ack in self.ACK_LABELS else ""))
        if len(groups) > 1:
            lines.append(f"الفروع: {len(groups)}")
        data = employees_pdf.build(title="الموظفون", lines=lines, header=header, widths=widths, groups=groups)
        log(actor=request.user, action="employees_exported", target_type="user", target_id=None,
            metadata={"format": "pdf", "count": len(rows), "status": request.query_params.get("status", "all"),
                      "branch": branch, "filtered": bool(request.query_params.get("q")), "login": login,
                      "announcement": str(announcement.id) if announcement else None,
                      "ack": request.query_params.get("ack", "")},
            **request_context(request))
        response = HttpResponse(data, content_type="application/pdf")
        response["Content-Disposition"] = 'attachment; filename="employees.pdf"'
        response["Cache-Control"] = "no-store"
        return response


class ManagedUsersExportView(APIView):
    """GET /users/managed/export/ — the same filtered list as .xlsx (same
    scope as the page; account data only, no content). Audited."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        import io

        import openpyxl
        from django.http import HttpResponse

        qs = (
            filtered_managed_users(request)
            .select_related("honorific", "position")
            .prefetch_related("memberships__institute", "memberships__branch", "memberships__department")
            .order_by("full_name", "username")
        )
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "الموظفون"
        ws.sheet_view.rightToLeft = True
        # Same first columns as the import template, so the file can be re-imported.
        header = ["الاسم", "اسم المستخدم", "الفرع", "المعهد", "القسم", "اللقب", "المنصب", "الجوال",
                  "البريد الإلكتروني", "الحالة", "آخر دخول", "تاريخ الإنشاء", "آخر نشاط"]
        announcement = announcement_filter(request)
        states = {}
        if announcement is not None:
            from apps.announcements.models import AnnouncementRecipient

            header += [f"اطلع على {announcement.reference_number}", f"أقر بـ {announcement.reference_number}"]
            states = {r.user_id: r for r in AnnouncementRecipient.objects.filter(announcement=announcement)}
        ws.append(header)

        def when(dt):
            return timezone.localtime(dt).strftime("%Y-%m-%d %H:%M") if dt else "لا"

        count = 0
        for u in qs.iterator(chunk_size=500):
            m = next((m for m in u.memberships.all() if m.is_primary), None)
            state = ("بانتظار تغيير كلمة المرور" if u.must_change_password else "نشط") if u.is_active else "معطّل"
            values = [
                u.full_name or f"{u.first_name} {u.last_name}".strip(), u.username,
                m.branch.name if m and m.branch_id else "", m.institute.name if m else "",
                m.department.name if m and m.department_id else "", u.honorific.name if u.honorific_id else "", u.position_label,
                u.phone or "", u.optional_email or "", state,
                timezone.localtime(u.last_login_at).strftime("%Y-%m-%d %H:%M") if u.last_login_at else "",
                timezone.localtime(u.created_at).strftime("%Y-%m-%d"),
                timezone.localtime(u.last_active_at).strftime("%Y-%m-%d %H:%M") if u.last_active_at else "",
            ]
            if announcement is not None:
                r = states.get(u.id)
                values += [when(r.read_at if r else None), when(r.acknowledged_at if r else None)]
            ws.append([str(v) for v in values])
            for cell in ws[ws.max_row]:
                cell.data_type = "s"  # text only — no formula injection from names
            count += 1
        for col, width in zip("ABCDEFGHIJKLMNO", (30, 24, 28, 28, 22, 22, 16, 28, 24, 18, 14, 22, 18, 22, 22)):
            ws.column_dimensions[col].width = width
        log(actor=request.user, action="employees_exported", target_type="user", target_id=None,
            metadata={"count": count, "status": request.query_params.get("status", "all"),
                      "branch": request.query_params.get("branch", ""), "filtered": bool(request.query_params.get("q")),
                      "login": request.query_params.get("login", ""),
                      "announcement": str(announcement.id) if announcement else None,
                      "ack": request.query_params.get("ack", "")},
            **request_context(request))
        buf = io.BytesIO()
        wb.save(buf)
        response = HttpResponse(buf.getvalue(),
                                content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        response["Content-Disposition"] = 'attachment; filename="employees.xlsx"'
        response["Cache-Control"] = "no-store"
        return response
