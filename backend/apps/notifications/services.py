"""Notification fan-out: DB row + WebSocket push after commit.

``notify`` accepts a kind and a reference only — there is no parameter that
could carry a subject, body or any other content (SEC-11). Titles come from
the fixed catalog below.
"""
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction

from .models import Notification, NotificationPreference

TITLES = {
    "new_correspondence": "وصلتك مراسلة جديدة",
    "correspondence_reply": "وصلك رد على مراسلة",
    "correspondence_forward": "أُحيلت إليك مراسلة",
    "approval_requested": "لديك طلب اعتماد بانتظار قرارك",
    "approval_decided": "صدر قرار على طلب اعتماد قدّمته",
    "approval_approved": "اعتُمد طلبك نهائيًا",
    "approval_rejected": "رُفض طلبك",
    "approval_returned": "أُعيد طلبك إليك للمراجعة",
    "approval_deferred": "أُجِّل البتّ في طلبك",
    "approval_step_approved": "تقدّم طلبك: اعتُمدت خطوة وانتقل إلى الخطوة التالية",
    # To the executive (a later approver): visible now, decidable now.
    "approval_awaiting_manager": "طلب جديد بانتظار موافقة المدير المباشر — يمكنك اعتماده أو رفضه مباشرة",
    # To an earlier approver whose step the executive skipped.
    "approval_overridden": "حسم المدير التنفيذي طلبًا كان بانتظار قرارك",
    "approval_reminder": "المدير التنفيذي يطلب توقيعك على طلب بانتظار قرارك",
    "approval_delivered": "اعتُمد الخطاب وأُرسل إلى المستلمين",
    "approval_delivery_failed": "اعتُمد الخطاب لكن تعذر إرساله تلقائيًا — أرسله يدويًا",
    "approval_to_execute": "طلب معتمد بانتظار تنفيذك",
    "approval_executed": "تم تنفيذ الطلب",
    "approval_not_executed": "تعذّر تنفيذ الطلب — راجع الملاحظة",
    "approval_cancelled": "أُلغي طلب معتمد قبل تنفيذه — راجع السبب",
    "approval_comment": "تعليق جديد على طلب اعتماد",
    "approval_comment_reply": "وصلك رد على ملاحظتك في طلب اعتماد",
    "approval_reopen_requested": "طلب إعادة فتح طلب مرفوض — بانتظار قرارك",
    "approval_reopened": "وافق المدير التنفيذي على إعادة فتح طلب مرفوض",
    "approval_reopen_refused": "رُفض طلب إعادة فتح طلبك",
    "device_alert": "تغيّرت أجهزة حسابك — راجع قائمة أجهزتك",
    "announcement": "صدر تعميم جديد موجّه إليك",
    "announcement_reminder": "تذكير: تعميم بانتظار تأكيد اطلاعك",
    "announcement_ack_overdue": "انتهت مهلة الإقرار بالاطلاع على تعميم — سُجّلت عليك مخالفة",
    "announcement_ack_violations": "موظفون لم يقرّوا بتعميم في مهلته — بانتظار قرارك",
    "announcement_ack_decision": "صدر قرار بشأن عدم إقرارك بتعميم في مهلته",
    "correspondence_due_soon": "تذكير: مراسلة بانتظار ردك يقترب موعدها",
    "correspondence_overdue": "مراسلة بانتظار ردك تجاوزت موعد الرد",
    "correspondence_overdue_sender": "مراسلة أرسلتها تجاوزت موعد الرد دون رد",
    "external_mail": "وصلك بريد خارجي",
    "login_approval": "طلب دخول من جهاز جديد بانتظار الكود",
    "reminder_meeting": "تذكير: لديك اجتماع قادم",
    "reminder_task": "تذكير: مهمة يقترب موعدها",
    "reminder_task_overdue": "انتهى موعد مهمة — هل أنجزتها؟",
    "reminder_note": "تذكير",
    "reminder_assigned": "أُضيف لك تذكير جديد",
    "reminder_done": "أنجز أحد المكلّفين مهمة حددتها",
    "approval_watch_approved": "اعتُمد طلب أنت نسخة فيه للعلم",
    "approval_watch_rejected": "رُفض طلب أنت نسخة فيه للعلم",
    "approval_presigned": "رُفع طلب على أنه موقّع منك — راجعه، وإن لم توقّعه فاضغط «لم أوقّعه»",
    "approval_disputed": "أفاد الموقّع المذكور أنه لم يوقّع طلبًا — أُوقف الطلب",
    "appointment_requested": "طلب موعد جديد بانتظار ردك",
    "appointment_confirmed": "تم تأكيد موعد",
    "appointment_declined": "اعتُذر عن موعد طلبته",
    "appointment_proposed": "اقتُرح وقت آخر لموعد طلبته — بانتظار ردك",
    "appointment_proposal_rejected": "رُفض الوقت الذي اقترحته لموعد",
    "appointment_cancelled": "أُلغي موعد",
    "appointment_expired": "انتهت مهلة طلب موعد دون تأكيد",
    "approval_watch_filed": "رُفع طلب جديد — أنت نسخة فيه للعلم",
    "approval_to_audit": "طلب منفَّذ بانتظار تدقيقك",
    "approval_audit_flagged": "ملاحظة تدقيق على طلب نفّذته — راجعها وأعده للتدقيق",
    "approval_audit_noted": "ملاحظة تدقيق على طلبك — اطّلع عليها، والمنفّذ يصحّحها",
    "approval_audited": "تم تدقيق طلب — سليم",
    "approval_audit_due": "مهلة تدقيق طلب تنتهي قريبًا — دقّقه قبل أن يُغلق تلقائيًا",
    "approval_audit_auto": "تدقيق تلقائي لطلب — انتهت مهلة المدقق",
    "approval_receipt_correction_requested": "طلب تصحيح إيصال تنفيذ بانتظار مراجعتك",
    "approval_receipt_correction_approved": "اعتُمد تصحيح إيصال التنفيذ",
    "approval_receipt_correction_rejected": "رُفض طلب تصحيح إيصال التنفيذ",
    "branch_audit_new": "وصل فرعك طلب تدقيق — الرد خلال المهلة",
    "branch_audit_due": "مهلة طلب تدقيق تنتهي قريبًا — رُدّ قبل تسجيل إنذار",
    "branch_audit_overdue": "انتهت مهلة طلب تدقيق دون رد — سُجّل إنذار",
    "branch_audit_escalated": "طلب تدقيق أُرسل لفرع ولم يُنجَز في المهلة — برجاء اتخاذ قرار",
    "branch_audit_still_open": "طلب تدقيق متأخر ما زال دون رد",
    "branch_audit_answered": "رد الفرع على طلب تدقيق",
    "branch_audit_returned": "أُعيد طلب تدقيق للفرع بملاحظة — مهلة جديدة",
    "branch_audit_closed": "أُغلق طلب تدقيق",
    "branch_audit_decision": "قرار من المدير التنفيذي على طلب تدقيق متأخر",
    "branch_audit_watch_filed": "أُرسل طلب تدقيق لفرع — أنت نسخة فيه للعلم",
    "task_order_new": "مطلوب منك إنشاء مهمة على برنامج المهام",
    "task_order_due": "تذكير: لم تؤكد بعد إنشاء المهمة المطلوبة منك",
    "task_order_late": "من كلّفته بإنشاء مهمة لم يتفاعل — برجاء اتخاذ قرار",
    "task_order_created": "تم إنشاء المهمة التي كلّفت بها",
    "task_order_decision": "قرار من صاحب التكليف بخصوص مهمة مطلوبة منك",
    "task_order_comment": "تعليق جديد على تكليف بإنشاء مهمة",
    "task_order_question": "استفسار جديد على تكليف بإنشاء مهمة — بانتظار ردك",
    "branch_meeting_due": "حان موعد الاجتماع اليومي للفرع",
    "branch_meeting_started": "بدأ الاجتماع اليومي للفرع — سجّل حضورك بالكود من التطبيق",
    "branch_meeting_remind": "لم يبدأ الاجتماع اليومي للفرع بعد — اقترب آخر موعد للبدء",
    "branch_meeting_missed": "لم يُعقد الاجتماع اليومي لفرع اليوم",
    "branch_meeting_warning": "إنذار — تكرر عدم عقد الاجتماع اليومي لفرع هذا الشهر",
    "branch_meeting_head_warning": "إنذار — تكرر غياب رئيس قسم عن الاجتماع اليومي هذا الشهر",
    "branch_weekly_due": "اليوم موعد تسليم التقرير الشامل الأسبوعي للفرع",
    "branch_weekly_submitted": "سُلّم التقرير الشامل الأسبوعي لفرع",
    "branch_visit_scheduled": "حدد المدير التنفيذي موعد زيارة إشرافية للفرع",
    "branch_visit_cancelled": "أُلغيت زيارة إشرافية مجدولة للفرع",
    "branch_visit_recorded": "سُجّل محضر وتقييم الزيارة الإشرافية لفرعك — راجعه وأكّد أو علّق",
    "branch_visit_answered": "رد مدير الفرع على محضر الزيارة الإشرافية",
    "branch_visit_record_due": "لم يُسجَّل بعد محضر وتقييم زيارة إشرافية مضى موعدها",
    "branch_visit_overdue": "فرع بدون زيارة إشرافية مسجلة منذ شهرين",
    "branch_visit_logged": "سجّل مكتب المدير التنفيذي محضر وتقييم زيارة إشرافية لفرع — يمكنك مراجعته",
    "branch_wka_due": "وقّع التعهد وسلّم تقييم WKA لفرعك عن الشهر الماضي",
    "branch_wka_submitted": "سلّم مدير الفرع تقييم WKA الشهري بتوقيع التعهد",
    "branch_wka_reopened": "أعاد المدير التنفيذي فتح تقييم WKA لفرعك للتعديل",
    "branch_week_low": "تقييم الأسبوع لفرع نزل تحت الحد أو بيقل أسبوعين ورا بعض — راجع التقرير الأسبوعي",
    "employee_eval_pending": "تقييم موظف بانتظار اعتمادك",
    "employee_eval_returned": "أُعيد إليك تقييم موظف للتعديل — راجع سبب الإرجاع",
    "employee_eval_approved": "اعتُمد تقييم موظف قيّمته نهائيًا — يمكن إرساله للموظف",
    # Push-only (no notification row per chat message — the chat sidebar shows unread).
    "new_message": "رسالة محادثة جديدة",
}


