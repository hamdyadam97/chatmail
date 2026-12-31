"""/api/v1/approvals/ — approval requests, signed decisions, delegations, templates.

Every request object goes through services.get_viewable (participants of the
correspondence only). There is no role that sees approval requests outside
that rule.
"""

import base64
import binascii
import uuid
from datetime import date

from django.conf import settings
from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from apps.audit.services import log
from apps.authorization.services import has_permission
from apps.correspondence.models import Correspondence
from apps.correspondence.services import can_read, correspondence_content, file_meta, get_readable
from apps.org.models import Branch, Department, Institute

from .. import services, signing
from ..models import ApprovalDelegation, ApprovalRequest, ApprovalStep, ApprovalWorkflow


class DecisionThrottle(SimpleRateThrottle):
    scope = "approval_decision"
    rate = "30/min"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": str(request.user.pk)}


def _user_ref(user) -> dict:
    return {"id": str(user.id), "full_name": user.shown_name, "username": user.username}


def _decision_dict(d) -> dict:
    return {
        "decision": d.decision,
        "slot_user_id": str(d.slot_user_id),
        "approver": _user_ref(d.approver),
        "delegated": d.delegation_id is not None,
        "decided_at": d.decided_at.isoformat(),
        "verify_code": d.verify_code,
        "signed_page": d.signed_page,
    }


def _event_dict(e) -> dict:
    return {
        "id": str(e.id),
        "reply_to": str(e.reply_to_id) if e.reply_to_id else None,
        "kind": e.kind,
        "actor": _user_ref(e.actor),
        "on_behalf_of": _user_ref(e.on_behalf_of) if e.on_behalf_of_id else None,
        "step_order": e.step_order,
        "round": e.round,
        "note": services.event_note(e),
        "files": [file_meta(f) for f in e.files.all()],
        "created_at": e.created_at.isoformat(),
    }


def _people(ids) -> list[dict]:
    if not ids:
        return []
    from apps.accounts.models import User

    by_id = {str(u.id): u for u in User.objects.filter(id__in=ids)}
    return [_user_ref(by_id[i]) for i in ids if i in by_id]


def _file_dict(f) -> dict:
    return {
        "id": str(f.id),
        "kind": f.kind,
        "source_file": file_meta(f.source_file),
        "signed_file": file_meta(f.signed_file) if f.signed_file_id else None,
        "signature_count": f.signature_count,
        "page_count": services.ensure_page_count(f) if f.kind == "sign" else f.page_count,
        "page_signatures": f.page_signatures or {},
        "signature_boxes": f.signature_boxes or [],
    }


def _receipt_dict(r) -> dict:
    return {
        "id": str(r.id),
        "file": file_meta(r.file),
        "uploaded_by": _user_ref(r.uploaded_by),
        "created_at": r.created_at.isoformat(),
        "superseded_at": r.superseded_at.isoformat() if r.superseded_at else None,
        "end_reason": r.end_reason,
        "end_reason_label": r.get_end_reason_display(),
        "ended_by": _user_ref(r.ended_by) if r.ended_by_id else None,
        "is_current": r.superseded_at is None,
        "views": [
            {
                "viewer": _user_ref(v.viewer),
                "first_viewed_at": v.first_viewed_at.isoformat(),
                "last_viewed_at": v.last_viewed_at.isoformat(),
                "views_count": v.views_count,
            }
            for v in r.views.all()
        ],
    }


def _correction_dict(c, viewer, req) -> dict:
    return {
        "id": str(c.id),
        "old_file": file_meta(c.old_receipt.file),
        "new_file": file_meta(c.new_file),
        "requested_by": _user_ref(c.requested_by),
        "reason": services.correction_reason(c),
        "status": c.status,
        "created_at": c.created_at.isoformat(),
        "decided_by": _user_ref(c.decided_by) if c.decided_by_id else None,
        "decided_at": c.decided_at.isoformat() if c.decided_at else None,
        "decision_note": services.correction_decision_note(c),
        "can_decide": services.can_decide_receipt_correction(viewer, req, c),
    }


