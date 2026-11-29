"""Give every open request of a type its executor (deploy.sh runs it each time; idempotent).

A type's executor may have been set before this was automatic, or the
requests sit under an older retired type of the same name. Prints counts per
type only — no content.
"""
from django.core.management.base import BaseCommand
from django.db import transaction
from django.db.models import Count

from apps.approvals import services
from apps.approvals.models import ApprovalRequest, ApprovalWorkflow


class Command(BaseCommand):
    help = "Move open requests (pending / approved) of each request type to the type's executor."

    def handle(self, *args, **options):
        types = ApprovalWorkflow.objects.filter(is_active=True, signable=True, executor__isnull=False).select_related("executor")
        for w in types:
            with transaction.atomic():
                moved = services.assign_executor(w, w.executor)
            followed = dict(
                ApprovalRequest.objects.filter(executor=w.executor).values_list("status").annotate(n=Count("id"))
            )
            self.stdout.write(f"{w.name}: executor={w.executor.username} moved={moved} followed={followed}")
        if not types:
            self.stdout.write("no request type has an executor")
