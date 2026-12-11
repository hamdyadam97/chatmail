"""«مهلة التدقيق» (hourly, from correspondence-reminders.service): start the
clock of audits waiting in a type with a deadline, remind the auditor once
before it ends, and close overdue audits as «تدقيق تلقائي». Idempotent."""
from django.core.management.base import BaseCommand

from apps.approvals.services import expire_audits


class Command(BaseCommand):
    help = "Audit deadlines: start, remind, and close overdue audits as «تدقيق تلقائي»."

    def handle(self, *args, **options):
        r = expire_audits()
        self.stdout.write(
            f"audit deadlines: started={r['started']} dropped={r['dropped']} reminded={r['reminded']} closed={r['closed']}"
        )