def request_dict(req: ApprovalRequest, viewer, *, detail: bool = False) -> dict:
    steps = []
    for step in req.steps.prefetch_related("approvers__user", "decisions__approver").order_by("step_order"):
        by_slot = {str(d.slot_user_id): d for d in step.decisions.all() if d.round == req.round}
        steps.append(
            {
                "step_order": step.step_order,
                "step_type": step.step_type,
                "status": step.status,
                "approvers": [
                    {
                        "user": _user_ref(a.user),
                        "decision": _decision_dict(by_slot[str(a.user_id)]) if str(a.user_id) in by_slot else None,
                        "deferred_at": a.deferred_at.isoformat() if a.deferred_at else None,
                    }
                    for a in step.approvers.all()
                ],
            }
        )
    slot = services.available_slot(viewer, req)
    # The executive, before their turn: may approve or reject directly (earlier steps get skipped).
    early = services.early_step(viewer, req) if slot is None else None
    c = req.correspondence
    signed_request = services.is_signed_request(req)
    content = correspondence_content(c) or {}
    can_edit_receipt = False
    receipt_lock = ""
    can_request_correction = False
    pending_correction = None
    receipt_history = detail and (
        req.execution_file_id is not None or req.execution_receipts.exists()
    )
    if req.status == "completed" and req.execution_file_id:
        involved = detail or viewer.id in {req.executor_id, req.auditor_id} or services.is_executive(viewer)
        if involved:
            receipt = services.current_receipt(req)
            receipt_lock = services.receipt_lock_reason(req, receipt)
            can_edit_receipt = (
                receipt is not None and receipt.uploaded_by_id == viewer.id
                and not services._has_pending_correction(req) and receipt_lock == ""
            )
            can_request_correction = (
                receipt is not None and receipt.uploaded_by_id == viewer.id
                and not services._has_pending_correction(req) and receipt_lock != ""
            )
            pending = req.receipt_corrections.filter(status="pending").select_related(
                "old_receipt__file", "new_file", "requested_by", "decided_by"
            ).first()
            pending_correction = _correction_dict(pending, viewer, req) if pending else None
    return {
        "id": str(req.id),
        "correspondence": {"id": str(c.id), "reference_number": c.reference_number},
        "status": req.status,
        "current_step_order": req.current_step_order,
        "requested_by": _user_ref(req.requested_by),
        "content_hash": services.b64(req.content_hash),
        "workflow_id": str(req.workflow_id) if req.workflow_id else None,
        "created_at": req.created_at.isoformat(),
        "decided_at": req.decided_at.isoformat() if req.decided_at else None,
        "completed_at": req.completed_at.isoformat() if req.completed_at else None,
        "steps": steps,
        "my_slot": {"slot_user_id": slot[0], "delegated": slot[1] is not None} if slot else None,
        "my_early_step": early.step_order if early is not None else None,
        # «تذكير بالتوقيع» (the executive, before their turn): when last sent.
        "reminded_at": (lambda t: t.isoformat() if t else None)(services.last_reminder(req)) if early is not None else None,
        # The title for everyone who reads the request (they read its correspondence);
        # signed requests (طلب صرف، إجازة…) add the type and the document.
        "signable": signed_request,
        "workflow_name": req.workflow.name if req.workflow_id else None,
        "title": content.get("subject") or None,
        "source_file": file_meta(req.source_file) if req.source_file_id else None,
        "signed_file": file_meta(req.signed_file) if req.signed_file_id else None,
        "signature_count": req.signature_count,
        # Every approver chooses the page they sign.
        "page_count": services.ensure_page_count(req) if signed_request else None,
        "page_signatures": req.page_signatures or {},
        "signature_boxes": req.signature_boxes or [],
        "signature_box": {"w": signing.BOX_W, "h": signing.BOX_H} if signed_request else None,
        # «طلب واحد بمرفقاته»: the other files — «للتوقيع» (each approver signs each) or «للاطلاع».
        "files": [_file_dict(f) for f in req.files.select_related("source_file", "signed_file")],
        # Timeline (decisions, deferrals, resubmissions) with their notes, oldest first.
        "round": req.round,
        "events": [_event_dict(e) for e in req.events.select_related("actor", "on_behalf_of").prefetch_related("files").order_by("created_at")],
        "can_resubmit": req.status == "returned" and req.requested_by_id == viewer.id,
        # «طلب إعادة فتح» after a rejection: the requester asks (within REOPEN_DAYS), the executive decides.
        "reopen_state": req.reopen_state,
        "reopen_requested_at": req.reopen_requested_at.isoformat() if req.reopen_requested_at else None,
        "reopen_deadline": (
            services.reopen_deadline(req).isoformat() if req.status == "rejected" and req.decided_at else None
        ),
        "can_request_reopen": services.can_request_reopen(viewer, req),
        "can_decide_reopen": services.can_decide_reopen(viewer, req),
        "can_withdraw": services.can_withdraw(viewer, req),
        # «يُرسل بعد الاعتماد إلى» (names: directory data), and the letter once sent.
        "deliver_to": _people(req.deliver_to),
        "deliver_cc": _people(req.deliver_cc),
        # «نسخة للعلم»: follow the request, never decide.
        "watchers": _people(req.watchers),
        "delivered_correspondence": (
            {"id": str(req.delivered_correspondence_id),
             "reference_number": req.delivered_correspondence.reference_number}
            if req.delivered_correspondence_id else None
        ),
        # Execution after approval: approved = waiting for the executor, completed = done.
        "executor": _user_ref(req.executor) if req.executor_id else None,
        "can_execute": services.can_execute(viewer, req),
        # «إلغاء الطلب»: before approval the requester; approved and not carried out, with the reason.
        "can_cancel": services.can_cancel(viewer, req),
        "execution_blocked_at": req.execution_blocked_at.isoformat() if req.execution_blocked_at else None,
        "execution_file": file_meta(req.execution_file) if req.execution_file_id else None,
        # Filed as already signed outside the system (per the requester), and the signer's «لم أوقّعه».
        "presigned_by": _user_ref(req.presigned_by) if req.presigned_by_id else None,
        "presigned_disputed_at": req.presigned_disputed_at.isoformat() if req.presigned_disputed_at else None,
        "can_dispute": services.can_dispute(viewer, req),
        # Audit after execution: "" | pending | flagged | passed.
        "auditor": _user_ref(req.auditor) if req.auditor_id else None,
        "audit_state": req.audit_state,
        "audited_at": req.audited_at.isoformat() if req.audited_at else None,
        # «مهلة التدقيق»: until when the auditor may audit; «تدقيق تلقائي» when it ran out.
        "audit_due_at": req.audit_due_at.isoformat() if req.audit_due_at else None,
        "audit_auto": req.audit_auto,
        "can_audit": services.can_audit(viewer, req),
        "can_resend_audit": services.can_resend_audit(viewer, req),
        "can_reopen_audit": services.can_reopen_audit(viewer, req),
        "can_edit_receipt": can_edit_receipt,
        "receipt_lock_reason": receipt_lock,
        "can_request_receipt_correction": can_request_correction,
        "pending_receipt_correction": pending_correction,
        "execution_receipts": (
            [_receipt_dict(r) for r in req.execution_receipts.select_related("file", "uploaded_by", "ended_by")
             .prefetch_related("views__viewer")]
            if receipt_history else []
        ),
        "receipt_corrections": (
            [_correction_dict(x, viewer, req) for x in req.receipt_corrections.select_related(
                "old_receipt__file", "new_file", "requested_by", "decided_by"
            )]
            if receipt_history else []
        ),
    }


class _StepSpec(serializers.Serializer):
    type = serializers.ChoiceField(choices=["all", "any"], default="all")
    approver_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False)


class CreateRequestSerializer(serializers.Serializer):
    correspondence_id = serializers.UUIDField()
    steps = _StepSpec(many=True, required=False)
    workflow_id = serializers.UUIDField(required=False)

    def validate(self, attrs):
        if bool(attrs.get("steps")) == bool(attrs.get("workflow_id")):
            raise serializers.ValidationError("حدد الخطوات أو مسارًا معرّفًا (أحدهما فقط).")
        return attrs


class ApprovalListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        box = request.query_params.get("box", "pending_mine")
        if box == "pending_mine":
            items = services.pending_for(request.user)
        elif box == "requested_by_me":
            items = list(
                ApprovalRequest.objects.filter(requested_by=request.user)
                .select_related("correspondence", "requested_by")
                .order_by("-created_at")[:200]
            )
        elif box == "received":
            # Every request I am (or was) an approver of — to find it again after
            # signing — or a recipient of («إلى» أو «نسخة»، للعلم، المنفّذ): whoever got the
            # mail finds the request made on it.
            from django.db.models import Q

            mine = Q(steps__approvers__user=request.user) | Q(
                correspondence__participants__user=request.user, correspondence__participants__kind__in=("to", "cc"),
            )
            items = [
                r for r in ApprovalRequest.objects.filter(mine)
                .select_related("correspondence", "requested_by", "workflow").distinct().order_by("-created_at")[:200]
                if can_read(request.user, r.correspondence)
            ]
        elif box == "watching":
            # «للعلم»: requests I follow as «نسخة للعلم» (chosen by the requester, or
            # as one of «المطّلعون على كل الطلبات») — nothing for me to decide.
            me = str(request.user.id)
            items = [
                r for r in ApprovalRequest.objects.filter(correspondence__participants__user=request.user)
                .select_related("correspondence", "requested_by", "workflow").distinct().order_by("-created_at")[:400]
                if me in (r.watchers or []) and can_read(request.user, r.correspondence)
            ][:200]
        elif box == "cancelled_mine":
            # Requests that waited for me and were cancelled (last 30 days): shown, not actionable.
            from datetime import timedelta

            from django.utils import timezone

            since = timezone.now() - timedelta(days=30)
            items = [
                r for r in ApprovalRequest.objects.filter(
                    status="cancelled", decided_at__gte=since, steps__approvers__user=request.user
                ).select_related("correspondence", "requested_by", "workflow").distinct().order_by("-decided_at")[:50]
                if can_read(request.user, r.correspondence)
            ]
        elif box == "executor":
            # Everything the executor follows (from filing), filtered: stage, requester, dates, text.
            p = request.query_params
            stage = p.get("stage") or ""
            if stage and stage not in services.EXECUTOR_STAGES:
                raise ValidationError({"stage": " | ".join(services.EXECUTOR_STAGES)})
            dates = {}
            for key in ("from", "to"):
                if p.get(key):
                    try:
                        dates[key] = date.fromisoformat(p[key])
                    except ValueError:
                        raise ValidationError({key: "YYYY-MM-DD"})
            requester = p.get("requester") or ""
            if requester:
                try:
                    uuid.UUID(requester)
                except ValueError:
                    raise ValidationError({"requester": "معرّف غير صالح."})
            found = services.executor_requests(
                request.user, stage=stage, requester=requester,
                date_from=dates.get("from"), date_to=dates.get("to"), q=p.get("q") or "",
            )
            limit = 200
            return Response({
                "count": len(found),
                "results": [request_dict(r, request.user) for r in found[:limit]],
                "truncated": len(found) > limit,
            })
        elif box in ("to_execute", "executed"):
            # The executor's two lists: approved and waiting for them, or already carried out.
            from django.db.models import Q

            # An audit note brings an executed request back to «للتنفيذ».
            qs = ApprovalRequest.objects.filter(
                Q(status="approved") | Q(status="completed", audit_state="flagged") if box == "to_execute"
                else Q(status="completed") & ~Q(audit_state="flagged"),
                executor=request.user,
            ).select_related("correspondence", "requested_by", "workflow", "executor")
            items = list(qs.order_by("decided_at" if box == "to_execute" else "-completed_at")[:200])
        elif box == "auditor":
            # «للتدقيق»: executed requests that reached me to audit (stage: waiting | flagged | passed).
            stage = request.query_params.get("stage") or ""
            if stage and stage not in services.AUDIT_STAGES:
                raise ValidationError({"stage": " | ".join(services.AUDIT_STAGES)})
            items = services.auditor_requests(request.user, stage=stage)[:200]
        elif box == "correspondence":
            correspondence = get_readable(request.user, request.query_params.get("correspondence_id"))
            # The whole conversation, not only the opened message: a reply must not hide
            # the request made on the first message. Only on items this reader reads.
            items = [
                r for r in ApprovalRequest.objects.filter(correspondence__thread_id=correspondence.thread_id)
                .select_related("correspondence", "requested_by", "workflow").order_by("-created_at")
                if can_read(request.user, r.correspondence)
            ]
        else:
            raise ValidationError(
                {"box": "pending_mine | received | watching | cancelled_mine | requested_by_me | executor | to_execute | executed | auditor | correspondence"}
            )
        return Response([request_dict(r, request.user) for r in items])

    def post(self, request):
        serializer = CreateRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        correspondence = get_readable(request.user, data["correspondence_id"])
        req = services.create_request(
            requester=request.user,
            correspondence=Correspondence.objects.select_related("content_message", "sender_membership").get(
                pk=correspondence.pk
            ),
            steps=[{"type": s["type"], "approver_ids": s["approver_ids"]} for s in data.get("steps") or []] or None,
            workflow_id=data.get("workflow_id"),
        )
        return Response(request_dict(req, request.user), status=status.HTTP_201_CREATED)


class ApprovalDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, request_id):
        return Response(request_dict(services.get_viewable(request.user, request_id), request.user, detail=True))


class DecideSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=list(services.DECISIONS))
    # Approving a signed request stamps the saved signature: current password required.
    password = serializers.CharField(required=False, allow_blank=True, write_only=True, trim_whitespace=False)
    page = serializers.IntegerField(required=False, min_value=1)
    # Where the approver placed the box: top-left in PDF points (optional; default bottom of the page).
    x = serializers.FloatField(required=False)
    y = serializers.FloatField(required=False)
    # Optional note to the requester (reason for return/rejection…), sealed.
    note = serializers.CharField(required=False, allow_blank=True, max_length=services.MAX_NOTE)
    # The other «للتوقيع» files: [{id, page, x?, y?}] — one per file.
    files = serializers.ListField(child=serializers.DictField(), required=False, max_length=services.MAX_REQUEST_FILES)

    def validate(self, attrs):
        if ("x" in attrs) != ("y" in attrs):
            raise serializers.ValidationError({"position": "حدد مكان التوقيع كاملًا (x و y)."})
        return attrs