def group_name(user_id) -> str:
    return f"notify.{user_id}"


def to_dict(n: Notification) -> dict:
    return {
        "id": str(n.id),
        "kind": n.kind,
        "title": n.title_generic,
        "ref_type": n.ref_type,
        "ref_id": str(n.ref_id) if n.ref_id else None,
        "created_at": n.created_at.isoformat(),
        "read_at": n.read_at.isoformat() if n.read_at else None,
    }


def app_url(ref_type: str, ref_id) -> str:
    """Where a click on the notification lands inside the app."""
    if ref_type == "correspondence" and ref_id:
        return f"/correspondence/{ref_id}"
    if ref_type == "approval_request" and ref_id:
        return f"/approvals/{ref_id}"
    if ref_type == "branch_audit" and ref_id:
        return f"/branch-audits/{ref_id}"
    if ref_type == "branch_meeting":
        return f"/branch-meetings/{ref_id}" if ref_id else "/branch-meetings"
    if ref_type == "branch_weekly" and ref_id:
        return f"/branch-meetings/weekly/{ref_id}"
    if ref_type == "branch_wka" and ref_id:
        return f"/branch-meetings/wka/{ref_id}"
    if ref_type == "employee_eval":
        return "/branch-meetings?tab=evals"
    if ref_type == "task_order" and ref_id:
        return f"/task-orders/{ref_id}"
    if ref_type == "announcement" and ref_id:
        return f"/announcements/{ref_id}"
    if ref_type == "external_message" and ref_id:
        return f"/mail/external/{ref_id}"
    if ref_type == "reminder" and ref_id:
        return f"/reminders/{ref_id}"
    if ref_type == "appointment" and ref_id:
        return f"/appointments/{ref_id}"
    if ref_type == "login_approval":
        return "/login-approvals"
    return "/notifications"


