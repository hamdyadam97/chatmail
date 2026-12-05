"""Appointments with a manager (user decision 2026-12-03): the manager opens
receiving hours; an employee sees only the free times (never the manager's
schedule) and asks for one; the manager — or the office manager they name —
confirms, declines or proposes another time. A confirmed appointment becomes a
meeting reminder for both.

The subject is sealed (apps.vault, purpose "appointment", bound to the row)
and never enters a notification, an e-mail or the audit log (SEC-03/11).
Read access comes only from taking part: the requester, the host, and the
host's office manager."""
import uuid

from django.conf import settings
from django.db import models


class BookingProfile(models.Model):
    """One person's receiving hours. Off until they turn it on."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="booking_profile")
    enabled = models.BooleanField(default=False)
    slot_minutes = models.PositiveSmallIntegerField(default=30)
    # {"6": [["10:00", "13:00"]], ...} — Python weekday (Monday = 0), local time.
    hours = models.JSONField(default=dict, blank=True)
    # The kinds this person accepts (subset of Appointment.KINDS).
    kinds = models.JSONField(default=list, blank=True)
    # Office manager: sees and answers the requests on this person's behalf.
    delegate = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "booking_profiles"


class BlockedPeriod(models.Model):
    """Days the host does not receive (travel, leave). The note is sealed."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    profile = models.ForeignKey(BookingProfile, on_delete=models.CASCADE, related_name="blocks")
    start_date = models.DateField()
    end_date = models.DateField()
    note_enc = models.BinaryField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "booking_blocks"
        ordering = ["start_date"]


class Appointment(models.Model):
    KINDS = [
        ("meeting", "اجتماع"),
        ("visit", "زيارة"),
        ("interview", "مقابلة"),
        ("other", "أخرى"),
    ]
    STATUSES = [
        ("pending", "بانتظار التأكيد"),
        ("proposed", "اقتُرح وقت آخر"),
        ("confirmed", "مؤكد"),
        ("declined", "اعتُذر عنه"),
        ("cancelled", "أُلغي"),
        ("expired", "انتهت مهلته"),
    ]
    # These hold their time: nobody else can ask for it meanwhile.
    HOLDING = ("pending", "proposed", "confirmed")

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    host = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    requester = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    kind = models.CharField(max_length=12, choices=KINDS)
    start_at = models.DateTimeField()
    end_at = models.DateTimeField()
    # status "proposed": the other time the host offered (it holds that time).
    proposed_start_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=12, choices=STATUSES, default="pending")
    # {"subject"} sealed to this row.
    content_enc = models.BinaryField()
    decided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    decided_at = models.DateTimeField(null=True, blank=True)
    # The meeting reminder made on confirmation (both are reminded before it).
    reminder = models.ForeignKey(
        "reminders.Reminder", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "appointments"
        indexes = [
            models.Index(fields=["host", "start_at"], name="idx_appt_host_start"),
            models.Index(fields=["requester", "-created_at"], name="idx_appt_requester"),
            models.Index(fields=["status", "start_at"], name="idx_appt_status_start"),
        ]
