"""«إنشاء مهمة» — business rules (see models.py for the flow).

Who may order: the executive, regional and branch managers and the system
administrator, and only on a conversation they read themselves — or the branch
manager on a follow-up item («توصية») of their branch's daily meeting. The order is
read by its two sides only; the others in the conversation see that it exists
and whether the task was created, never the notes or the decisions.
"""
import uuid

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.status import HTTP_409_CONFLICT

from apps import vault
from apps.accounts.models import User
from apps.approvals.models import ApprovalRequest
from apps.audit.services import log
from apps.authorization.models import UserRoleAssignment
from apps.authorization.services import has_permission
from apps.correspondence.models import Correspondence, CorrespondenceParticipant
from apps.correspondence.services import (
    add_cc_reader,
    can_read,
    correspondence_content,
    create_correspondence,
    get_readable,
    readable_ids_subquery,
    resolve_sender_membership,
)
from apps.notifications.services import notify

from .models import TaskOrder, TaskOrderConfig, TaskOrderEvent
from .worktime import add_work_hours

ORDER_ROLES = ("executive", "regional_manager", "branch_manager", "sys_admin")
MAX_NOTE = 4000
MAX_FILES = 5           # on one discussion message
MAX_HOURS = 200
MAX_DEDUCTION_DAYS = 30
DECISIONS = dict(TaskOrderEvent.DECISIONS)
REF = "task_order"


class Conflict(APIException):
    status_code = HTTP_409_CONFLICT
    default_detail = "conflict"
    default_code = "conflict"


# --- settings ------------------------------------------------------------------

def config() -> TaskOrderConfig:
    cfg, _ = TaskOrderConfig.objects.get_or_create(pk=1)
    return cfg


def can_manage(user) -> bool:
    """Same administrators as «أنواع الطلبات»."""
    return has_permission(user, "approvals.define", unit=None)


def save_settings(actor, **values) -> TaskOrderConfig:
    if not can_manage(actor):
        raise PermissionDenied("Only the request-type administrators.")
    cfg = config()
    for field in ("remind_hours", "escalate_hours", "work_start", "work_end", "off_days"):
        if values.get(field) is not None:
            setattr(cfg, field, values[field])
    cfg.off_days = sorted(set(cfg.off_days))
    if not (1 <= cfg.remind_hours < cfg.escalate_hours <= MAX_HOURS):
        raise ValidationError({"remind_hours": "التذكير يكون قبل تنبيه صاحب التكليف."})
    if not (0 <= cfg.work_start < cfg.work_end <= 24):
        raise ValidationError({"work_end": "نهاية العمل بعد بدايته."})
    if any(d not in range(7) for d in cfg.off_days) or len(cfg.off_days) >= 7:
        raise ValidationError({"off_days": "اترك يوم عمل واحدًا على الأقل."})
    cfg.save()
    log(actor=actor, action="task_order_settings", target_type="task_order_config", target_id=None,
        metadata={"remind_hours": cfg.remind_hours, "escalate_hours": cfg.escalate_hours,
                  "work_start": cfg.work_start, "work_end": cfg.work_end, "off_days": len(cfg.off_days)})
    return cfg


def _after(start, hours, cfg):
    return add_work_hours(start, hours, work_start=cfg.work_start, work_end=cfg.work_end, off_days=cfg.off_days)


# --- reading ---------------------------------------------------------------------

def can_order(user) -> bool:
    return bool(user.is_active) and UserRoleAssignment.objects.filter(
        user=user, role__code__in=ORDER_ROLES,
    ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())).exists()


_RELATED = ("correspondence", "source", "meeting_action", "meeting_action__meeting", "meeting_action__branch",
            "ordered_by", "assignee", "performer")


def is_party(user, order) -> bool:
    return user.id in (order.ordered_by_id, order.assignee_id)


def get_viewable(user, order_id) -> TaskOrder:
    """The order's two sides only (participants of its own correspondence)."""
    order = TaskOrder.objects.select_related(*_RELATED).filter(id=order_id).first()
    if order is None or not is_party(user, order) or not can_read(user, order.correspondence):
        raise PermissionDenied("You cannot view this task order.")
    return order