class DecideView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        serializer = DecideSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        decision = services.decide(
            user=request.user, request_id=request_id, decision=serializer.validated_data["decision"],
            password=serializer.validated_data.get("password"),
            page=serializer.validated_data.get("page"),
            position=(serializer.validated_data["x"], serializer.validated_data["y"])
            if "x" in serializer.validated_data else None,
            note=serializer.validated_data.get("note", ""),
            files=serializer.validated_data.get("files"),
        )
        return Response(request_dict(decision.request, request.user), status=status.HTTP_201_CREATED)


class DeferView(APIView):
    """POST {note?}: «تأجيل» — the approver keeps the request and decides later."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        note = request.data.get("note") or ""
        if len(str(note)) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        req = services.defer(user=request.user, request_id=request_id, note=note)
        return Response(request_dict(req, request.user))


def _list(request, key) -> list[str]:
    """multipart: repeated fields or one comma-separated value."""
    values = request.data.getlist(key) if hasattr(request.data, "getlist") else request.data.get(key) or []
    if isinstance(values, str):
        values = [values]
    return [v.strip() for item in values for v in str(item).split(",") if v.strip()]


def _uploads(request, key="files", kinds_key="kinds") -> list[tuple[bytes, str, str]]:
    uploads = request.FILES.getlist(key)
    if sum(u.size for u in uploads) > services.MAX_REQUEST_FILE_BYTES:
        raise ValidationError({"file": "مجموع الملفات أكبر من 25 م.ب."})
    if len(uploads) > services.MAX_REQUEST_FILES:
        raise ValidationError({"file": f"حتى {services.MAX_REQUEST_FILES} ملفات في الطلب الواحد."})
    kinds = _list(request, kinds_key)
    return [(u.read(), u.name or "", kinds[i] if i < len(kinds) else "sign") for i, u in enumerate(uploads)]


def _note_files(request) -> list[tuple[bytes, str, str]]:
    uploads = request.FILES.getlist("note_files")
    if len(uploads) > services.COMMENT_MAX_FILES:
        raise ValidationError({"note_files": f"حتى {services.COMMENT_MAX_FILES} ملفات مع الملاحظة."})
    if sum(u.size for u in uploads) > settings.ENCRYPTED_ATTACHMENT_MAX_BYTES:
        raise ValidationError({"note_files": "مجموع الملفات أكبر من الحد المسموح."})
    return [(u.read(), u.name or "ملف", u.content_type or "application/octet-stream") for u in uploads]


class ResubmitView(APIView):
    """POST multipart|json {note?, file?, files[]+kinds[]?, remove[]?, note_files[]?}: the
    requester sends a returned request back (a new main file or new
    «للتوقيع» file starts a new round; «للاطلاع» changes keep the signatures).
    `note_files`: any request — files with the note, on its timeline row."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        note = request.data.get("note") or ""
        if len(str(note)) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        upload = request.FILES.get("file")
        if upload is not None and upload.size > services.MAX_REQUEST_FILE_BYTES:
            raise ValidationError({"file": "الملف أكبر من 25 م.ب."})
        req = services.resubmit(
            request.user, req, note=note,
            data=upload.read() if upload is not None else None, filename=upload.name if upload is not None else "",
            add_files=_uploads(request), remove_ids=_list(request, "remove"),
            note_files=_note_files(request),
        )
        return Response(request_dict(req, request.user))


class RemindView(APIView):
    """POST: the executive reminds the current step's approvers to sign (once an hour)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        sent = services.remind(request.user, req)
        req.refresh_from_db()
        return Response({**request_dict(req, request.user), "reminded": len(sent)})


class WithdrawView(APIView):
    """POST {note?}: «سحب اعتمادي» — the only approver so far takes it back; the request restarts."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        req = services.withdraw_approval(request.user, req, note=str(request.data.get("note") or ""))
        return Response(request_dict(req, request.user))


class CommentView(APIView):
    """POST {text, reply_to?, files[]?} (JSON or multipart; `files` from the web,
    `file` from the app): a comment on the request, or a reply to a note in its timeline."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        text = str(request.data.get("text") or "")
        if len(text) > services.MAX_NOTE:
            raise ValidationError({"text": f"التعليق حتى {services.MAX_NOTE} حرف."})
        uploads = request.FILES.getlist("files") + request.FILES.getlist("file")
        if len(uploads) > services.COMMENT_MAX_FILES:
            raise ValidationError({"files": f"حتى {services.COMMENT_MAX_FILES} ملفات في التعليق."})
        if sum(u.size for u in uploads) > settings.ENCRYPTED_ATTACHMENT_MAX_BYTES:
            raise ValidationError({"files": "مجموع الملفات أكبر من الحد المسموح."})
        files = [(u.read(), u.name or "ملف", u.content_type or "application/octet-stream") for u in uploads]
        services.comment(request.user, req, text=text, reply_to=request.data.get("reply_to") or None, files=files)
        req.refresh_from_db()
        return Response(request_dict(req, request.user), status=status.HTTP_201_CREATED)


def _receipt_files(request) -> list[tuple[bytes, str]]:
    """The execution receipt's files — `file` (repeatable) and/or `files`;
    several are joined into one PDF (approvals/receipts.py)."""
    from .. import receipts

    uploads = [*request.FILES.getlist("file"), *request.FILES.getlist("files")]
    if len(uploads) > receipts.MAX_FILES:
        raise ValidationError({"file": f"حتى {receipts.MAX_FILES} ملفات للإيصال."})
    if sum(u.size for u in uploads) > receipts.MAX_TOTAL_BYTES:
        raise ValidationError({"file": "مجموع الملفات أكبر من 25 م.ب."})
    return [(u.read(), u.name or "") for u in uploads]


class ExecuteView(APIView):
    """POST multipart|json {note?, file?[]}: «تم التنفيذ» — the executor carried out the approved request."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        req = services.execute(request.user, req, note=note, files=_receipt_files(request))
        return Response(request_dict(req, request.user, detail=True))


