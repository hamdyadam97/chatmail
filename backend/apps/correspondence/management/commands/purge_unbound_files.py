"""Remove uploaded files that were never used (nightly, systemd timer
``correspondence-cleanup``). Idempotent; prints counts only."""
from django.core.management.base import BaseCommand, CommandError

from apps.correspondence.cleanup import DEFAULT_DAYS, DraftsUnreadable, purge_unbound_files


class Command(BaseCommand):
    help = "Delete uploaded files that nothing uses after a grace period (default a week)."

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=DEFAULT_DAYS, help="grace period in days (minimum 2)")
        parser.add_argument("--dry-run", action="store_true", help="count only, delete nothing")

    def handle(self, *args, days, dry_run, **opts):
        if days < 2:
            raise CommandError("--days must be at least 2: a file being attached right now must not go.")
        try:
            out = purge_unbound_files(days=days, dry_run=dry_run)
        except DraftsUnreadable:
            raise CommandError("A saved draft did not open (check CONTENT_ENCRYPTION_KEY). Nothing was deleted.")
        mb = out["bytes"] / (1024 * 1024)
        verb = "would delete" if dry_run else "deleted"
        self.stdout.write(f"unused files older than {days} days: {out['files']} ({mb:.1f} MB); {verb} {out['files'] if dry_run else out['deleted']}")
