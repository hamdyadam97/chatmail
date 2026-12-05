"""Every minute (correspondence-user-reminders.timer): send the reminders whose
time has come, and lapse appointment requests nobody answered by their time."""
from django.core.management.base import BaseCommand

from apps.appointments.services import expire_due
from apps.reminders.services import send_due


class Command(BaseCommand):
    help = "Send due meeting / task / plain reminders (fixed titles, no content); expire unanswered appointments."

    def handle(self, *args, **options):
        n = send_due()
        if n:
            self.stdout.write(f"reminders sent: {n}")
        e = expire_due()
        if e:
            self.stdout.write(f"appointments expired: {e}")