def notify(user_ids, kind: str, *, ref_type: str = "", ref_id=None, actor=None) -> list[Notification]:
    """In-app notification rows + live WS push + Web Push to the users' browsers.
    `actor` (optional) adds who did it — a display name, never content."""
    if kind not in TITLES:
        raise ValueError(f"unknown notification kind: {kind}")
    ids = list(dict.fromkeys(str(u) for u in user_ids))
    if not ids:
        return []
    rows = Notification.objects.bulk_create(
        [
            Notification(user_id=uid, kind=kind, title_generic=TITLES[kind], ref_type=ref_type, ref_id=ref_id)
            for uid in ids
        ]
    )
    muted = {
        str(p.user_id): p.muted_kinds()
        for p in NotificationPreference.objects.filter(user_id__in=ids)
    }
    pushes = [n for n in rows if kind not in muted.get(str(n.user_id), set())]
    transaction.on_commit(lambda: _push(pushes))
    from . import push

    push.push_to_users(
        ids,
        kind=kind,
        title=TITLES[kind],
        body=f"من {actor.shown_name}" if actor is not None else "",
        url=app_url(ref_type, ref_id),
        tag=f"{kind}:{ref_id}" if ref_id else kind,
    )
    _email_forward([n.user_id for n in pushes], kind, ref_type, ref_id, actor)
    return rows


def _email_forward(user_ids, kind: str, ref_type: str, ref_id, actor) -> None:
    """Users with a notification e-mail set by an admin (e.g. the executive's
    own Outlook) also get it there: the fixed title, who, and a link to open
    it inside the system. One e-mail per person (addresses are not shared)."""
    from apps.accounts.models import User

    from . import email

    if not user_ids or not email.configured():
        return
    targets = User.objects.filter(id__in=user_ids, is_active=True).exclude(notify_email="").values_list("notify_email", flat=True)
    if not targets:
        return
    actor_name = actor.shown_name if actor is not None else ""
    subject, text, html = email.notification_email(TITLES[kind], actor_name, app_url(ref_type, ref_id))
    for address in targets:
        email.send_email([address], subject, text, html)


def _push(rows: list[Notification]) -> None:
    layer = get_channel_layer()
    if layer is None:
        return
    for n in rows:
        async_to_sync(layer.group_send)(
            group_name(n.user_id), {"type": "notify.event", "notification": to_dict(n)}
        )
