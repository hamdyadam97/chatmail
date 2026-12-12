"""/api/v1/branch-audits/ — «طلبات التدقيق» للفروع.

Every request object goes through services.get_viewable (participants of its
correspondence only). Settings: the «أنواع الطلبات» administrators.
"""
from datetime import date, datetime, time

from django.conf import settings
from django.db.models import Q
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.correspondence.models import EncryptedAttachment
from apps.correspondence.services import correspondence_content, file_meta
from apps.org.models import Branch

from .. import services
from ..models import BranchAccountant, BranchAuditRequest

LIST_LIMIT = 200
STATUSES = ("open", "answered", "closed", "overdue")


def _user_ref(user) -> dict | None:
    if user is None:
        return None
    return {"id": str(user.id), "full_name": user.shown_name, "username": user.username}


def _branch_ref(branch) -> dict:
    return {"id": str(branch.id), "name": branch.name, "institute": branch.institute.name}


def _people(ids) -> list[dict]:
    by_id = {str(u.id): u for u in User.objects.filter(id__in=list(ids))}
    return [_user_ref(by_id[i]) for i in ids if i in by_id]


def _event_dict(e) -> dict:
    return {
        "id": str(e.id),
        "kind": e.kind,
        "actor": _user_ref(e.actor),
        "decision": e.decision,
        "amount": e.amount,
        "note": services.event_note(e),
        "files": [file_meta(f) for f in e.files.all()],
        "created_at": e.created_at.isoformat(),
    }


def request_dict(req: BranchAuditRequest, viewer, *, full: bool = False) -> dict:
    content = correspondence_content(req.correspondence) or {}
    now = timezone.now()
    out = {
        "id": str(req.id),
        "reference_number": req.correspondence.reference_number,
        "correspondence_id": str(req.correspondence_id),
        "title": content.get("subject", ""),
        "branch": _branch_ref(req.branch),
        "requested_by": _user_ref(req.requested_by),
        "status": req.status,
        "overdue": services.is_overdue(req, now),
        "due_at": req.due_at.isoformat() if req.due_at else None,
        "warnings": req.warnings,
        "created_at": req.created_at.isoformat(),
        "answered_at": req.answered_at.isoformat() if req.answered_at else None,
        "closed_at": req.closed_at.isoformat() if req.closed_at else None,
        "is_mine": req.requested_by_id == viewer.id,
    }
    if full:
        files = (EncryptedAttachment.objects.filter(correspondence=req.correspondence)
                 .select_related("stored_file").order_by("created_at"))
        out.update({
            "note": content.get("body", ""),
            "attachments": [file_meta(a.stored_file) for a in files],
            "recipients": _people(services.responder_ids(req)),
            "events": [_event_dict(e) for e in req.events.select_related("actor").prefetch_related("files")
                       .order_by("created_at")],
            "can_answer": services.can_answer(viewer, req),
            "can_close": services.can_close(viewer, req),
            "can_return": services.can_return(viewer, req),
            "can_decide": services.can_decide(viewer, req),
        })
    return out


def _uploads(request) -> list[tuple[bytes, str, str]]:
    uploads = request.FILES.getlist("files")
    if len(uploads) > services.MAX_FILES:
        raise ValidationError({"files": f"حتى {services.MAX_FILES} ملفات."})
    if sum(u.size for u in uploads) > settings.ENCRYPTED_ATTACHMENT_MAX_BYTES:
        raise ValidationError({"files": "مجموع الملفات أكبر من الحد المسموح."})
    return [(u.read(), u.name or "ملف", u.content_type or "application/octet-stream") for u in uploads]