def visible_to(user):
    """Orders the user gave or received."""
    return TaskOrder.objects.filter(Q(ordered_by=user) | Q(assignee=user)).select_related(*_RELATED)


def for_conversation(user, correspondence_id):
    """Orders about the conversation of an item the user reads — only those
    given on items they read themselves — and, in an order's own mail, that
    order for its two sides."""
    item = get_readable(user, correspondence_id)
    about = Q(source__thread_id=item.thread_id, source_id__in=readable_ids_subquery(user)) & ~Q(status="replaced")
    own_mail = Q(correspondence__thread_id=item.thread_id) & (Q(ordered_by=user) | Q(assignee=user))
    return TaskOrder.objects.filter(about | own_mail).select_related(*_RELATED).order_by("created_at")


def can_confirm(user, order) -> bool:
    return order.status == "open" and order.assignee_id == user.id


def can_decide(user, order) -> bool:
    return order.status == "open" and order.escalated_at is not None and order.ordered_by_id == user.id


def can_reassign(user, order) -> bool:
    return order.status == "open" and order.ordered_by_id == user.id


def _seal(text: str, owner) -> bytes | None:
    return vault.seal(text.encode(), purpose="task-order-note", owner=owner) if text else None


def note_of(row) -> str:
    """The note of an order or of one of its events."""
    if not row.note_enc:
        return ""
    try:
        return vault.open_(bytes(row.note_enc), purpose="task-order-note", owner=row.id).decode()
    except vault.VaultError:
        return ""


# --- actions ----------------------------------------------------------------------

def clean_note(text) -> str:
    return str(text or "").strip()[:MAX_NOTE]


def _record(order, kind, actor, *, note="", decision="", amount=None) -> TaskOrderEvent:
    event_id = uuid.uuid4()
    return TaskOrderEvent.objects.create(
        id=event_id, order=order, kind=kind, actor=actor, decision=decision, amount=amount,
        note_enc=_seal(note, event_id),
    )


def _employee(user_id, field: str) -> User:
    user = User.objects.filter(id=user_id, is_active=True).first()
    if user is None:
        raise ValidationError({field: "اختر موظفًا نشطًا."})
    return user


def action_text(action) -> str:
    from apps.branch_meetings.weekly import action_text as text_of
    return text_of(action)


def order_text(assignee, performer, note: str, action=None) -> str:
    """The order as the employee reads it in the mail."""
    if action is not None:
        text = (f"{assignee.shown_name}،\n\nبرجاء إنشاء مهمة على برنامج المهام لتنفيذ توصية الاجتماع اليومي "
                f"لـ{action.branch.name} ({action.meeting.date:%Y-%m-%d}):\n«{action_text(action)}»\n\n")
    else:
        text = f"{assignee.shown_name}،\n\nبرجاء إنشاء مهمة على برنامج المهام بخصوص هذه المحادثة، "
    if performer is None:
        text += "وتكليف المسؤول المناسب عندك بإنجازها."
    elif performer.id == assignee.id:
        text += "على أن تنجزها بنفسك."
    else:
        text += f"على أن ينجزها: {performer.shown_name}."
    if note:
        text += f"\n\nملاحظات:\n{note}"
    return text + "\n\nبعد إنشائها اضغط «تم إنشاء المهمة» في صفحة التكليف."


def _share_conversation(source, assignee, actor) -> int:
    """The assignee reads the conversation as the manager reads it: a CC
    reader of every item the manager reads, never of one they do not."""
    items = Correspondence.objects.filter(
        thread_id=source.thread_id, status__in=["sent", "closed"], id__in=readable_ids_subquery(actor),
    )
    return sum(add_cc_reader(item, assignee, added_by_id=actor.id) for item in items)


