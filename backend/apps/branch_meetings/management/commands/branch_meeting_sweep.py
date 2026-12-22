"""«اجتماعات الفروع» (every minute, from correspondence-user-reminders.service):
the 09:00 / 09:45 notices, «لم يُعقد» at 10:00, the minutes locked at 10:30,
the «إنذار» on repeated misses, and the Saturday reminder of an unsubmitted
weekly report. Idempotent."""
from django.core.management.base import BaseCommand

from apps.branch_meetings import weekly
from apps.branch_meetings.services import sweep


class Command(BaseCommand):
    help = "Branch meetings: due/remind notices, missed days, auto-close, warnings."

    def handle(self, *args, **options):
        r = sweep()
        r["weekly_due"] = weekly.sweep()
        self.stdout.write(
            f"branch meetings: due={r['due']} reminded={r['reminded']} missed={r['missed']} "
            f"exempt={r['exempt']} auto_closed={r['auto_closed']} weekly_due={r['weekly_due']}"
        )
