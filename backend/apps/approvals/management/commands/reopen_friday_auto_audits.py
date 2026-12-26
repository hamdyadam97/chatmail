"""Requests closed «تدقيق تلقائي» only because a Friday (or an official holiday)
was counted in «مهلة التدقيق» before it became working hours (user decision
2026-12-26: «اللي قفل قبل كده هنعمل فيه ايه؟» → this command).

For each auto-closed audit: its clock started at the last «تم التنفيذ» /
«أعاد المنفّذ الإرسال» / «إعادة فتح التدقيق» event before it closed. The
deadline is recomputed from there in working hours; if it had not run out
when the request was closed, the Friday closed it.

Without --apply: a table only, nothing changes. With --apply --by <username>
(a system administrator): each one is reopened exactly like the «إعادة فتح
التدقيق» button — «لم يدقق» with a fresh full deadline, the auditor is told,
audited as that administrator. Idempotent: a reopened request is no longer
auto-closed; one closed again under working hours is never picked (its
recomputed deadline is the one it really had).
"""
from datetime import timedelta

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.accounts.models import User
from apps.approvals import services, worktime
from apps.approvals.models import ApprovalEvent, ApprovalRequest
from apps.authorization.services import has_permission

CLOCK_STARTS = ("executed", "audit_resent", "audit_reopened")


def friday_closed():
    """[(request, clock start, the working-hours deadline)] closed before it."""
    rows = []
    auto = ApprovalRequest.objects.filter(
        status="completed", audit_state="passed", audit_auto=True, auditor__isnull=False,
        audited_at__isnull=False, workflow__audit_hours__isnull=False,
    ).select_related("workflow", "auditor", "correspondence").order_by("audited_at")
    for req in auto:
        start = (ApprovalEvent.objects.filter(request=req, kind__in=CLOCK_STARTS, created_at__lte=req.audited_at)
                 .order_by("-created_at").values_list("created_at", flat=True).first())
        if start is None:
            continue
        due = worktime.add_working(start, timedelta(hours=req.workflow.audit_hours), worktime.holidays_near(start))
        if due > req.audited_at:
            rows.append((req, start, due))
    return rows


class Command(BaseCommand):
    help = "Auto-closed audits that only a Friday or a holiday closed: list them; --apply --by <admin> reopens them."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Reopen them (otherwise only the table).")
        parser.add_argument("--by", default="", help="The system administrator's username the reopening is audited as.")

    def handle(self, *args, **options):
        actor = None
        if options["apply"]:
            if not options["by"]:
                raise CommandError("--apply needs --by <username> (a system administrator).")
            actor = User.objects.filter(username=options["by"], is_active=True).first()
            if actor is None:
                raise CommandError(f"No active account «{options['by']}».")
            if not has_permission(actor, "approvals.define", unit=None):
                raise CommandError(f"«{actor.username}» is not a system administrator.")

        rows = friday_closed()
        if not rows:
            self.stdout.write("No request was closed «تدقيق تلقائي» because of a Friday or a holiday.")
            return
        fmt = lambda t: timezone.localtime(t).strftime("%a %Y-%m-%d %H:%M")  # noqa: E731
        self.stdout.write(f"{len(rows)} request(s) closed early:")
        for req, start, due in rows:
            ref = req.correspondence.reference_number if req.correspondence_id else ""
            self.stdout.write(
                f"  {ref or str(req.id)[:8]:<20} {req.workflow.name} — auditor {req.auditor.full_name}: "
                f"reached the auditor {fmt(start)}, closed {fmt(req.audited_at)}, deadline in working hours {fmt(due)}"
            )
        if not options["apply"]:
            self.stdout.write("Nothing changed. Run with --apply --by <admin username> to reopen them.")
            return

        reopened = 0
        for req, _, _ in rows:
            try:
                services.reopen_audit(actor, req)
            except Exception as exc:  # noqa: BLE001 — report and go on with the rest
                self.stdout.write(self.style.WARNING(f"  {str(req.id)[:8]}: not reopened — {exc}"))
                continue
            reopened += 1
        self.stdout.write(self.style.SUCCESS(f"Reopened {reopened} of {len(rows)}: each is «لم يدقق» again with a full deadline."))