class MetaView(APIView):
    """GET: what the viewer can do here (the nav item, the «جديد» button)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = request.user
        can_file = services.can_file(user)
        out = {
            "can_file": can_file,
            "is_executive": services.is_executive(user),
            "can_manage": services.can_manage(user),
            "can_report": services.can_report(user),
            "has_any": services.visible_to(user).exists(),
            "hours": services.config().hours,
            "branches": [],
        }
        if can_file:
            acc = {str(a.branch_id) for a in BranchAccountant.objects.filter(user__is_active=True)}
            for b in Branch.objects.filter(is_active=True).select_related("institute").order_by("institute__name", "name"):
                out["branches"].append({**_branch_ref(b), "has_manager": bool(services.branch_manager_ids(b)),
                                        "has_accountant": str(b.id) in acc})
        return Response(out)


class ListCreateView(APIView):
    """GET ?status=open|answered|closed|overdue&box=mine|branch|all
    POST multipart {branch_id, title, note?, files[]?}"""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        qs = services.visible_to(request.user)
        st = request.query_params.get("status", "")
        if st and st not in STATUSES:
            raise ValidationError({"status": "حالة غير معروفة."})
        if st == "overdue":
            qs = qs.filter(Q(overdue_at__isnull=False) | Q(due_at__lte=timezone.now()), status="open")
        elif st:
            qs = qs.filter(status=st)
        box = request.query_params.get("box", "")
        if box == "mine":
            qs = qs.filter(requested_by=request.user)
        elif box == "branch":
            qs = qs.exclude(requested_by=request.user)
        rows = list(qs.order_by("-created_at")[:LIST_LIMIT])
        return Response([request_dict(r, request.user) for r in rows])

    def post(self, request):
        req = services.file_audit(
            requester=request.user, branch_id=request.data.get("branch_id"), title=request.data.get("title", ""),
            note=request.data.get("note", ""), files=_uploads(request),
        )
        req = services.get_viewable(request.user, req.id)
        return Response(request_dict(req, request.user, full=True), status=status.HTTP_201_CREATED)


class DetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, req_id):
        req = services.get_viewable(request.user, req_id)
        return Response(request_dict(req, request.user, full=True))


class _DecideSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=list(services.DECISIONS))
    amount = serializers.IntegerField(required=False, allow_null=True, min_value=1, max_value=services.MAX_HOURS)
    note = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_NOTE)


class ActionView(APIView):
    """POST answer (multipart {note?, files[]?}) | close {note?} | return {note} | decide {decision, amount?, note?}"""
    permission_classes = [IsAuthenticated]

    def post(self, request, req_id, action):
        req = services.get_viewable(request.user, req_id)
        note = request.data.get("note", "")
        if action == "answer":
            services.answer(request.user, req, note=note, files=_uploads(request))
        elif action == "close":
            services.close(request.user, req, note=note)
        elif action == "return":
            services.return_to_branch(request.user, req, note=note)
        elif action == "decide":
            s = _DecideSerializer(data=request.data)
            s.is_valid(raise_exception=True)
            services.decide(request.user, req, decision=s.validated_data["decision"],
                            amount=s.validated_data.get("amount"), note=s.validated_data.get("note", ""))
        else:
            return Response({"detail": "إجراء غير معروف."}, status=status.HTTP_404_NOT_FOUND)
        req = services.get_viewable(request.user, req_id)
        return Response(request_dict(req, request.user, full=True))


class _SettingsSerializer(serializers.Serializer):
    hours = serializers.IntegerField(required=False, min_value=1, max_value=services.MAX_HOURS)
    filer_ids = serializers.ListField(child=serializers.UUIDField(), required=False, max_length=50)
    accountants = serializers.DictField(child=serializers.UUIDField(allow_null=True), required=False)


class SettingsView(APIView):
    """GET/PUT: who sends audit requests, the deadline, each branch's accountant."""
    permission_classes = [IsAuthenticated]

    def _out(self):
        cfg = services.config()
        acc = {str(a.branch_id): a.user for a in BranchAccountant.objects.select_related("user")}
        branches = []
        for b in Branch.objects.filter(is_active=True).select_related("institute").order_by("institute__name", "name"):
            branches.append({
                **_branch_ref(b),
                "accountant": _user_ref(acc.get(str(b.id))),
                "managers": _people(services.branch_manager_ids(b)),
            })
        return {"hours": cfg.hours, "filers": _people([str(i) for i in cfg.filer_ids]), "branches": branches}

    def get(self, request):
        if not services.can_manage(request.user):
            return Response({"detail": "للمسؤول فقط."}, status=status.HTTP_403_FORBIDDEN)
        return Response(self._out())

    def put(self, request):
        s = _SettingsSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        services.save_settings(
            request.user, hours=d.get("hours"),
            filer_ids=[str(i) for i in d["filer_ids"]] if "filer_ids" in d else None,
            accountants={k: (str(v) if v else None) for k, v in d.get("accountants", {}).items()},
        )
        return Response(self._out())


class ReportView(APIView):
    """GET ?month=YYYY-MM (default: this month): per-branch counts."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        raw = request.query_params.get("month") or timezone.localdate().strftime("%Y-%m")
        try:
            first = date.fromisoformat(f"{raw}-01")
        except ValueError:
            raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})
        nxt = date(first.year + (first.month == 12), first.month % 12 + 1, 1)
        tz = timezone.get_current_timezone()
        start = timezone.make_aware(datetime.combine(first, time.min), tz)
        end = timezone.make_aware(datetime.combine(nxt, time.min), tz)
        return Response({"month": raw, "rows": services.report(request.user, start=start, end=end)})