class AuditView(APIView):
    """POST {result: passed|flagged, note?}: the auditor's «سليم» or «ملاحظة تدقيق» (note required)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        result = request.data.get("result")
        if result not in ("passed", "flagged"):
            raise ValidationError({"result": "passed | flagged"})
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        req = services.audit(request.user, req, passed=result == "passed", note=note)
        return Response(request_dict(req, request.user))


class ResendAuditView(APIView):
    """POST multipart|json {note?, file?}: the executor answers an audit note and sends it back."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        req = services.resend_audit(request.user, req, note=note, files=_receipt_files(request))
        return Response(request_dict(req, request.user, detail=True))


class ExecutionReceiptReplaceView(APIView):
    """POST multipart {file}: the uploader replaces the execution receipt —
    only while nobody else viewed it and the auditor wrote nothing after it."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        req = services.replace_execution_receipt(request.user, req, files=_receipt_files(request))
        return Response(request_dict(req, request.user, detail=True))


class ExecutionReceiptDeleteView(APIView):
    """POST: the uploader removes the execution receipt while it is still editable."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        req = services.delete_execution_receipt(request.user, req)
        return Response(request_dict(req, request.user, detail=True))


class ReceiptCorrectionCreateView(APIView):
    """POST multipart {reason, file}: the uploader asks for a receipt correction —
    needed once direct editing is locked (viewed, or the auditor wrote after it)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        reason = str(request.data.get("reason") or "")
        if len(reason) > services.MAX_NOTE:
            raise ValidationError({"reason": f"السبب حتى {services.MAX_NOTE} حرف."})
        services.request_receipt_correction(request.user, req, reason=reason, files=_receipt_files(request))
        req.refresh_from_db()
        return Response(request_dict(req, request.user, detail=True), status=status.HTTP_201_CREATED)


class ReceiptCorrectionDecideView(APIView):
    """POST {note?}: the auditor or a central executive approves/rejects a pending
    receipt correction independently — the first decision settles it."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]
    approve = False

    def post(self, request, request_id, correction_id):
        req = services.get_viewable(request.user, request_id)
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        services.decide_receipt_correction(request.user, req, correction_id, approved=self.approve, note=note)
        req.refresh_from_db()
        return Response(request_dict(req, request.user, detail=True))


class ReceiptCorrectionApproveView(ReceiptCorrectionDecideView):
    approve = True


class ReceiptCorrectionRejectView(ReceiptCorrectionDecideView):
    approve = False


class AuditReopenView(APIView):
    """POST: a central manager turns «تدقيق تلقائي» back into «لم يدقق» —
    the auditor gets a fresh deadline and a real chance to review. Unlike
    other request actions this one needs no read access to the request: the
    central viewer names the employee in the cycle report and flips the
    state; the service gate (can_reopen_audit) is the only permission."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = get_object_or_404(ApprovalRequest, id=request_id)
        req = services.reopen_audit(request.user, req)
        return Response({"id": str(req.id), "audit_state": req.audit_state, "audit_auto": req.audit_auto})


class AuditSummaryView(APIView):
    """GET: «للتدقيق» — whether I audit a type, and counts per stage."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(services.audit_summary(request.user))


class ExecutorSummaryView(APIView):
    """GET: «طلبات للتنفيذ» — counts per stage and the requesters, for the filters."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(services.executor_summary(request.user))


class ExecuteBulkView(APIView):
    """POST {ids: [...], note?}: «تم التنفيذ» for several approved requests (no receipt)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request):
        ids = request.data.get("ids")
        if not isinstance(ids, list) or not ids or len(ids) > services.MAX_BULK_EXECUTE:
            raise ValidationError({"ids": f"من 1 إلى {services.MAX_BULK_EXECUTE} طلبًا."})
        for i in ids:
            try:
                uuid.UUID(str(i))
            except ValueError:
                raise ValidationError({"ids": "معرّف غير صالح."})
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        return Response(services.execute_many(request.user, ids, note=note))


class NotExecutedView(APIView):
    """POST {note}: «تعذّر التنفيذ» — the reason; the request stays approved."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        req = services.not_executed(request.user, req, note=note)
        return Response(request_dict(req, request.user))


class DisputeView(APIView):
    """POST {note?}: «لم أوقّعه» — the named signer of a pre-signed request."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        req = services.dispute_presigned(request.user, req, note=note)
        return Response(request_dict(req, request.user))


class CancelView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, request_id):
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        req = services.cancel_request(request.user, services.get_viewable(request.user, request_id), note=note)
        return Response(request_dict(req, request.user))


class ReopenView(APIView):
    """POST {reason}: the requester of a rejected request asks the executive to reopen it."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        reason = str(request.data.get("reason") or "")
        if len(reason) > services.MAX_NOTE:
            raise ValidationError({"reason": f"السبب حتى {services.MAX_NOTE} حرف."})
        req = services.request_reopen(request.user, services.get_viewable(request.user, request_id), reason=reason)
        return Response(request_dict(req, request.user))


class ReopenDecideView(APIView):
    """POST {approve: bool, note?}: the executive reopens the rejected request (or refuses)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [DecisionThrottle]

    def post(self, request, request_id):
        note = str(request.data.get("note") or "")
        if len(note) > services.MAX_NOTE:
            raise ValidationError({"note": f"الملاحظة حتى {services.MAX_NOTE} حرف."})
        approve = request.data.get("approve")
        if not isinstance(approve, bool):
            raise ValidationError({"approve": "true | false"})
        req = services.decide_reopen(request.user, services.get_viewable(request.user, request_id),
                                     approve=approve, note=note)
        return Response(request_dict(req, request.user))


class RemoveApproverView(APIView):
    """POST {approver_id}: the requester takes an undecided approver off a pending request."""

    permission_classes = [IsAuthenticated]

    def post(self, request, request_id):
        req = services.get_viewable(request.user, request_id)
        approver_id = request.data.get("approver_id")
        try:
            uuid.UUID(str(approver_id))
        except ValueError:
            raise ValidationError({"approver_id": "معتمد غير صالح."})
        services.remove_approver(request.user, req, approver_id)
        req.refresh_from_db()
        return Response(request_dict(req, request.user))


class CompleteView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, request_id):
        req = services.complete_request(request.user, services.get_viewable(request.user, request_id))
        return Response(request_dict(req, request.user))


# --- delegations ---------------------------------------------------------------------------

