"""Undo «لم يُعقد» recorded on the very day a branch was switched on after its window.

Before `first_counted_day`, switching a branch on at noon made the next sweep
record today as missed. For each such row — status missed, written by the
sweep after the window had already ended, on the branch's `enabled_since`,
nobody attended — this removes the row and its «لم يُعقد» notifications and
moves `enabled_since` to the next day, so the reports start there.
A branch with a «إنذار» raised that day is left alone and listed.
Idempotent: a second run finds nothing.

    manage.py fix_late_enable_misses           # the list only
    manage.py fix_late_enable_misses --apply
"""
from datetime import timedelta

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.audit.services import log
from apps.branch_meetings import services as s
from apps.branch_meetings.models import BranchMeeting, BranchSite, MeetingAttendance, MeetingWarning
from apps.notifications.models import Notification

# The sweep runs every minute: a row written this long after the window ended
# means the branch was not switched on yet when the window closed.
LATE = timedelta(minutes=5)


def late_misses():
    cfg = s.config()
    out = []
    for site in BranchSite.objects.filter(enabled=True, enabled_since__isnull=False).select_related("branch"):
        m = BranchMeeting.objects.filter(branch=site.branch, date=site.enabled_since, status="missed",
                                         closed_by_system=True).first()
        if m is None or m.closed_at is None or m.closed_at < s.window(m.date, cfg)["end"] + LATE:
            continue
        if MeetingAttendance.objects.filter(meeting=m).exists():
            continue
        out.append((site, m))
    return out


class Command(BaseCommand):
    help = "Remove «missed» rows recorded on the day a branch was switched on after its window. List only unless --apply."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true")

    def handle(self, *args, apply, **opts):
        found = late_misses()
        if not found:
            self.stdout.write("مفيش حاجة تتصلح.")
            return
        fixed = kept = 0
        for site, m in found:
            warned = MeetingWarning.objects.filter(branch=site.branch, created_at__date=m.date).exists()
            mark = "✗ فيه إنذار اتعمل — سيبته" if warned else "✓"
            starts = s.next_working_day(m.date + timedelta(days=1))
            self.stdout.write(f"{mark} {site.branch.name} — {m.date} «لم يُعقد» → يبدأ من {starts}")
            if warned:
                kept += 1
                continue
            if not apply:
                continue
            with transaction.atomic():
                Notification.objects.filter(kind="branch_meeting_missed", ref_type=s.REF, ref_id=m.id).delete()
                m.delete()
                site.enabled_since = starts
                site.save(update_fields=["enabled_since", "updated_at"])
            fixed += 1
        if not apply:
            self.stdout.write(f"\nمعاينة بس: {len(found) - kept} فرع هيتصلح. شغّل نفس الأمر وزوّد --apply.")
            return
        log(action="branch_meeting_late_enable_fixed", target_type="branch_meeting_config", target_id=None,
            metadata={"fixed": fixed, "kept": kept})
        self.stdout.write(self.style.SUCCESS(f"\nاتصلح {fixed} فرع."))
