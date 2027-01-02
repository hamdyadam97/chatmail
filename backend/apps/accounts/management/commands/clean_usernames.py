"""Strip hidden format characters (RLM/LRM, zero-width, BOM) from stored login names
(user decision 2027-01-02, after "\u200fmahawaqaa" on 2026-12-30). New names are
cleaned where they come in (the admin form, the import, login); this catches the
ones saved before. Idempotent: run by deploy.sh on every update, a no-op once clean.

A cleaned name that is already another account's (or another employee's external
address) is left as it is and reported: an administrator decides with rename_user.
Audited as username_changed; the tasks system gets the new name (matched by id).
"""
from django.core.management.base import BaseCommand
from django.db import transaction

from apps.accounts.employee_import import clean_username
from apps.accounts.models import User
from apps.audit.services import log


class Command(BaseCommand):
    help = "Remove hidden characters from login names (dry run with --check)."

    def add_arguments(self, parser):
        parser.add_argument("--check", action="store_true", help="only list what would change")

    def handle(self, *args, check=False, **opts):
        from apps.accounts import tasks_sync
        from apps.external_mail.models import ExternalMailbox

        dirty = [u for u in User.objects.filter(purged_at__isnull=True).only("id", "username")
                 if clean_username(u.username) != u.username]
        renamed, blocked = [], []
        for user in dirty:
            new = clean_username(user.username)
            taken = (not new or User.objects.filter(username__iexact=new).exclude(id=user.id).exists()
                     or ExternalMailbox.objects.filter(local_part__iexact=new).exclude(user=user).exists())
            if taken:
                blocked.append(user)
                continue
            if check:
                renamed.append(user)
                continue
            with transaction.atomic():
                old = user.username
                user.username = new
                user.save(update_fields=["username", "updated_at"])
                # Names only (the old one differs by invisible characters): no content.
                log(actor=None, action="username_changed", target_type="user", target_id=user.id,
                    metadata={"old": old, "new": new, "via": "manage.py clean_usernames"})
            renamed.append(user)
        if renamed and not check:
            tasks_sync.send_users([u.id for u in renamed])
        verb = "would clean" if check else "cleaned"
        self.stdout.write(f"{verb} {len(renamed)} login name(s)")
        for user in renamed:
            self.stdout.write(f"  {clean_username(user.username)!r}")
        for user in blocked:
            self.stdout.write(self.style.WARNING(
                f"  left as is: {user.username!r} — {clean_username(user.username)!r} is already taken (use rename_user)"))
