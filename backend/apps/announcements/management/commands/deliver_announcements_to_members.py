"""Catch-up for employees who joined a unit before delivery was automatic
(deploy.sh runs it each time; idempotent). Prints counts only."""
from django.core.management.base import BaseCommand

from apps.accounts.models import User
from apps.announcements.services import deliver_to_member


class Command(BaseCommand):
    help = "Deliver published announcements to active employees of their target who are not recipients yet."

    def handle(self, *args, **options):
        people = total = 0
        for user in User.objects.filter(is_active=True, purged_at__isnull=True).iterator():
            n = deliver_to_member(user)
            if n:
                people += 1
                total += n
        self.stdout.write(f"announcements delivered to late joiners: {total} (to {people} employees)")
