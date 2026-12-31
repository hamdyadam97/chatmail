"""The store-review sandbox: a demo account for Google Play / App Store
reviewers, in an institute of its own that never meets the real staff
(apps/org/sandbox.py, user decision 2026-12-30).

    manage.py setup_store_review                    # creates it; asks the reviewer's password (twice)
    manage.py setup_store_review --reset-password   # sets a new password on the existing account

Idempotent: running it again creates nothing twice. It makes
  * the institute «معهد تجريبي (مراجعة المتاجر)» (code REVIEW, is_sandbox) and one branch;
  * `store.review` — the account the reviewers sign in with (no forced change:
    the reviewers sign in again on every update);
  * two made-up colleagues who cannot sign in;
  * a welcome correspondence and a chat message to the reviewer, so the
    screens are not empty (and screenshots show no real names).
The password is read from the terminal, never from the command line, and is
not printed or logged.
"""
import uuid
from getpass import getpass

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.accounts.models import User
from apps.accounts.password_policy import validate_password_policy
from apps.audit.services import log

REVIEWER = "store.review"
INSTITUTE_CODE = "REVIEW"
PEOPLE = [
    # username, first name, last name, job title
    (REVIEWER, "حساب", "المراجعة", "موظف"),
    ("demo.manager", "مدير", "الفرع التجريبي", "مدير الفرع"),
    ("demo.colleague", "زميل", "تجريبي", "موظف"),
]
# Fixed ids, so a second run finds the sample items instead of adding more.
WELCOME_REF = uuid.UUID("5e0c1a7e-0000-4000-8000-000000000001")
CHAT_MSG = uuid.UUID("5e0c1a7e-0000-4000-8000-000000000002")


class Command(BaseCommand):
    help = "Create (or refresh) the isolated demo account for app-store reviewers."

    def add_arguments(self, parser):
        parser.add_argument("--reset-password", action="store_true", help="set a new password for store.review")
        parser.add_argument("--by", default=None, help="administrator recorded as the creator (default: the system admin)")

    def handle(self, *args, **opts):
        from apps.authorization.services import grant_default_role, system_admin
        from apps.org.models import Branch, EmployeeMembership, Institute, Organization

        admin = system_admin(opts["by"])
        if admin is None:
            raise CommandError(f"no user {opts['by']!r}" if opts["by"] else "no active system admin (use --by)")
        org = Organization.objects.first()
        if org is None:
            raise CommandError("no organization yet")

        existing = User.objects.filter(username=REVIEWER).first()
        password = None
        if existing is None or opts["reset_password"]:
            password = getpass(f"Password for {REVIEWER}: ")
            if password != getpass("Again: "):
                raise CommandError("the two entries differ")
            try:
                validate_password_policy(REVIEWER, password)
            except ValidationError as exc:
                raise CommandError(f"password refused: {exc.detail}") from exc

        with transaction.atomic():
            inst, made = Institute.objects.get_or_create(
                code=INSTITUTE_CODE,
                defaults={"organization": org, "name": "معهد تجريبي (مراجعة المتاجر)", "is_sandbox": True},
            )
            if not inst.is_sandbox:
                raise CommandError(f"institute {INSTITUTE_CODE} exists and is not the sandbox — refusing to touch it")
            self.stdout.write(("created " if made else "found ") + f"institute {inst.code}")
            branch, _ = Branch.objects.get_or_create(institute=inst, code="DEMO", defaults={"name": "الفرع التجريبي"})

            users = {}
            for username, first, last, title in PEOPLE:
                u = User.objects.filter(username=username).first()
                if u is not None and not EmployeeMembership.objects.filter(user=u, institute=inst).exists():
                    raise CommandError(f"{username!r} is a real account — refusing to touch it")
                if u is None:
                    u = User(username=username, first_name=first, last_name=last, must_change_password=False)
                    u.full_name = u.get_full_name()
                    u.set_unusable_password()
                    u.save()
                    EmployeeMembership.objects.create(user=u, institute=inst, branch=branch, job_title=title,
                                                      is_primary=True, started_on=timezone.localdate())
                    grant_default_role(u, inst, granted_by=admin)
                    log(actor=admin, action="account_created", target_type="user", target_id=u.id,
                        metadata={"store_review": True})
                    self.stdout.write(f"created {username}")
                users[username] = u

            reviewer = users[REVIEWER]
            if password is not None:
                reviewer.set_password(password)
                reviewer.must_change_password = False
                reviewer.password_changed_at = timezone.now()
                reviewer.save(update_fields=["password", "must_change_password", "password_changed_at"])
                log(actor=admin, action="password_reset", target_type="user", target_id=reviewer.id,
                    metadata={"store_review": True})
                self.stdout.write(f"password set for {REVIEWER}")

        self._samples(users)
        self.stdout.write(f"done — reviewers sign in as {REVIEWER}")

    def _samples(self, users):
        from apps.correspondence import services as corr
        from apps.messaging import services as chat

        reviewer, manager, colleague = users[REVIEWER], users["demo.manager"], users["demo.colleague"]
        corr.create_correspondence(
            requester=manager, to_ids=[reviewer.id], cc_ids=[colleague.id], bcc_ids=[],
            priority="normal", classification="normal", due_date=None, membership_id=None,
            client_ref=WELCOME_REF, subject="مرحبًا بك في نظام المراسلات",
            body="هذه مراسلة تجريبية. يمكنك الرد عليها، أو إرسال مراسلة جديدة إلى زملائك في الفرع التجريبي.",
            attachment_ids=[], send=True, notify_recipients=False,
        )
        dm = chat.create_conversation(requester=colleague, type="dm", member_user_ids=[reviewer.id]).conversation
        chat.store_message(conversation=dm, requester=colleague, client_msg_id=CHAT_MSG,
                           content=chat.chat_content("أهلًا! هذه محادثة تجريبية — اكتب ردك هنا."))
