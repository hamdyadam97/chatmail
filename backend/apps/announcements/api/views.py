"""/api/v1/announcements/ — content gates: publisher + declared recipients;
compliance gates: publisher + announcements.track_ack in the target unit."""
from rest_framework import serializers, status
from rest_framework.exceptions import ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

import base64

from .. import services, violations_report
from apps.org.labels import with_units

from ..models import Announcement, AnnouncementRecipient


def _user_ref(u) -> dict:
    return {"id": str(u.id), "full_name": u.shown_name, "username": u.username}


def _target_label(a) -> dict:
    if a.target_type == "branches":
        from apps.org.models import Branch

        names = list(Branch.objects.filter(id__in=a.target_branch_ids).order_by("name").values_list("name", flat=True))
        return {"type": a.target_type, "id": None, "name": "، ".join(names)}
    unit = a.target_department or a.target_branch or a.target_institute
    return {"type": a.target_type, "id": str(unit.id) if unit else None, "name": unit.name if unit else None}


def announcement_dict(a: Announcement, viewer, row=None) -> dict:
    data = {
        "id": str(a.id),
        "reference_number": a.reference_number,
        "publisher": _user_ref(a.publisher),
        "target": _target_label(a),
        "priority": a.priority,
        "requires_ack": a.requires_ack,
        "ack_due_at": a.ack_due_at.isoformat() if a.ack_due_at else None,
        "ack_penalty": a.ack_penalty,
        "status": a.status,
        "created_at": a.created_at.isoformat(),
        "published_at": a.published_at.isoformat() if a.published_at else None,
        "withdrawn_at": a.withdrawn_at.isoformat() if a.withdrawn_at else None,
        "recipient_count": services.counted_recipients(a).count(),
        "is_publisher": a.publisher_id == viewer.id,
        "can_track": services.can_track(viewer, a),
        "content_hash": base64.b64encode(bytes(a.content_hash)).decode() if a.content_hash else None,
        "content": services.announcement_content(a, viewer),
        "attachments": services.attachments(a, viewer),
        "mine": None,
    }
    if row is not None:
        data["mine"] = {
            "delivered_at": row.delivered_at.isoformat() if row.delivered_at else None,
            "read_at": row.read_at.isoformat() if row.read_at else None,
            "acknowledged_at": row.acknowledged_at.isoformat() if row.acknowledged_at else None,
            # The executive's copy: read only — no acknowledgement asked.
            "observer": row.observer,
        }
    return data


class _Pagination(PageNumberPagination):
    page_size = 25
    max_page_size = 100
    page_size_query_param = "page_size"


class PublishSerializer(serializers.Serializer):
    target_type = serializers.ChoiceField(choices=[c for c, _ in Announcement.TARGETS])
    target_id = serializers.UUIDField(required=False, allow_null=True, default=None)
    user_ids = serializers.ListField(child=serializers.UUIDField(), required=False, default=list, max_length=1000)
    branch_ids = serializers.ListField(child=serializers.UUIDField(), required=False, default=list, max_length=500)
    priority = serializers.ChoiceField(choices=[c for c, _ in Announcement.PRIORITIES], default="normal")
    requires_ack = serializers.BooleanField(default=True)
    ack_due_at = serializers.DateTimeField(required=False, allow_null=True, default=None)
    ack_penalty = serializers.BooleanField(default=False)
    sender_membership_id = serializers.UUIDField(required=False, allow_null=True, default=None)
    client_ref = serializers.UUIDField()
    title = serializers.CharField(max_length=300)
    body = serializers.CharField(max_length=50_000, allow_blank=True, default="", trim_whitespace=False)
    attachment_ids = serializers.ListField(child=serializers.UUIDField(), required=False, default=list, max_length=20)


class AnnouncementListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        box = request.query_params.get("box", "received")
        paginator = _Pagination()
        if box == "received":
            rows = (
                AnnouncementRecipient.objects.filter(user=request.user, announcement__status__in=["published", "withdrawn"])
                .select_related("announcement__publisher", "announcement__thread", "announcement__content_message",
                                "announcement__target_institute", "announcement__target_branch",
                                "announcement__target_department")
                .order_by("-announcement__published_at")
            )
            if request.query_params.get("pending_ack") == "1":
                rows = rows.filter(acknowledged_at__isnull=True, observer=False, announcement__requires_ack=True,
                                   announcement__status="published")
            page = paginator.paginate_queryset(rows, request, view=self)
            items = [announcement_dict(r.announcement, request.user, r) for r in page]
        elif box == "published":
            qs = (
                Announcement.objects.filter(publisher=request.user)
                .select_related("publisher", "thread", "content_message", "target_institute", "target_branch",
                                "target_department")
                .order_by("-created_at")
            )
            page = paginator.paginate_queryset(qs, request, view=self)
            items = [announcement_dict(a, request.user) for a in page]
        elif box == "tracking":
            # Compliance overview for track_ack holders: every announcement in
            # their scope — the content only where they may read it anyway.
            rows = services.trackable_announcements(request.user)
            page = paginator.paginate_queryset(rows, request, view=self)
            items = []
            for a in page:
                d = announcement_dict(a, request.user)
                if not services.can_view(request.user, a):
                    d["content"] = None
                    d["attachments"] = []
                    d["content_hash"] = None
                d["counts"] = {"recipients": a.n_recipients, "read": a.n_read, "acknowledged": a.n_acked}
                items.append(d)
        else:
            raise ValidationError({"box": "received | published | tracking"})
        return paginator.get_paginated_response(items)

    def post(self, request):
        s = PublishSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        a, created = services.publish(
            publisher=request.user,
            target_type=d["target_type"],
            target_id=d["target_id"],
            user_ids=d["user_ids"],
            branch_ids=d["branch_ids"],
            priority=d["priority"],
            requires_ack=d["requires_ack"],
            ack_due_at=d["ack_due_at"],
            ack_penalty=d["ack_penalty"],
            membership_id=d["sender_membership_id"],
            client_ref=d["client_ref"],
            title=d["title"],
            body=d["body"],
            attachment_ids=[str(i) for i in d["attachment_ids"]],
        )
        return Response(announcement_dict(a, request.user), status=status.HTTP_201_CREATED if created else 200)


class AnnouncementDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, announcement_id):
        a = services.get_viewable(request.user, announcement_id)
        services.mark_delivered(request.user, a)
        return Response(announcement_dict(a, request.user, services.recipient_row(request.user, a)))

    def delete(self, request, announcement_id):
        services.discard_draft(request.user, announcement_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class AudiencePreviewSerializer(serializers.Serializer):
    target_type = serializers.ChoiceField(choices=[c for c, _ in Announcement.TARGETS])
    target_id = serializers.UUIDField(required=False, allow_null=True, default=None)
    user_ids = serializers.ListField(child=serializers.UUIDField(), required=False, default=list, max_length=1000)
    branch_ids = serializers.ListField(child=serializers.UUIDField(), required=False, default=list, max_length=500)


class TargetsView(APIView):
    """GET: where the caller may publish (the composer offers only these)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        t = services.publish_targets(request.user)

        def unit(u):
            return {"id": str(u.id), "name": u.name, "code": u.code}

        return Response({
            "all": t["all"],
            "institutes": [unit(i) for i in t["institutes"]],
            "branches": [{**unit(b), "institute": b.institute.name} for b in t["branches"]],
            "can_track": services.tracks_any(request.user),
            "can_report_violations": violations_report.can_report(request.user),
        })


class ViolationsReportView(APIView):
    """GET ?month=YYYY-MM: «تقرير مخالفات التعاميم» as .xlsx (the executive director;
    the announcements they track; audited with counts only)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from django.http import HttpResponse

        from apps.audit.services import log, request_context

        month = violations_report.parse_month(request.query_params.get("month"))
        rows = violations_report.collect(request.user, month)
        log(actor=request.user, action="announcement_violations_exported", target_type="announcements",
            target_id=None, metadata={"month": month.strftime("%Y-%m"), "rows": len(rows)},
            **request_context(request))
        response = HttpResponse(
            violations_report.build_workbook(rows, month),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        response["Content-Disposition"] = f'attachment; filename="announcement-violations-{month:%Y-%m}.xlsx"'
        response["Cache-Control"] = "no-store"
        return response


class AudiencePreviewView(APIView):
    """POST: the resolved audience for a target, before publishing (same
    permission check as publishing)."""

    permission_classes = [IsAuthenticated]

    def post(self, request):
        s = AudiencePreviewSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        users = services.preview_audience(publisher=request.user, **s.validated_data)
        return Response({"recipients": with_units([_user_ref(u) for u in users])})


class AudienceView(APIView):
    """The declared audience — every recipient may see who else received it."""

    permission_classes = [IsAuthenticated]

    def get(self, request, announcement_id):
        a = services.get_viewable(request.user, announcement_id)
        rows = list(a.recipients.select_related("user").order_by("user__full_name"))
        return Response({
            "publisher": _user_ref(a.publisher),
            "recipients": with_units([_user_ref(r.user) for r in rows if not r.observer]),
            # Also received it (the executive), outside the declared audience.
            "observers": [_user_ref(r.user) for r in rows if r.observer],
        })


class ReadView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, announcement_id):
        services.mark_read(request.user, services.get_viewable(request.user, announcement_id))
        return Response(status=status.HTTP_204_NO_CONTENT)


class AckView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, announcement_id):
        a = services.get_viewable(request.user, announcement_id)
        row = services.acknowledge(user=request.user, announcement=a)
        return Response({"acknowledged_at": row.acknowledged_at.isoformat()})


class ComplianceView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, announcement_id):
        return Response(services.compliance(services.get_trackable(request.user, announcement_id), request.user))


class ViolationsView(APIView):
    """POST {user_ids, decision, days} — the executive's decision on who did not acknowledge in time."""
    permission_classes = [IsAuthenticated]

    def post(self, request, announcement_id):
        a = services.get_trackable(request.user, announcement_id)
        services.decide(request.user, a, user_ids=request.data.get("user_ids") or [],
                        decision=str(request.data.get("decision") or ""), days=request.data.get("days"))
        return Response(services.compliance(a, request.user))


class RemindView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, announcement_id):
        count = services.remind(request.user, services.get_trackable(request.user, announcement_id))
        return Response({"reminded": count})


class NewMembersView(APIView):
    """GET: employees who joined the target after publishing (names only);
    POST: deliver the announcement to them. Tracking gate + publish right."""

    permission_classes = [IsAuthenticated]

    def get(self, request, announcement_id):
        a = services.get_trackable(request.user, announcement_id)
        allowed = services.can_add_recipients(request.user, a)
        users = services.missing_recipients(a) if allowed else []
        return Response({"can_add": allowed, "users": with_units([_user_ref(u) for u in users])})

    def post(self, request, announcement_id):
        a = services.get_trackable(request.user, announcement_id)
        return Response({"added": services.add_missing_recipients(request.user, a)})


class WithdrawView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, announcement_id):
        a = services.withdraw(request.user, services.get_viewable(request.user, announcement_id))
        return Response(announcement_dict(a, request.user))
