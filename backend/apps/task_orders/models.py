"""«إنشاء مهمة» من محادثة أو طلب (user decision 2026-12-15).

A manager reading a conversation (or a request) orders an employee to create
a task for it in the company's separate tasks program, optionally naming who
the task is for. The employee confirms «تم إنشاء المهمة»; the task itself is
followed in that program, not here.

Each order is a correspondence of its own, from the manager to the employee
(read access: those two). The conversation it is about is `source`: the
employee joins it as a CC reader. Unconfirmed after the first limit (4 working
hours) the employee is reminded; after the second (8) the manager is told and
decides. Handing it to someone else closes this order and opens a new one, so
the new employee never sees what was decided on the previous one.
"""
import uuid

from django.conf import settings
from django.db import models


def default_off_days() -> list[int]:
    return [4]  # Friday (Monday = 0)


class TaskOrderConfig(models.Model):
    """One row (pk=1): the two limits, counted in working hours only."""

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    remind_hours = models.PositiveSmallIntegerField(default=4)
    escalate_hours = models.PositiveSmallIntegerField(default=8)
    work_start = models.PositiveSmallIntegerField(default=9)
    work_end = models.PositiveSmallIntegerField(default=21)
    off_days = models.JSONField(default=default_off_days, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "task_order_config"


class TaskOrder(models.Model):
    STATUSES = [
        ("open", "بانتظار إنشاء المهمة"),
        ("created", "أُنشئت المهمة"),
        ("replaced", "نُقل لموظف آخر"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    # The order itself, as mail from the manager to the employee.
    correspondence = models.OneToOneField(
        "correspondence.Correspondence", on_delete=models.PROTECT, related_name="task_order"
    )
    # What it is about: a conversation (`approval` when ordered from a request's
    # page) — or a follow-up item of a branch's daily meeting (`meeting_action`).
    source = models.ForeignKey(
        "correspondence.Correspondence", on_delete=models.PROTECT, null=True, blank=True, related_name="task_orders"
    )
    meeting_action = models.ForeignKey(
        "branch_meetings.MeetingAction", on_delete=models.PROTECT, null=True, blank=True, related_name="task_orders"
    )
    approval = models.ForeignKey(
        "approvals.ApprovalRequest", on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    ordered_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    assignee = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    # Who the task is for; None = the assignee chooses.
    performer = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    note_enc = models.BinaryField(null=True, blank=True)
    status = models.CharField(max_length=12, choices=STATUSES, default="open")
    remind_at = models.DateTimeField(null=True, blank=True)
    escalate_at = models.DateTimeField()
    reminded_at = models.DateTimeField(null=True, blank=True)
    # The current limit passed unconfirmed; more time clears it.
    escalated_at = models.DateTimeField(null=True, blank=True)
    done_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "task_orders"
        indexes = [
            models.Index(fields=["status", "escalate_at"], name="idx_task_order_due"),
            models.Index(fields=["assignee", "status"], name="idx_task_order_assignee"),
        ]


class TaskOrderEvent(models.Model):
    KINDS = [
        ("ordered", "كُلّف بإنشاء المهمة"),
        ("late", "انتهى الوقت دون إنشاء المهمة"),
        ("decision", "قرار صاحب التكليف"),
        ("created", "تم إنشاء المهمة"),
        ("replaced", "نُقل التكليف لموظف آخر"),
        ("comment", "تعليق"),
        ("question", "استفسار"),
    ]
    DECISIONS = [
        ("guidance", "توجيه"),
        ("warning", "تحذير"),
        ("deduction", "خصم"),
        ("extension", "مهلة إضافية"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    order = models.ForeignKey(TaskOrder, on_delete=models.CASCADE, related_name="events")
    kind = models.CharField(max_length=12, choices=KINDS)
    actor = models.ForeignKey(  # None = the system
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    decision = models.CharField(max_length=12, choices=DECISIONS, blank=True, default="")
    amount = models.PositiveSmallIntegerField(null=True, blank=True)  # days of «خصم», working hours of «مهلة إضافية»
    note_enc = models.BinaryField(null=True, blank=True)
    # Files on a discussion message (2026-12-28): sealed like every attachment,
    # downloadable by the order's two sides only.
    files = models.ManyToManyField("correspondence.StoredFile", blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "task_order_events"
        indexes = [models.Index(fields=["order", "created_at"], name="idx_task_order_event")]