def _delegation_dict(d) -> dict:
    return {
        "id": str(d.id),
        "delegator": _user_ref(d.delegator),
        "delegate": _user_ref(d.delegate),
        "starts_at": d.starts_at.isoformat(),
        "ends_at": d.ends_at.isoformat(),
        "revoked_at": d.revoked_at.isoformat() if d.revoked_at else None,
    }


class DelegationSerializer(serializers.Serializer):
    delegate_id = serializers.UUIDField()
    starts_at = serializers.DateTimeField()
    ends_at = serializers.DateTimeField()


class DelegationListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        qs = ApprovalDelegation.objects.select_related("delegator", "delegate").order_by("-created_at")
        return Response(
            {
                "given": [_delegation_dict(d) for d in qs.filter(delegator=request.user)[:100]],
                "received": [_delegation_dict(d) for d in qs.filter(delegate=request.user)[:100]],
            }
        )

    def post(self, request):
        serializer = DelegationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = services.create_delegation(delegator=request.user, **serializer.validated_data)
        return Response(_delegation_dict(d), status=status.HTTP_201_CREATED)


class DelegationRevokeView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, delegation_id):
        return Response(_delegation_dict(services.revoke_delegation(request.user, delegation_id)))


# --- workflow templates ---------------------------------------------------------------------

class _TemplateStep(serializers.Serializer):
    type = serializers.ChoiceField(choices=["all", "any"], default="all")
    approver_selectors = serializers.ListField(child=serializers.DictField(), allow_empty=False, max_length=20)

    def validate_approver_selectors(self, value):
        from apps.accounts.models import User

        out = []
        for sel in value:
            if "user" in sel:
                try:
                    uuid.UUID(str(sel["user"]))
                except ValueError:
                    raise serializers.ValidationError("موظف غير صالح.")
                if not User.objects.filter(id=str(sel["user"]), is_active=True).exists():
                    raise serializers.ValidationError("الموظف المحدد غير موجود أو مؤرشف.")
                out.append({"user": str(sel["user"])})
                continue
            if sel.get("scope") not in ("central", "sender_institute", "sender_branch", "sender_department") or not sel.get("role"):
                raise serializers.ValidationError("selector: {user} أو {role, scope}.")
            allowed = ROLE_SCOPES.get(sel["role"])
            if allowed and sel["scope"] not in allowed:
                # e.g. «مدير الفرع — مركزي» never finds anyone: refuse it.
                raise serializers.ValidationError(ROLE_SCOPE_HINTS[sel["role"]])
            out.append({"role": sel["role"], "scope": sel["scope"]})
        return out


# Where each of the five roles is assigned, so which scope can ever resolve.
ROLE_SCOPES = {
    "branch_manager": {"sender_branch"},
    "regional_manager": {"sender_branch"},
    "executive": {"central"},
    "sys_admin": {"central"},
}
ROLE_SCOPE_HINTS = {
    "branch_manager": "«مدير الفرع» يُختار «في فرع مقدّم الطلب».",
    "regional_manager": "«المدير الإقليمي» يُختار «في فرع مقدّم الطلب».",
    "executive": "«المدير التنفيذي» على مستوى النظام كله.",
    "sys_admin": "«مدير النظام» على مستوى النظام كله.",
}


class WorkflowSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200)
    institute_id = serializers.UUIDField(required=False, allow_null=True)
    branch_id = serializers.UUIDField(required=False, allow_null=True)
    department_id = serializers.UUIDField(required=False, allow_null=True)
    signable = serializers.BooleanField(default=False)
    steps = _TemplateStep(many=True, allow_empty=False, max_length=services.MAX_STEPS)
    # «بعد الاعتماد يُنفّذه»: one employee (e.g. the accountant), or none.
    executor_id = serializers.UUIDField(required=False, allow_null=True)
    allow_presigned = serializers.BooleanField(default=False)
    # «بعد التنفيذ يدققه»: one employee, or none (needs an executor).
    auditor_id = serializers.UUIDField(required=False, allow_null=True)
    # «مهلة التدقيق» in hours (up to 30 days), or none.
    audit_hours = serializers.IntegerField(required=False, allow_null=True, min_value=1, max_value=720)
    # «من يقدّمه»: [] every employee, or role codes.
    filer_roles = serializers.ListField(child=serializers.CharField(), required=False, max_length=4)


def _active_executor(executor_id, field="executor_id"):
    from apps.accounts.models import User

    if not executor_id:
        return None
    user = User.objects.filter(id=executor_id, is_active=True, purged_at__isnull=True).first()
    if user is None:
        raise ValidationError({field: "الموظف المحدد غير موجود أو مؤرشف."})
    return user


def _check_auditor(executor, auditor):
    if auditor is not None and executor is None:
        raise ValidationError({"auditor_id": "التدقيق بعد التنفيذ يحتاج منفّذًا للنوع."})
    if auditor is not None and executor is not None and auditor.id == executor.id:
        raise ValidationError({"auditor_id": "المدقق غير المنفّذ."})


def _named(selector: dict) -> dict:
    """A {user} selector with that employee's name, for display."""
    if "user" not in selector:
        return selector
    from apps.accounts.models import User

    u = User.objects.filter(id=selector["user"]).only("display_name", "full_name", "username").first()
    return {**selector, "name": u.shown_name if u else "موظف غير موجود"}


def _workflow_dict(w) -> dict:
    return {
        "id": str(w.id),
        "name": w.name,
        "version": w.version,
        "institute_id": str(w.institute_id) if w.institute_id else None,
        "branch_id": str(w.branch_id) if w.branch_id else None,
        "department_id": str(w.department_id) if w.department_id else None,
        "signable": w.signable,
        # False = «مخفي»: out of «طلب جديد»; its requests carry on; «إظهار» brings it back.
        "is_active": w.is_active,
        "executor": _user_ref(w.executor) if w.executor_id else None,
        "allow_presigned": w.allow_presigned,
        "auditor": _user_ref(w.auditor) if w.auditor_id else None,
        "audit_hours": w.audit_hours,
        "filer_roles": w.filer_roles or [],
        "steps": [
            {"step_order": s.step_order, "type": s.step_type, "approver_selectors": [_named(sel) for sel in s.approver_selectors]}
            for s in w.steps.order_by("step_order")
        ],
    }


class WorkflowListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        qs = ApprovalWorkflow.objects.prefetch_related("steps").order_by("name")
        if request.query_params.get("all") != "1":  # «أنواع الطلبات» lists the hidden ones too
            qs = qs.filter(is_active=True)
        if request.query_params.get("signable") in ("0", "1"):
            qs = qs.filter(signable=request.query_params["signable"] == "1")
        from apps.org import sandbox

        # Request types name their approvers: each side sees only its own types.
        qs = qs.filter(institute__is_sandbox=True) if sandbox.is_sandbox(request.user) \
            else qs.exclude(institute__is_sandbox=True)
        return Response([_workflow_dict(w) for w in qs])

    def post(self, request):
        serializer = WorkflowSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        unit = None
        if data.get("department_id"):
            unit = Department.objects.filter(id=data["department_id"]).first()
        elif data.get("branch_id"):
            unit = Branch.objects.filter(id=data["branch_id"]).first()
        elif data.get("institute_id"):
            unit = Institute.objects.filter(id=data["institute_id"]).first()
        if any(data.get(k) for k in ("department_id", "branch_id", "institute_id")) and unit is None:
            raise ValidationError({"scope": "وحدة غير معروفة."})
        if not has_permission(request.user, "approvals.define", unit=unit):
            raise PermissionDenied("approvals.define is not granted in this unit.")
        executor = _active_executor(data.get("executor_id"))
        auditor = _active_executor(data.get("auditor_id"), "auditor_id")
        _check_auditor(executor, auditor)
        with transaction.atomic():
            w = ApprovalWorkflow.objects.create(
                auditor=auditor,
                audit_hours=data.get("audit_hours") if auditor else None,
                name=data["name"],
                institute=unit if isinstance(unit, Institute) else getattr(unit, "institute", None),
                branch=unit if isinstance(unit, Branch) else getattr(unit, "branch", None),
                department=unit if isinstance(unit, Department) else None,
                signable=data["signable"],
                executor=executor,
                allow_presigned=data["allow_presigned"] and data["signable"],
                filer_roles=services.clean_filer_roles(data.get("filer_roles")),
                created_by=request.user,
            )
            for i, step in enumerate(data["steps"], start=1):
                ApprovalStep.objects.create(
                    workflow=w, step_order=i, step_type=step["type"], approver_selectors=step["approver_selectors"]
                )
        return Response(_workflow_dict(w), status=status.HTTP_201_CREATED)


def _workflow_unit(w):
    return w.department or w.branch or w.institute


class WorkflowEditSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, required=False)
    steps = _TemplateStep(many=True, allow_empty=False, max_length=services.MAX_STEPS, required=False)
    executor_id = serializers.UUIDField(required=False, allow_null=True)
    allow_presigned = serializers.BooleanField(required=False)
    auditor_id = serializers.UUIDField(required=False, allow_null=True)
    audit_hours = serializers.IntegerField(required=False, allow_null=True, min_value=1, max_value=720)
    filer_roles = serializers.ListField(child=serializers.CharField(), required=False, max_length=4)


class WorkflowDetailView(APIView):
    """PATCH (approvals.define in its unit):
      {is_active: false|true} — «إخفاء» / «إظهار» a request type (user decision
                          2026-12-08): hidden, nobody files it; requests already
                          filed carry on; shown again, it is back as it was;
      {name?, steps?}   — edit it (hidden or not). Requests already filed keep the steps they
                          were filed with (each request snapshots its steps);
                          new requests use the edited ones."""

    permission_classes = [IsAuthenticated]

    def patch(self, request, workflow_id):
        w = ApprovalWorkflow.objects.filter(id=workflow_id).first()
        if w is None or not has_permission(request.user, "approvals.define", unit=_workflow_unit(w)):
            raise PermissionDenied("approvals.define is not granted in this unit.")
        if any(k in request.data for k in ("name", "steps", "executor_id", "allow_presigned", "auditor_id", "audit_hours",
                                           "filer_roles")):
            edit = WorkflowEditSerializer(data=request.data)
            edit.is_valid(raise_exception=True)
            data = edit.validated_data
            with transaction.atomic():
                if "executor_id" in data:
                    # Open requests of the type (pending / approved) move to the new executor too.
                    w.executor = _active_executor(data["executor_id"])
                    w.save(update_fields=["executor"])
                    services.assign_executor(w, w.executor)
                if "allow_presigned" in data:
                    w.allow_presigned = data["allow_presigned"] and w.signable
                    w.save(update_fields=["allow_presigned"])
                if "filer_roles" in data:
                    w.filer_roles = services.clean_filer_roles(data["filer_roles"])
                    w.save(update_fields=["filer_roles"])
                if "auditor_id" in data or "executor_id" in data:
                    auditor = (_active_executor(data["auditor_id"], "auditor_id") if "auditor_id" in data
                               else w.auditor)
                    if w.executor is None and "auditor_id" not in data:
                        auditor = None  # the executor went: no audit after execution either
                    _check_auditor(w.executor, auditor)
                    if auditor != w.auditor:
                        w.auditor = auditor
                        w.save(update_fields=["auditor"])
                        services.assign_auditor(w, auditor)
                # «مهلة التدقيق»: waiting audits pick it up (or drop it) at the next hourly run.
                hours = data["audit_hours"] if "audit_hours" in data else w.audit_hours
                hours = hours if w.auditor_id else None
                if hours != w.audit_hours:
                    w.audit_hours = hours
                    w.save(update_fields=["audit_hours"])
                if "name" in data:
                    w.name = data["name"].strip() or w.name
                if "steps" in data:
                    w.steps.all().delete()
                    for i, step in enumerate(data["steps"], start=1):
                        ApprovalStep.objects.create(
                            workflow=w, step_order=i, step_type=step["type"], approver_selectors=step["approver_selectors"]
                        )
                w.version += 1
                w.save(update_fields=["name", "version"])
            log(actor=request.user, action="approval_workflow_updated", target_type="approval_workflow", target_id=w.id,
                metadata={"version": w.version, "steps": w.steps.count(), "allow_presigned": w.allow_presigned,
                          "auditor": w.auditor_id is not None, "audit_hours": w.audit_hours,
                          "filer_roles": len(w.filer_roles or [])})
        visible = request.data.get("is_active")
        if isinstance(visible, bool) and visible != w.is_active:
            w.is_active = visible
            w.save(update_fields=["is_active"])
            log(actor=request.user, action="approval_workflow_shown" if visible else "approval_workflow_hidden",
                target_type="approval_workflow", target_id=w.id)
        return Response(_workflow_dict(w))


