"""«طلبات التدقيق» deadlines (hourly, from correspondence-reminders.service):
remind the branch before its deadline, record a «إنذار» and escalate to the
executives when it passes, and tell them daily while it stays unanswered.
Idempotent."""
from django.core.management.base import BaseCommand

from apps.branch_audits.services import sweep


class Command(BaseCommand):
    help = "Branch audit requests: the executives as readers, reminders, warnings at the deadline, daily follow-ups."

    def handle(self, *args, **options):
        r = sweep()
        self.stdout.write(
            f"branch audits: reminded={r['reminded']} overdue={r['overdue']} followed_up={r['followed_up']} "
            f"executives_added={r['executives_added']}"
        )
