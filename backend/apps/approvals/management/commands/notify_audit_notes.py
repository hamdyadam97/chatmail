"""Tell the requester about every audit note still waiting on their request
(user decision 2026-12-26: «أي ملاحظة على طلب عندهم توصله»).

Since 2026-12-26 «ملاحظة تدقيق» notifies the requester itself
(services.audit → approval_audit_noted); this catches the notes written
before. deploy.sh runs it each time; idempotent: a requester already told
about the request's latest note is skipped. Prints counts only — no content.
"""
from django.core.management.base import BaseCommand

from apps.approvals.models import ApprovalEvent, ApprovalRequest
from apps.notifications.models import Notification
from apps.notifications.services import notify


class Command(BaseCommand):
    help = "Notify requesters of the audit notes still waiting on their requests (once per note)."

    def handle(self, *args, **options):
        told = skipped = 0
        flagged = ApprovalRequest.objects.filter(status="completed", audit_state="flagged").only(
            "id", "requested_by_id", "executor_id", "auditor_id")
        for req in flagged:
            note = (ApprovalEvent.objects.filter(request=req, kind="audit_flagged")
                    .order_by("-created_at").values("created_at", "actor_id").first())
            owner = req.requested_by_id
            if note is None or owner in (None, req.executor_id, note["actor_id"]):
                continue
            if Notification.objects.filter(user_id=owner, kind="approval_audit_noted", ref_id=req.id,
                                           created_at__gte=note["created_at"]).exists():
                skipped += 1
                continue
            notify([owner], "approval_audit_noted", ref_type="approval_request", ref_id=req.id,
                   actor=req.auditor if req.auditor_id else None)
            told += 1
        self.stdout.write(f"audit notes: requesters told={told} already told={skipped}")
