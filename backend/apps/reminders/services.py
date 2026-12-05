"""Reminders: create, read (participants only), «تمّت», cancel, and the
every-minute job that sends what is due.

Timing (`next_time`):
  * meeting — once at each alert before `at` (e.g. a day before, an hour before).
  * task    — at each alert before the due time, then at the due time itself
              («انتهى الموعد — هل أنجزتها؟»), then every `repeat_minutes`
              until the person marks it done (for at most 30 days after it).
  * note    — at `at` (and each alert before it); daily / weekly repeats.
Notifications carry a fixed title and who set it — never the title or details.
"""
import math
from datetime import timedelta

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.accounts.models import User
from apps.audit.services import log
from apps.notifications.services import notify

from .models import Reminder, ReminderTarget

MAX_PEOPLE = 1000  # an announcement reaches up to 1000
MAX_ALERTS = 6
MAX_ALERT_MINUTES = 30 * 24 * 60
REPEATS = (15, 30, 60, 120, 180, 360, 720, 1440)
OVERDUE_FOR = timedelta(days=30)
MAX_TITLE = 200
MAX_DETAILS = 2000
PERIOD = {"daily": timedelta(days=1), "weekly": timedelta(days=7)}


# --- content ------------------------------------------------------------------------------

def content_of(reminder) -> dict:
    try:
        return vault.open_json(bytes(reminder.content_enc), purpose="reminder", owner=reminder.id)
    except vault.VaultError:
        return {"title": "", "details": ""}


# --- timing ---------------------------------------------------------------------------------

def _first_after(times, after):
    later = sorted(t for t in times if t > after)
    return later[0] if later else None


def next_time(reminder, after):
    """The next moment after `after` this reminder should notify, or None."""
    at = reminder.at
    before = [at - timedelta(minutes=m) for m in (reminder.alerts or [])]
    if reminder.kind == "meeting":
        return _first_after(before or [at], after)
    if reminder.kind == "task":
        t = _first_after(before + [at], after)
        if t is not None:
            return t
        if not reminder.repeat_minutes:
            return None
        step = timedelta(minutes=reminder.repeat_minutes)
        k = math.floor((after - at) / step) + 1
        t = at + k * step
        return t if t <= at + OVERDUE_FOR else None
    # note
    period = PERIOD.get(reminder.recurrence)
    if period is None or after < at:
        return _first_after(before + [at], after)
    k = math.floor((after - at) / period) + 1
    occurrence = at + k * period
    # alerts of the next occurrence still ahead, else the occurrence itself
    return _first_after([occurrence - timedelta(minutes=m) for m in (reminder.alerts or [])] + [occurrence], after)


def kind_for(reminder, when) -> str:
    """Which fixed title this notification carries."""
    if reminder.kind == "meeting":
        return "reminder_meeting"
    if reminder.kind == "task":
        return "reminder_task_overdue" if when >= reminder.at else "reminder_task"
    return "reminder_note"


# --- create / read --------------------------------------------------------------------------

def _clean(data) -> dict:
    kind = data.get("kind")
    if kind not in dict(Reminder.KINDS):
        raise ValidationError({"kind": "meeting | task | note"})
    title = " ".join(str(data.get("title") or "").split())[:MAX_TITLE]
    if not title:
        raise ValidationError({"title": "اكتب عنوان التذكير."})
    details = str(data.get("details") or "").strip()[:MAX_DETAILS]
    at = data.get("at")
    if at is None:
        raise ValidationError({"at": "حدد التاريخ والوقت."})
    alerts = []
    for m in data.get("alerts") or []:
        try:
            m = int(m)
        except (TypeError, ValueError):
            raise ValidationError({"alerts": "قيمة غير صالحة."})
        if not 0 <= m <= MAX_ALERT_MINUTES:
            raise ValidationError({"alerts": "التنبيه قبل الموعد بحد أقصى 30 يومًا."})
        if m not in alerts:
            alerts.append(m)
    if len(alerts) > MAX_ALERTS:
        raise ValidationError({"alerts": f"حتى {MAX_ALERTS} تنبيهات."})
    repeat = data.get("repeat_minutes")
    if kind == "task" and repeat not in (None, "", 0):
        try:
            repeat = int(repeat)
        except (TypeError, ValueError):
            repeat = -1
        if repeat not in REPEATS:
            raise ValidationError({"repeat_minutes": "اختر فترة التكرار من القائمة."})
    else:
        repeat = None
    recurrence = data.get("recurrence") or "none"
    if kind != "note":
        recurrence = "none"
    if recurrence not in PERIOD and recurrence != "none":
        raise ValidationError({"recurrence": "none | daily | weekly"})
    if kind == "meeting" and not alerts:
        alerts = [60]
    return {"kind": kind, "title": title, "details": details, "at": at, "alerts": sorted(alerts, reverse=True),
            "repeat_minutes": repeat, "recurrence": recurrence}