def _open_order(*, actor, source, approval, assignee, performer, note, action=None) -> TaskOrder:
    """One order: shares the conversation, mails the employee, starts the clock."""
    if assignee.id == actor.id:
        raise ValidationError({"assignee_id": "اختر موظفًا غيرك."})
    same = Q(meeting_action=action) if action is not None else Q(source__thread_id=source.thread_id)
    if TaskOrder.objects.filter(same, assignee=assignee, ordered_by=actor, status="open").exists():
        raise Conflict("كلّفت هذا الموظف بالفعل بإنشاء مهمة على هذه "
                       + ("التوصية." if action is not None else "المحادثة."))
    if action is not None:
        subject = f"توصية الاجتماع اليومي — {action.branch.name}"
        shared, classification = 0, "normal"
    else:
        subject = (correspondence_content(source) or {}).get("subject", "")
        shared = _share_conversation(source, assignee, actor)
        classification = "confidential" if source.classification == "confidential" else "normal"
    cfg, now = config(), timezone.now()
    mail = create_correspondence(
        requester=actor, to_ids=[str(assignee.id)], cc_ids=[], bcc_ids=[], priority="normal",
        classification=classification,
        due_date=None, membership_id=resolve_sender_membership(actor).id, client_ref=uuid.uuid4(),
        subject=f"تكليف بإنشاء مهمة: {subject}"[:500], body=order_text(assignee, performer, note, action),
        attachment_ids=[], send=True, notify_recipients=False,
    ).correspondence
    order_id = uuid.uuid4()
    order = TaskOrder.objects.create(
        id=order_id, correspondence=mail, source=source, meeting_action=action, approval=approval, ordered_by=actor,
        assignee=assignee, performer=performer, note_enc=_seal(note, order_id),
        remind_at=_after(now, cfg.remind_hours, cfg), escalate_at=_after(now, cfg.escalate_hours, cfg),
    )
    _record(order, "ordered", actor)
    notify([assignee.id], "task_order_new", ref_type=REF, ref_id=order.id, actor=actor)
    log(actor=actor, action="task_order_given", target_type=REF, target_id=order.id,
        metadata={"note": bool(note), "performer": performer is not None, "items_shared": shared,
                  "from_request": approval is not None, "from_meeting": action is not None})
    return order


def give_action_order(user, *, action_id, assignee_id, performer_id=None, note="") -> TaskOrder:
    """«إنشاء مهمة» on a follow-up of a branch's daily meeting: its branch
    manager, while the item is open. The order's mail carries the item's text."""
    from apps.branch_meetings.models import MeetingAction
    from apps.branch_meetings.services import managed_branch_ids

    action = MeetingAction.objects.select_related("branch", "meeting").filter(id=action_id).first()
    if action is None or str(action.branch_id) not in managed_branch_ids(user):
        raise PermissionDenied("مدير الفرع يكلّف بإنشاء مهمة على توصية فرعه.")
    if action.status != "open":
        raise ValidationError({"action_id": "التوصية ليست مفتوحة."})
    assignee = _employee(assignee_id, "assignee_id")
    performer = _employee(performer_id, "performer_id") if performer_id else None
    with transaction.atomic():
        MeetingAction.objects.select_for_update().get(pk=action.pk)  # a double click gives one order
        return _open_order(actor=user, source=None, approval=None, assignee=assignee, performer=performer,
                           note=clean_note(note), action=action)


def give_order(user, *, source_id, assignee_id, performer_id=None, note="", approval_id=None) -> TaskOrder:
    if not can_order(user):
        raise PermissionDenied("Only managers and the administrator.")
    source = get_readable(user, source_id)
    if not source.is_sent:
        raise ValidationError({"source_id": "لا تكليف على مسودة."})
    approval = None
    if approval_id:
        approval = ApprovalRequest.objects.filter(id=approval_id, correspondence=source).first()
        if approval is None or approval.status == "cancelled":
            raise ValidationError({"approval_id": "الطلب ملغى أو لا يخص هذه المحادثة."})
    assignee = _employee(assignee_id, "assignee_id")
    performer = _employee(performer_id, "performer_id") if performer_id else None
    with transaction.atomic():
        # One at a time per conversation item: a double click gives one order.
        Correspondence.objects.select_for_update(of=("self",)).get(pk=source.pk)
        return _open_order(actor=user, source=source, approval=approval, assignee=assignee,
                           performer=performer, note=clean_note(note))


