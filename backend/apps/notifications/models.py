"""Notifications per docs/phase1/04-erd.md §4.2 (ط).

A notification never carries content: ``title_generic`` comes from a fixed
server-side catalog keyed by ``kind`` (see services.TITLES), and the target
is referenced by type + id only (SEC-11).
"""
import uuid

from django.conf import settings
from django.db import models


class Notification(models.Model):
    KINDS = [
        ("new_correspondence", "مراسلة جديدة"),
        ("correspondence_reply", "رد على مراسلة"),
        ("correspondence_forward", "إحالة"),
        ("approval_requested", "طلب اعتماد"),
        ("approval_decided", "قرار اعتماد"),  # older rows; new decisions use the kinds below
        ("approval_approved", "اعتماد طلب"),
        ("approval_rejected", "رفض طلب"),
        ("approval_returned", "إعادة طلب للمراجعة"),
        ("approval_deferred", "تأجيل طلب"),
        ("approval_step_approved", "تقدّم طلب"),
        ("approval_awaiting_manager", "طلب بانتظار المدير المباشر"),
        ("approval_overridden", "حسم المدير التنفيذي طلبًا"),
        ("approval_reminder", "تذكير بتوقيع طلب"),
        ("approval_delivered", "أُرسل الخطاب المعتمد"),
        ("approval_delivery_failed", "تعذر إرسال الخطاب المعتمد"),
        ("approval_to_execute", "طلب معتمد بانتظار تنفيذك"),
        ("approval_executed", "تم تنفيذ الطلب"),
        ("approval_not_executed", "تعذّر تنفيذ الطلب"),
        ("approval_cancelled", "أُلغي طلب معتمد قبل تنفيذه"),
        ("approval_comment", "تعليق على طلب"),
        ("approval_comment_reply", "رد على ملاحظة في طلب"),
        ("approval_reopen_requested", "طلب إعادة فتح طلب مرفوض"),
        ("approval_reopened", "أُعيد فتح طلب مرفوض"),
        ("approval_reopen_refused", "رُفض طلب إعادة الفتح"),
        ("device_alert", "تنبيه أجهزة"),
        ("announcement", "تعميم"),
        ("announcement_reminder", "تذكير بتعميم"),
        ("announcement_ack_overdue", "انتهت مهلة الإقرار بتعميم"),
        ("announcement_ack_violations", "مخالفون لم يقرّوا بتعميم"),
        ("announcement_ack_decision", "قرار بشأن عدم الإقرار بتعميم"),
        ("correspondence_due_soon", "اقتراب موعد الرد"),
        ("correspondence_overdue", "تجاوز موعد الرد"),
        ("correspondence_overdue_sender", "مراسلة صادرة متأخرة"),
        ("external_mail", "بريد خارجي"),
        ("login_approval", "طلب دخول من جهاز جديد"),
        ("reminder_meeting", "تذكير باجتماع"),
        ("reminder_task", "تذكير بمهمة"),
        ("reminder_task_overdue", "مهمة تجاوزت موعدها"),
        ("reminder_note", "تذكير"),
        ("reminder_assigned", "تذكير جديد لك"),
        ("reminder_done", "أُنجزت مهمة"),
        ("approval_watch_approved", "اعتُمد طلب أنت نسخة فيه"),
        ("approval_watch_rejected", "رُفض طلب أنت نسخة فيه"),
        ("approval_presigned", "رُفع طلب على أنه موقّع منك"),
        ("approval_disputed", "أفاد الموقّع أنه لم يوقّع طلبًا"),
        ("appointment_requested", "طلب موعد"),
        ("appointment_confirmed", "تأكيد موعد"),
        ("appointment_declined", "اعتذار عن موعد"),
        ("appointment_proposed", "اقتراح وقت آخر لموعد"),
        ("appointment_proposal_rejected", "رفض الوقت المقترح"),
        ("appointment_cancelled", "إلغاء موعد"),
        ("appointment_expired", "انتهاء مهلة طلب موعد"),
        ("approval_watch_filed", "طلب جديد للعلم"),
        ("approval_to_audit", "طلب منفَّذ بانتظار تدقيقك"),
        ("approval_audit_flagged", "ملاحظة تدقيق على طلب نفّذته"),
        ("approval_audit_noted", "ملاحظة تدقيق على طلبك"),
        ("approval_audited", "تم تدقيق طلب"),
        ("approval_audit_due", "مهلة تدقيق طلب تنتهي قريبًا"),
        ("approval_audit_auto", "تدقيق تلقائي لطلب — انتهت مهلة المدقق"),
        ("branch_audit_new", "طلب تدقيق جديد للفرع"),
        ("branch_audit_due", "مهلة طلب تدقيق تنتهي قريبًا"),
        ("branch_audit_overdue", "إنذار — انتهت مهلة طلب تدقيق"),
        ("branch_audit_escalated", "طلب تدقيق متأخر — بانتظار قرار"),
        ("branch_audit_still_open", "طلب تدقيق متأخر ما زال دون رد"),
        ("branch_audit_answered", "رد الفرع على طلب تدقيق"),
        ("branch_audit_returned", "أُعيد طلب تدقيق للفرع"),
        ("branch_audit_closed", "أُغلق طلب تدقيق"),
        ("branch_audit_decision", "قرار على طلب تدقيق متأخر"),
        ("branch_audit_watch_filed", "طلب تدقيق لفرع للعلم"),
        ("task_order_new", "تكليف بإنشاء مهمة"),
        ("task_order_due", "تذكير بإنشاء مهمة"),
        ("task_order_late", "تكليف بإنشاء مهمة بلا تفاعل"),
        ("task_order_created", "أُنشئت المهمة المطلوبة"),
        ("task_order_decision", "قرار على تكليف بإنشاء مهمة"),
        ("task_order_comment", "تعليق على تكليف بإنشاء مهمة"),
        ("task_order_question", "استفسار على تكليف بإنشاء مهمة"),
        ("approval_receipt_correction_requested", "طلب تصحيح إيصال تنفيذ"),
        ("approval_receipt_correction_approved", "اعتماد تصحيح إيصال تنفيذ"),
        ("approval_receipt_correction_rejected", "رفض تصحيح إيصال تنفيذ"),
        ("branch_meeting_due", "موعد الاجتماع اليومي للفرع"),
        ("branch_meeting_started", "بدأ الاجتماع اليومي للفرع"),
        ("branch_meeting_remind", "الاجتماع اليومي لم يبدأ بعد"),
        ("branch_meeting_missed", "لم يُعقد الاجتماع اليومي"),
        ("branch_meeting_warning", "إنذار — عدم عقد الاجتماع اليومي"),
        ("branch_meeting_head_warning", "إنذار — غياب رئيس قسم"),
        ("branch_weekly_due", "موعد تسليم التقرير الشامل الأسبوعي"),
        ("branch_weekly_submitted", "سُلّم التقرير الشامل الأسبوعي لفرع"),
        ("branch_visit_scheduled", "زيارة إشرافية مجدولة لفرع"),
        ("branch_visit_cancelled", "إلغاء زيارة إشرافية"),
        ("branch_visit_recorded", "محضر وتقييم زيارة إشرافية"),
        ("branch_visit_answered", "رد مدير الفرع على محضر زيارة"),
        ("branch_visit_record_due", "زيارة إشرافية بلا محضر"),
        ("branch_visit_overdue", "فرع بدون زيارة إشرافية منذ شهرين"),
        ("branch_visit_logged", "مكتب المدير التنفيذي سجّل محضر زيارة إشرافية"),
        ("branch_wka_due", "تذكير بتسليم تقييم WKA"),
        ("branch_wka_submitted", "تسليم تقييم WKA بتوقيع التعهد"),
        ("branch_wka_reopened", "إعادة فتح تقييم WKA للتعديل"),
        ("branch_week_low", "تنبيه — تقييم الأسبوع لفرع منخفض"),
        ("employee_eval_pending", "تقييم موظف بانتظار الاعتماد"),
        ("employee_eval_returned", "إعادة تقييم موظف للتعديل"),
        ("employee_eval_approved", "اعتماد تقييم موظف نهائيًا"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications"
    )
    kind = models.CharField(max_length=48, choices=KINDS)
    title_generic = models.CharField(max_length=200)
    ref_type = models.CharField(max_length=32, blank=True, default="")
    ref_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    read_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "notifications"
        indexes = [
            models.Index(fields=["user", "read_at"], name="idx_notification_user_read"),
            models.Index(fields=["user", "-created_at"], name="idx_notification_user_time"),
        ]

    def __str__(self):
        return f"{self.user_id}:{self.kind}"


class PushSubscription(models.Model):
    """A browser's Web Push subscription (RFC 8030/8291). One per browser
    profile: the endpoint is unique, and re-subscribing from the same browser
    under another account moves it (no cross-account notifications on a
    shared computer). Payloads are encrypted to the browser's p256dh key."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="push_subscriptions"
    )
    endpoint = models.URLField(max_length=1000, unique=True)
    p256dh = models.CharField(max_length=200)
    auth = models.CharField(max_length=100)
    user_agent = models.CharField(max_length=300, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    last_success_at = models.DateTimeField(null=True, blank=True)
    failures = models.IntegerField(default=0)

    class Meta:
        db_table = "push_subscriptions"


class AppPushToken(models.Model):
    """The mobile app's push address (an Expo push token, relayed by Expo to
    FCM / APNs). Unique: the same phone signing in with another account moves
    it, like PushSubscription. Carries the same fixed titles + actor name only."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="app_push_tokens"
    )
    token = models.CharField(max_length=200, unique=True)
    platform = models.CharField(max_length=16, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    last_success_at = models.DateTimeField(null=True, blank=True)
    failures = models.IntegerField(default=0)

    class Meta:
        db_table = "app_push_tokens"


class NotificationPreference(models.Model):
    """Per-user delivery preferences. Today only ``muted_kinds`` is honoured
    (muted kinds are still stored, just not pushed over WebSocket)."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        primary_key=True,
        related_name="notification_preferences",
    )
    prefs = models.JSONField(default=dict, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "notification_preferences"

    def muted_kinds(self) -> set[str]:
        return set(self.prefs.get("muted_kinds", []))
