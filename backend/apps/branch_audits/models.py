"""«طلب تدقيق» للفروع (user decision 2026-12-12).

The reverse of an expense request: an employee the administrator names (e.g.
the head-office accountant) sends one branch an audit request — to its
branch manager and its accountant, in one request. Either of them answers
(a note and files); the sender closes it or returns it. The branch has a
deadline (48 hours by default): a reminder before it ends; once it passes
unanswered a «إنذار» is recorded, the executive director is added to the
request and asked to decide (a notice to finish, لفت نظر، إنذار كتابي، خصم،
or more time). The request stays open until the branch answers.

Built on a correspondence like approval requests: read access comes only
from being a participant of it (the executives join as CC readers at the
deadline).
"""
import uuid

from django.conf import settings
from django.db import models


class BranchAuditConfig(models.Model):
    """One row (pk=1): who may send audit requests, and the branch's deadline."""

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    hours = models.PositiveSmallIntegerField(default=48)
    filer_ids = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_audit_config"


class BranchAccountant(models.Model):
    """«محاسب الفرع»: set once per branch; every audit request of the branch
    reaches them with the branch manager."""

    branch = models.OneToOneField("org.Branch", on_delete=models.CASCADE, primary_key=True, related_name="+")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_accountants"


class BranchAuditRequest(models.Model):
    STATUSES = [
        ("open", "عند الفرع"),
        ("answered", "تم الرد — بانتظار المراجعة"),
        ("closed", "مُغلق"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    correspondence = models.OneToOneField(
        "correspondence.Correspondence", on_delete=models.PROTECT, related_name="branch_audit"
    )
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    status = models.CharField(max_length=12, choices=STATUSES, default="open")
    due_at = models.DateTimeField(null=True, blank=True)
    reminded_at = models.DateTimeField(null=True, blank=True)
    # The current deadline passed unanswered (a «إنذار»); a new deadline clears it.
    overdue_at = models.DateTimeField(null=True, blank=True)
    # Last «still not done» sent to the executives (daily while it stays open).
    followed_up_at = models.DateTimeField(null=True, blank=True)
    warnings = models.PositiveSmallIntegerField(default=0)
    answered_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_audit_requests"
        indexes = [
            models.Index(fields=["status", "due_at"], name="idx_branch_audit_due"),
            models.Index(fields=["branch", "created_at"], name="idx_branch_audit_branch"),
        ]


class BranchAuditEvent(models.Model):
    KINDS = [
        ("filed", "أُرسل طلب التدقيق"),
        ("answered", "رد الفرع"),
        ("returned", "أُعيد للفرع"),
        ("closed", "أُغلق الطلب"),
        ("overdue", "إنذار — انتهت المهلة دون رد"),
        ("decision", "قرار المدير التنفيذي"),
    ]
    DECISIONS = [
        ("notice", "تنبيه بالإنهاء"),
        ("attention", "لفت نظر"),
        ("warning", "إنذار كتابي"),
        ("deduction", "خصم"),
        ("extension", "مهلة إضافية"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(BranchAuditRequest, on_delete=models.CASCADE, related_name="events")
    kind = models.CharField(max_length=12, choices=KINDS)
    actor = models.ForeignKey(  # None = the system (the deadline passed)
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    decision = models.CharField(max_length=12, choices=DECISIONS, blank=True, default="")
    amount = models.PositiveSmallIntegerField(null=True, blank=True)  # days of «خصم», hours of «مهلة إضافية»
    note_enc = models.BinaryField(null=True, blank=True)
    files = models.ManyToManyField("correspondence.StoredFile", blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_audit_events"
        indexes = [models.Index(fields=["request", "created_at"], name="idx_branch_audit_event")]