# --- signed requests (طلب صرف، إجازة…) ------------------------------------------------------------

class RequestTypesView(APIView):
    """GET: the signed request types the caller may file."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        from apps.correspondence.services import resolve_sender_membership

        try:
            membership = resolve_sender_membership(request.user, None)
        except ValidationError:
            membership = None
        observers = services.observer_ids()
        out = []
        for w in services.request_types(request.user):
            d = _workflow_dict(w)
            # «مسار الاعتماد» (user decision 2026-12-06): who approves this type for the
            # caller, by name and in order, so they know before filing.
            d["chain"], d["chain_error"] = [], None
            ids: list[str] = []
            try:
                if membership is None:
                    raise ValidationError({"workflow_id": "لا توجد عضوية فعّالة لك."})
                for i, step in enumerate(services.type_chain(w, request.user, membership), start=1):
                    d["chain"].append({"step_order": i, "type": step["type"], "people": _people(step["ids"])})
                    ids.extend(x for x in step["ids"] if x not in ids)
            except ValidationError as exc:
                detail = exc.detail.get("workflow_id") if isinstance(exc.detail, dict) else exc.detail
                d["chain_error"] = str(detail[0] if isinstance(detail, list) else detail)
            if not ids and not d["chain_error"]:
                d["chain_error"] = "أنت المعتمد الوحيد لهذا النوع — لا يعتمد أحد طلبه بنفسه."
            # «مطّلعون على كل الطلبات» who will get this one «للعلم».
            involved = set(ids) | ({str(w.executor_id)} if w.executor_id else set())
            d["observers"] = _people([o for o in observers if o not in involved and o != str(request.user.id)])
            # «موقّع مسبقًا»: whom the requester may name as the signer (this type's approvers for them).
            d["presigned_signers"] = _people(ids) if (w.allow_presigned and w.executor_id) else []
            out.append(d)
        return Response(out)


class ObserversView(APIView):
    """«مطّلعون على كل الطلبات»: GET the list (any account manager of request
    types sees it), PUT {ids} replaces it (central administrator only)."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({
            "items": _people(services.observer_ids()),
            "can_edit": has_permission(request.user, "approvals.define", unit=None),
        })

    def put(self, request):
        if not has_permission(request.user, "approvals.define", unit=None):
            raise PermissionDenied("Central approvals.define only.")
        ids = request.data.get("ids")
        if not isinstance(ids, list):
            raise ValidationError({"ids": "قائمة معرّفات."})
        services.set_observers(request.user, ids)
        return self.get(request)


class FileRequestThrottle(SimpleRateThrottle):
    scope = "approval_file_request"
    rate = "20/hour"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": str(request.user.pk)}


class FileRequestView(APIView):
    """POST multipart {workflow_id, title, note, file | files[]+kinds[], mode?, titles[]?}: «طلب جديد».

    Several files: mode "one" (default) — «طلب واحد بمرفقاته», each file
    «sign»/«view»; mode "split" — «كل ملف طلب منفصل», one request per file
    (titles[] per file) → {"requests": [...]}."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [FileRequestThrottle]

    def post(self, request):
        files = _uploads(request)
        upload = request.FILES.get("file")
        if upload is not None:
            files = [(upload.read(), upload.name or "", "sign"), *files]
        if not files:
            raise ValidationError({"file": "أرفق ملف الطلب."})
        if sum(len(d) for d, _, _ in files) > services.MAX_REQUEST_FILE_BYTES:
            raise ValidationError({"file": "مجموع الملفات أكبر من 25 م.ب."})
        common = {
            "requester": request.user,
            "workflow_id": request.data.get("workflow_id"),
            "note": request.data.get("note") or "",
            "deliver_to": _list(request, "deliver_to"),
            "deliver_cc": _list(request, "deliver_cc"),
            "watchers": _list(request, "watchers"),
            "presigned_by": (request.data.get("presigned_by") or "").strip() or None,
        }
        if request.data.get("mode") == "split" and len(files) > 1:
            titles = request.data.getlist("titles") if hasattr(request.data, "getlist") else request.data.get("titles") or []
            base = request.data.get("title") or ""
            titles = [(titles[i] if i < len(titles) else "") or base for i in range(len(files))]
            reqs = services.file_requests_split(titles=titles, files=files, **common)
            return Response({"requests": [request_dict(r, request.user) for r in reqs]}, status=status.HTTP_201_CREATED)
        req = services.file_request(title=request.data.get("title") or "", files=files, **common)
        return Response(request_dict(req, request.user), status=status.HTTP_201_CREATED)


class SignatureView(APIView):
    """The caller's own saved signature: GET (PNG as base64), PUT {image}, DELETE."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        png = services.signature_png(request.user)
        return Response({"has_signature": png is not None, "image": base64.b64encode(png).decode() if png else None})

    def put(self, request):
        if "strokes" in request.data:
            # The mobile app: pen strokes drawn on the phone, rendered here.
            png = signing.render_strokes(request.data.get("strokes"), request.data.get("width"), request.data.get("height"))
            services.save_signature(request.user, png)
            return self.get(request)
        raw = str(request.data.get("image") or "")
        if raw.startswith("data:"):
            raw = raw.split(",", 1)[-1]
        try:
            data = base64.b64decode(raw, validate=True)
        except (binascii.Error, ValueError):
            raise ValidationError({"image": "صورة غير صالحة."})
        services.save_signature(request.user, data)
        return self.get(request)

    def delete(self, request):
        services.delete_signature(request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)


class VerifyThrottle(SimpleRateThrottle):
    scope = "signature_verify"
    rate = "30/min"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": str(request.user.pk)}


class VerifySignatureView(APIView):
    """GET ?code=XXXX-XXXX: is this printed signature real? Who, when, which
    request — never its content. Any signed-in employee."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [VerifyThrottle]

    def get(self, request):
        return Response(services.verify_signature(request.user, request.query_params.get("code") or ""))
