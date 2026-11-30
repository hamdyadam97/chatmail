"""Every minute (correspondence-user-reminders.timer): send the reminders whose time has come."""
from django.core.management.base import BaseCommand

from apps.reminders.services import send_due


class Command(BaseCommand):
    help = "Send due meeting / task / plain reminders (fixed titles, no content)."

    def handle(self, *args, **options):
        n = send_due()
        if n:
            self.stdout.write(f"reminders sent: {n}")
