"""Reminders (user decision 2026-11-30): a meeting, a task with a due time, or
a plain reminder — for oneself or for anyone. The title and details are
sealed (apps.vault, purpose "reminder", bound to the row) and never enter a
notification, an e-mail or the audit log (SEC-03/11). Read access comes only
from taking part: the creator and the people it is for."""
import uuid

from django.conf import settings
from django.db import models


class Reminder(models.Model):
    KINDS = [
        ("meeting", "اجتماع"),
        ("task", "مهمة"),
        ("note", "تذكير"),
    ]
    RECURRENCE = [
        ("none", "مرة واحدة"),
        ("daily", "يوميًا"),
        ("weekly", "أسبوعيًا"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    kind = models.CharField(max_length=8, choices=KINDS)
    # {"title", "details"} sealed to this row.
    content_enc = models.BinaryField()
    # Meeting: when it starts. Task: when it is due. Plain: when to remind.
    at = models.DateTimeField()
    # Minutes before `at` to remind (e.g. [1440, 60]); 0 = at the time itself.
    alerts = models.JSONField(default=list, blank=True)
    # Task: after the due time, ask again every N minutes until done (None = once).
    repeat_minutes = models.PositiveIntegerField(null=True, blank=True)
    # Plain reminder: repeat daily / weekly.
    recurrence = models.CharField(max_length=8, choices=RECURRENCE, default="none")
    created_at = models.DateTimeField(auto_now_add=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "reminders"
        indexes = [models.Index(fields=["created_by", "-at"], name="idx_reminder_creator_at")]


class ReminderTarget(models.Model):
    """One person a reminder is for (the creator too, when it is for them)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    reminder = models.ForeignKey(Reminder, on_delete=models.CASCADE, related_name="targets")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    # When the next notification is due (None = nothing left to send).
    next_at = models.DateTimeField(null=True, blank=True)
    last_sent_at = models.DateTimeField(null=True, blank=True)
    sent_count = models.PositiveIntegerField(default=0)
    # Task: «تمّت». Stops the reminders for this person.
    done_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "reminder_targets"
        constraints = [models.UniqueConstraint(fields=["reminder", "user"], name="uq_reminder_target")]
        indexes = [
            models.Index(fields=["next_at"], name="idx_reminder_target_next"),
            models.Index(fields=["user", "done_at"], name="idx_reminder_target_user"),
        ]