def create(creator, data, *, user_ids, include_me: bool, notify_others: bool = True) -> Reminder:
    """`notify_others=False`: the caller already told them (a confirmed appointment)."""
    clean = _clean(data)
    ids = list(dict.fromkeys(str(u) for u in user_ids or []))
    if include_me and str(creator.id) not in ids:
        ids.insert(0, str(creator.id))
    if not ids:
        raise ValidationError({"user_ids": "لمن التذكير؟ اختر نفسك أو موظفًا."})
    if len(ids) > MAX_PEOPLE:
        raise ValidationError({"user_ids": f"حتى {MAX_PEOPLE} شخصًا."})
    active = {str(u) for u in User.objects.filter(id__in=ids, is_active=True, purged_at__isnull=True)
              .values_list("id", flat=True)}
    if active != set(ids):
        raise ValidationError({"user_ids": "موظف غير موجود أو مؤرشف."})
    now = timezone.now()
    with transaction.atomic():
        r = Reminder(created_by=creator, kind=clean["kind"], at=clean["at"], alerts=clean["alerts"],
                     repeat_minutes=clean["repeat_minutes"], recurrence=clean["recurrence"])
        r.content_enc = vault.seal_json({"title": clean["title"], "details": clean["details"]},
                                        purpose="reminder", owner=r.id)
        r.save()
        first = next_time(r, now)
        ReminderTarget.objects.bulk_create([ReminderTarget(reminder=r, user_id=u, next_at=first) for u in ids])
        others = [u for u in ids if u != str(creator.id)]
        if others and notify_others:
            notify(others, "reminder_assigned", ref_type="reminder", ref_id=r.id, actor=creator)
    log(actor=creator, action="reminder_created", target_type="reminder", target_id=r.id,
        metadata={"kind": r.kind, "people": len(ids), "self": str(creator.id) in ids})
    return r


def get_viewable(user, reminder_id) -> Reminder:
    """The creator and the people it is for — nobody else (same 403 for unknown)."""
    r = Reminder.objects.select_related("created_by").filter(id=reminder_id).first()
    if r is None or not (r.created_by_id == user.id or r.targets.filter(user=user).exists()):
        raise PermissionDenied("You cannot view this reminder.")
    return r


def mark_done(user, reminder, done: bool) -> ReminderTarget:
    row = reminder.targets.filter(user=user).first()
    if row is None:
        raise PermissionDenied("This reminder is not for you.")
    now = timezone.now()
    if done and row.done_at is None:
        row.done_at, row.next_at = now, None
        row.save(update_fields=["done_at", "next_at"])
        if reminder.kind == "task" and reminder.created_by_id != user.id:
            notify([reminder.created_by_id], "reminder_done", ref_type="reminder", ref_id=reminder.id, actor=user)
    elif not done and row.done_at is not None:
        row.done_at = None
        row.next_at = None if reminder.cancelled_at else next_time(reminder, now)
        row.save(update_fields=["done_at", "next_at"])
    return row


def cancel(user, reminder) -> Reminder:
    if reminder.created_by_id != user.id:
        raise PermissionDenied("Only who set it can cancel it.")
    if reminder.cancelled_at is None:
        reminder.cancelled_at = timezone.now()
        reminder.save(update_fields=["cancelled_at"])
        reminder.targets.update(next_at=None)
        log(actor=user, action="reminder_cancelled", target_type="reminder", target_id=reminder.id)
    return reminder


# --- the every-minute job --------------------------------------------------------------------

def send_due(now=None) -> int:
    """Send every reminder whose time has come; schedule each one's next time.
    Late runs (server down) send once, not a burst. Rows are locked
    (SKIP LOCKED) so two overlapping runs never send twice."""
    now = now or timezone.now()
    sent = 0
    with transaction.atomic():
        due = list(
            ReminderTarget.objects.select_for_update(skip_locked=True, of=("self",))
            .filter(next_at__lte=now, done_at__isnull=True, reminder__cancelled_at__isnull=True,
                    user__is_active=True)
            .select_related("reminder", "reminder__created_by")[:2000]
        )
        for row in due:
            r = row.reminder
            actor = r.created_by if r.created_by_id != row.user_id else None
            notify([row.user_id], kind_for(r, row.next_at), ref_type="reminder", ref_id=r.id, actor=actor)
            row.last_sent_at = now
            row.sent_count += 1
            row.next_at = next_time(r, max(now, row.next_at))
            row.save(update_fields=["last_sent_at", "sent_count", "next_at"])
            sent += 1
    return sent
