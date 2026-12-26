"""«مهلة التدقيق» in working hours (user decision 2026-12-26: «أعد حسابات
الطلبات القديمة»): the audits still waiting get their deadline recomputed from
the moment their clock started (deadline − the type's hours, the old plain-clock
rule), skipping Fridays and the official holidays. Runs once, as a migration."""
from datetime import timedelta

from django.db import migrations


def recompute(apps, schema_editor):
    from apps.approvals import worktime

    Request = apps.get_model("approvals", "ApprovalRequest")
    Holiday = apps.get_model("branch_meetings", "MeetingHoliday")
    holidays = set(Holiday.objects.values_list("date", flat=True))
    rows = Request.objects.filter(status="completed", audit_state="pending", audit_due_at__isnull=False,
                                  workflow__audit_hours__isnull=False).select_related("workflow")
    for req in rows:
        hours = timedelta(hours=req.workflow.audit_hours)
        start = req.audit_due_at - hours
        due = worktime.add_working(start, hours, holidays)
        if due != req.audit_due_at:
            Request.objects.filter(pk=req.pk).update(audit_due_at=due)


class Migration(migrations.Migration):
    dependencies = [
        ("approvals", "0023_cancel_event"),
        ("branch_meetings", "0013_marketers"),
    ]

    operations = [migrations.RunPython(recompute, migrations.RunPython.noop)]