def _locked(order) -> TaskOrder:
    """The order under a row lock, still open — else 409."""
    order = TaskOrder.objects.select_for_update(of=("self",)).select_related(*_RELATED).get(pk=order.pk)
    if order.status != "open":
        raise Conflict("التكليف لم يعد مفتوحًا.")
    return order


def _finish(order, status: str) -> None:
    order.status, order.done_at = status, timezone.now()
    order.save(update_fields=["status", "done_at"])
    # Its mail no longer waits for the employee's reply.
    CorrespondenceParticipant.objects.filter(
        correspondence_id=order.correspondence_id, kind="to", reply_dismissed_at__isnull=True,
    ).update(reply_dismissed_at=order.done_at)


def confirm(user, order) -> TaskOrder:
    """«تم إنشاء المهمة»."""
    if not can_confirm(user, order):
        raise PermissionDenied("Only the employee it was given to, while it is open.")
    with transaction.atomic():
        order = _locked(order)
        _finish(order, "created")
        _record(order, "created", user)
        notify([order.ordered_by_id], "task_order_created", ref_type=REF, ref_id=order.id, actor=user)
        log(actor=user, action="task_order_confirmed", target_type=REF, target_id=order.id,
            metadata={"late": order.events.filter(kind="late").exists()})
    return order


def decide(user, order, *, decision: str, amount=None, note: str = "") -> TaskOrder:
    """The manager's decision once the limit passed: recorded on the order for
    its two sides. «مهلة إضافية» starts a new limit, in working hours."""
    if not can_decide(user, order):
        raise PermissionDenied("Only whoever gave the order, once its time passed.")
    limit = {"deduction": MAX_DEDUCTION_DAYS, "extension": MAX_HOURS}.get(decision)
    if limit is None:
        amount = None
    elif amount is None or not (1 <= int(amount) <= limit):
        raise ValidationError({"amount": f"اكتب رقمًا بين 1 و{limit}."})
    note = clean_note(note)
    with transaction.atomic():
        order = _locked(order)
        if decision == "extension":
            order.remind_at = order.reminded_at = order.escalated_at = None
            order.escalate_at = _after(timezone.now(), amount, config())
            order.save(update_fields=["remind_at", "reminded_at", "escalated_at", "escalate_at"])
        _record(order, "decision", user, note=note, decision=decision, amount=amount)
        notify([order.assignee_id], "task_order_decision", ref_type=REF, ref_id=order.id, actor=user)
        log(actor=user, action="task_order_decision", target_type=REF, target_id=order.id,
            metadata={"decision": decision, "amount": amount, "note": bool(note)})
    return order


def reassign(user, order, *, assignee_id) -> TaskOrder:
    """Another employee creates the task instead: a new order on the same
    conversation with the same performer and note. Returns the new order."""
    if not can_reassign(user, order):
        raise PermissionDenied("Only whoever gave the order, while it is open.")
    if order.source_id and not can_read(user, order.source):
        raise PermissionDenied("You no longer read this conversation.")
    assignee = _employee(assignee_id, "assignee_id")
    if assignee.id == order.assignee_id:
        raise ValidationError({"assignee_id": "اختر موظفًا آخر."})
    with transaction.atomic():
        order = _locked(order)
        _finish(order, "replaced")
        _record(order, "replaced", user)
        new = _open_order(actor=user, source=order.source, approval=order.approval, assignee=assignee,
                          performer=order.performer, note=note_of(order), action=order.meeting_action)
        notify([order.assignee_id], "task_order_decision", ref_type=REF, ref_id=order.id, actor=user)
        log(actor=user, action="task_order_replaced", target_type=REF, target_id=order.id,
            metadata={"new_order_id": str(new.id)})
    return new


