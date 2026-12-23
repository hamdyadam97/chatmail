"""«اجتماعات الفروع» (every minute, from correspondence-user-reminders.service):
the 09:00 / 09:45 notices, «لم يُعقد» at 10:00, the minutes locked at 10:30,
the «إنذار» on repeated misses, and the Saturday reminder of an unsubmitted
weekly report, the supervisory-visit reminders and the Sunday «تقييم الأسبوع» alert. Idempotent."""
from django.core.management.base import BaseCommand

from apps.branch_meetings import visits, week_eval, weekly, wka_submit
from apps.branch_meetings.services import sweep


class Command(BaseCommand):
    help = "Branch meetings: due/remind notices, missed days, auto-close, warnings."

    def handle(self, *args, **options):
        r = sweep()
        r["weekly_due"] = weekly.sweep()
        r.update(visits.sweep())
        r["wka_due"] = wka_submit.sweep()
        r["week_low"] = week_eval.sweep()
        self.stdout.write(
            f"branch meetings: due={r['due']} reminded={r['reminded']} missed={r['missed']} "
            f"exempt={r['exempt']} auto_closed={r['auto_closed']} weekly_due={r['weekly_due']} "
            f"visit_record_due={r['visit_record_due']} visit_overdue={r['visit_overdue']} wka_due={r['wka_due']} week_low={r['week_low']}"
        )
