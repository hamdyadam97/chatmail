"""Every minute (correspondence-user-reminders.timer): send the reminders whose
time has come, lapse appointment requests nobody answered by their time, and
follow up the orders to create a task («إنشاء مهمة») nobody confirmed."""
from django.core.management.base import BaseCommand

from apps.appointments.services import expire_due
from apps.reminders.services import send_due
from apps.task_orders.services import sweep as sweep_task_orders


class Command(BaseCommand):
    help = "Send due meeting / task / plain reminders (fixed titles, no content); expire unanswered appointments."

    def handle(self, *args, **options):
        n = send_due()
        if n:
            self.stdout.write(f"reminders sent: {n}")
        e = expire_due()
        if e:
            self.stdout.write(f"appointments expired: {e}")
        t = sweep_task_orders()
        if any(t.values()):
            self.stdout.write(f"task orders: reminded={t['reminded']} late={t['late']}")