def other_side(order, user) -> int:
    return order.assignee_id if user.id == order.ordered_by_id else order.ordered_by_id


def can_comment(user, order) -> bool:
    """Its two sides, before and after the task is created; not once moved to another employee."""
    return is_party(user, order) and order.status != "replaced"


def waiting_question(order, events=None):
    """Who has to answer an «استفسار»: the other side of the latest question that
    nobody on that side answered yet (any later message of theirs answers it). None if none."""
    asker = None
    for e in events if events is not None else order.events.order_by("created_at"):
        if e.kind not in ("comment", "question") or e.actor_id is None:
            continue
        if asker is not None and e.actor_id != asker:
            asker = None  # answered
        if e.kind == "question":
            asker = e.actor_id
    if asker is None:
        return None
    return order.assignee_id if asker == order.ordered_by_id else order.ordered_by_id


def comment(user, order, *, text: str = "", question: bool = False, files=()) -> TaskOrder:
    """«النقاش»: a message between the order's two sides only, sealed on the order,
    with files if any (`files`: [(bytes, name, mime)]). Does not stop or move the
    order's limits."""
    from apps.correspondence.services import store_blob

    if not can_comment(user, order):
        raise PermissionDenied("Only the order's two sides, unless it moved to another employee.")
    text = clean_note(text)
    files = [f for f in (files or []) if f[0]]
    if len(files) > MAX_FILES:
        raise ValidationError({"files": f"حتى {MAX_FILES} ملفات في الرسالة."})
    if not text and not files:
        raise ValidationError({"text": "اكتب الرسالة أو أرفق ملفًا."})
    kind = "question" if question else "comment"
    with transaction.atomic():
        # Under the row lock, so it cannot land on an order being moved to another employee.
        if not TaskOrder.objects.select_for_update(of=("self",)).filter(pk=order.pk).exclude(status="replaced").exists():
            raise Conflict("نُقل التكليف لموظف آخر.")
        event = _record(order, kind, user, note=text)
        if files:
            event.files.set([store_blob(user, data, name=name, mime=mime) for data, name, mime in files])
        notify([other_side(order, user)], f"task_order_{kind}", ref_type=REF, ref_id=order.id, actor=user)
        log(actor=user, action="task_order_comment", target_type=REF, target_id=order.id,
            metadata={"question": question, "files": len(files)})
    return order


def can_download_file(user, stored_file) -> bool:
    """A file of the discussion: the order's two sides."""
    return TaskOrderEvent.objects.filter(files=stored_file).filter(
        Q(order__ordered_by=user) | Q(order__assignee=user)).exists()


# --- every minute (with the user reminders) ------------------------------------------

def sweep(now=None) -> dict:
    """Remind the employee at the first limit; at the second tell the manager,
    who decides. Once per limit each; idempotent."""
    now = now or timezone.now()
    counts = {"reminded": 0, "late": 0}
    open_ = TaskOrder.objects.filter(status="open", escalated_at__isnull=True)

    # Past both limits at once (the job was down): only the manager's notice.
    for order in open_.filter(remind_at__lte=now, escalate_at__gt=now, reminded_at__isnull=True):
        with transaction.atomic():
            if TaskOrder.objects.filter(pk=order.pk, status="open", reminded_at__isnull=True).update(reminded_at=now):
                notify([order.assignee_id], "task_order_due", ref_type=REF, ref_id=order.id)
                counts["reminded"] += 1

    for order in open_.filter(escalate_at__lte=now):
        with transaction.atomic():
            if TaskOrder.objects.filter(
                pk=order.pk, status="open", escalated_at__isnull=True, escalate_at__lte=now,
            ).update(escalated_at=now):
                _record(order, "late", None)
                notify([order.ordered_by_id], "task_order_late", ref_type=REF, ref_id=order.id)
                log(actor=None, action="task_order_late", target_type=REF, target_id=order.id, metadata={})
                counts["late"] += 1
    return counts
