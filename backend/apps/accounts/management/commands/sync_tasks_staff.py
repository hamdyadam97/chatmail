"""Send every employee and branch to «صرخة – المهام» (see apps.accounts.tasks_sync).
The full transfer: once at first, or after the tasks system was down (each change is
sent the moment the administrator makes it). Prints counts only. --dry-run builds the
list without sending it."""
from django.core.management.base import BaseCommand, CommandError

from apps.accounts import tasks_sync


class Command(BaseCommand):
    help = "Sync the staff to the tasks system (counts only)."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, dry_run=False, **options):
        if dry_run:
            payload, skipped = tasks_sync.build_payload()
            self.stdout.write(f"would send {len(payload['employees'])} employees, {len(payload['branches'])} branches; "
                              f"{skipped} without a mailbox address")
            return
        if not tasks_sync.enabled():
            self.stdout.write("tasks sync is off (TASKS_SYNC_URL / TASKS_SYNC_TOKEN not set)")
            return
        try:
            counts = tasks_sync.push()
        except Exception as exc:  # noqa: BLE001 — a fixed message, never the payload
            raise CommandError(f"tasks sync failed: {type(exc).__name__}: {exc}"[:300])
        self.stdout.write(" ".join(f"{k}={v}" for k, v in counts.items()))
