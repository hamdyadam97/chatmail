"""Appointments: receiving hours, free times, requests and answers.

Rules (user decision 2026-12-03):
  * A person turns on receiving hours for themselves (off by default): days,
    hours, appointment length, kinds they accept, closed days, and optionally
    an office manager who answers on their behalf.
  * An employee sees only the free times — never what fills the others — and
    asks for one. The time is held (no one else can take it) while it waits.
  * The host or the office manager confirms, declines, or proposes another
    free time; the requester accepts or refuses a proposal.
  * Confirmed → a meeting reminder for both (a day and an hour before).
  * Not answered by its start → expired (the every-minute reminders job).
Notifications carry fixed titles; the subject never leaves the sealed row.
"""
import re
from datetime import date, datetime, time, timedelta

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.accounts.models import User
from apps.audit.services import log
from apps.notifications.services import notify

from .models import Appointment, BlockedPeriod, BookingProfile

SLOT_CHOICES = (15, 20, 30, 45, 60, 90)
KINDS = [k for k, _ in Appointment.KINDS]
KIND_LABELS = dict(Appointment.KINDS)
MAX_SUBJECT = 300
MAX_NOTE = 200
MAX_RANGES = 4
HORIZON_DAYS = 60
MIN_NOTICE = timedelta(minutes=30)
MAX_HELD_PER_HOST = 3  # one requester's open requests with one host
_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _tz():
    return timezone.get_default_timezone()


# --- content ------------------------------------------------------------------------------

def subject_of(appt) -> str:
    try:
        return vault.open_json(bytes(appt.content_enc), purpose="appointment", owner=appt.id).get("subject", "")
    except vault.VaultError:
        return ""


def note_of(block) -> str:
    if not block.note_enc:
        return ""
    try:
        return vault.open_json(bytes(block.note_enc), purpose="booking-block", owner=block.id).get("note", "")
    except vault.VaultError:
        return ""


# --- receiving hours ------------------------------------------------------------------------

def profile_for(user) -> BookingProfile | None:
    return BookingProfile.objects.select_related("delegate").filter(user=user).first()


def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def _clean_hours(raw) -> dict:
    if not isinstance(raw, dict):
        raise ValidationError({"hours": "صيغة غير صالحة."})
    out = {}
    for key, ranges in raw.items():
        if str(key) not in {str(d) for d in range(7)}:
            raise ValidationError({"hours": "يوم غير صالح."})
        if not isinstance(ranges, list) or len(ranges) > MAX_RANGES:
            raise ValidationError({"hours": f"حتى {MAX_RANGES} فترات في اليوم."})
        clean = []
        for pair in ranges:
            if not (isinstance(pair, (list, tuple)) and len(pair) == 2 and all(isinstance(x, str) and _HHMM.match(x) for x in pair)):
                raise ValidationError({"hours": "اكتب الوقت بصيغة 10:00."})
            if _minutes(pair[0]) >= _minutes(pair[1]):
                raise ValidationError({"hours": "وقت البداية قبل وقت النهاية."})
            clean.append([pair[0], pair[1]])
        clean.sort(key=lambda p: _minutes(p[0]))
        for a, b in zip(clean, clean[1:]):
            if _minutes(b[0]) < _minutes(a[1]):
                raise ValidationError({"hours": "فترات اليوم متداخلة."})
        if clean:
            out[str(key)] = clean
    return out


def update_profile(user, data) -> BookingProfile:
    profile, _ = BookingProfile.objects.get_or_create(user=user)
    fields = []
    if "enabled" in data:
        profile.enabled = bool(data["enabled"])
        fields.append("enabled")
    if "slot_minutes" in data:
        try:
            slot = int(data["slot_minutes"])
        except (TypeError, ValueError):
            slot = -1
        if slot not in SLOT_CHOICES:
            raise ValidationError({"slot_minutes": "اختر مدة الموعد من القائمة."})
        profile.slot_minutes = slot
        fields.append("slot_minutes")
    if "hours" in data:
        profile.hours = _clean_hours(data["hours"])
        fields.append("hours")
    if "kinds" in data:
        kinds = [k for k in KINDS if k in (data["kinds"] or [])]
        profile.kinds = kinds
        fields.append("kinds")
    if "delegate_id" in data:
        delegate_id = data["delegate_id"]
        if delegate_id in (None, ""):
            profile.delegate = None
        else:
            d = User.objects.filter(id=delegate_id, is_active=True, purged_at__isnull=True).first()
            if d is None:
                raise ValidationError({"delegate_id": "موظف غير موجود أو مؤرشف."})
            if d.id == user.id:
                raise ValidationError({"delegate_id": "اختر شخصًا غيرك."})
            profile.delegate = d
        fields.append("delegate")
    if profile.enabled and (not profile.kinds or not profile.hours):
        raise ValidationError({"enabled": "حدد أيام الاستقبال وأنواع المواعيد قبل التفعيل."})
    if fields:
        profile.save(update_fields=fields + ["updated_at"])
        log(actor=user, action="booking_profile_updated", target_type="user", target_id=user.id,
            metadata={"enabled": profile.enabled, "delegate": profile.delegate_id is not None})
    return profile


def add_block(user, start: date, end: date, note: str) -> BlockedPeriod:
    profile, _ = BookingProfile.objects.get_or_create(user=user)
    if end < start:
        raise ValidationError({"end_date": "تاريخ النهاية بعد تاريخ البداية."})
    if (end - start).days > 365:
        raise ValidationError({"end_date": "حتى سنة."})
    block = BlockedPeriod(profile=profile, start_date=start, end_date=end)
    note = " ".join(str(note or "").split())[:MAX_NOTE]
    if note:
        block.note_enc = vault.seal_json({"note": note}, purpose="booking-block", owner=block.id)
    block.save()
    return block


def remove_block(user, block_id) -> None:
    BlockedPeriod.objects.filter(id=block_id, profile__user=user).delete()


# --- free times -----------------------------------------------------------------------------

def _busy(host, profile, start, end, exclude_id=None) -> list[tuple[datetime, datetime]]:
    """What fills the host's time between start and end — never shown, only subtracted."""
    from apps.reminders.models import ReminderTarget

    out = []
    held = Appointment.objects.filter(host=host, status__in=Appointment.HOLDING)
    if exclude_id:
        held = held.exclude(id=exclude_id)
    length = timedelta(minutes=profile.slot_minutes)
    for a in held.filter(start_at__lt=end, end_at__gt=start - timedelta(days=1)):
        out.append((a.start_at, a.end_at))
    for a in held.filter(status="proposed", proposed_start_at__isnull=False,
                         proposed_start_at__lt=end, proposed_start_at__gt=start - timedelta(days=1)):
        out.append((a.proposed_start_at, a.proposed_start_at + (a.end_at - a.start_at)))
    # The host's own meetings (from «التذكيرات»): each takes one appointment length.
    meetings = (ReminderTarget.objects.filter(
        user=host, reminder__kind="meeting", reminder__cancelled_at__isnull=True,
        reminder__at__gte=start - length, reminder__at__lt=end,
    ).values_list("reminder__at", flat=True))
    for at in meetings:
        out.append((at, at + length))
    return out


def free_slots(host, start_day: date, days: int, *, exclude_id=None, now=None) -> list[dict]:
    """[{date, slots: [aware datetimes]}] — only days that have a free time."""
    profile = profile_for(host)
    if profile is None or not profile.enabled:
        return []
    now = now or timezone.now()
    tz = _tz()
    today = timezone.localdate(now)
    start_day = max(start_day, today)
    last_day = min(start_day + timedelta(days=max(1, min(days, HORIZON_DAYS)) - 1), today + timedelta(days=HORIZON_DAYS))
    if last_day < start_day:
        return []
    window_start = datetime.combine(start_day, time.min, tzinfo=tz)
    window_end = datetime.combine(last_day + timedelta(days=1), time.min, tzinfo=tz)
    busy = _busy(host, profile, window_start, window_end, exclude_id)
    blocks = list(profile.blocks.filter(end_date__gte=start_day, start_date__lte=last_day))
    length = timedelta(minutes=profile.slot_minutes)
    out = []
    day = start_day
    while day <= last_day:
        ranges = profile.hours.get(str(day.weekday())) or []
        if ranges and not any(b.start_date <= day <= b.end_date for b in blocks):
            slots = []
            for a, b in ranges:
                t = datetime.combine(day, time(*map(int, a.split(":"))), tzinfo=tz)
                stop = datetime.combine(day, time(*map(int, b.split(":"))), tzinfo=tz)
                while t + length <= stop:
                    if t >= now + MIN_NOTICE and not any(s < t + length and e > t for s, e in busy):
                        slots.append(t)
                    t += length
            if slots:
                out.append({"date": day, "slots": slots})
        day += timedelta(days=1)
    return out


def _is_free(host, start_at, *, exclude_id=None) -> bool:
    local = timezone.localtime(start_at, _tz())
    for d in free_slots(host, local.date(), 1, exclude_id=exclude_id):
        if any(s == start_at for s in d["slots"]):
            return True
    return False


def hosts(viewer) -> list[BookingProfile]:
    from apps.org import sandbox

    qs = (BookingProfile.objects.select_related("user")
          .filter(enabled=True, user__is_active=True, user__purged_at__isnull=True)
          .exclude(user=viewer))
    return list(sandbox.same_side(viewer, qs, field="user_id").order_by("user__full_name"))


def get_host(host_id) -> User:
    profile = BookingProfile.objects.select_related("user").filter(
        user_id=host_id, enabled=True, user__is_active=True, user__purged_at__isnull=True).first()
    if profile is None:
        raise ValidationError({"host_id": "هذا الشخص لا يستقبل طلبات مواعيد."})
    return profile.user


# --- who takes part -------------------------------------------------------------------------

def answerers(host) -> list:
    """The host and their office manager — whoever may answer."""
    profile = profile_for(host)
    ids = [host.id]
    if profile is not None and profile.delegate_id and profile.delegate.is_active:
        ids.append(profile.delegate_id)
    return ids


def can_answer(user, appt) -> bool:
    return user.id in answerers(appt.host)


def role_of(user, appt) -> str | None:
    if appt.requester_id == user.id:
        return "requester"
    if appt.host_id == user.id:
        return "host"
    if can_answer(user, appt):
        return "delegate"
    return None


def get_viewable(user, appt_id) -> Appointment:
    """The requester, the host and the host's office manager — nobody else."""
    a = Appointment.objects.select_related("host", "requester", "decided_by").filter(id=appt_id).first()
    if a is None or role_of(user, a) is None:
        raise PermissionDenied("You cannot view this appointment.")
    return a


def delegate_hosts(user) -> list:
    """Whose requests this user answers as office manager."""
    return list(BookingProfile.objects.filter(delegate=user).values_list("user_id", flat=True))


# --- request and answers --------------------------------------------------------------------

def _lock(host):
    """Serialize everything that takes or moves a time of one host."""
    BookingProfile.objects.select_for_update().filter(user=host).first()


def request(requester, host_id, kind: str, subject: str, start_at) -> Appointment:
    from apps.org import sandbox

    host = get_host(host_id)
    sandbox.check_together([requester.id, host.id])
    if host.id == requester.id:
        raise ValidationError({"host_id": "لا تطلب موعدًا مع نفسك."})
    profile = profile_for(host)
    if kind not in (profile.kinds or []):
        raise ValidationError({"kind": "هذا النوع من المواعيد غير متاح لديه."})
    subject = " ".join(str(subject or "").split())[:MAX_SUBJECT]
    if not subject:
        raise ValidationError({"subject": "اكتب موضوع الموعد."})
    with transaction.atomic():
        _lock(host)
        held = Appointment.objects.filter(host=host, requester=requester, status__in=("pending", "proposed"),
                                          start_at__gt=timezone.now()).count()
        if held >= MAX_HELD_PER_HOST:
            raise ValidationError({"start_at": "لديك طلبات بانتظار الرد مع هذا الشخص — انتظر ردها أولًا."})
        if not _is_free(host, start_at):
            raise ValidationError({"start_at": "هذا الموعد غير متاح — اختر وقتًا آخر."})
        a = Appointment(host=host, requester=requester, kind=kind, start_at=start_at,
                        end_at=start_at + timedelta(minutes=profile.slot_minutes))
        a.content_enc = vault.seal_json({"subject": subject}, purpose="appointment", owner=a.id)
        a.save()
        notify(answerers(host), "appointment_requested", ref_type="appointment", ref_id=a.id, actor=requester)
    log(actor=requester, action="appointment_requested", target_type="appointment", target_id=a.id)
    return a


def _decide(appt, by, status, fields=()):
    appt.status = status
    appt.decided_by = by
    appt.decided_at = timezone.now()
    appt.save(update_fields=["status", "decided_by", "decided_at", *fields])


def _make_reminder(appt):
    from apps.reminders import services as reminders

    title = f"{KIND_LABELS.get(appt.kind, 'موعد')}: {subject_of(appt)}"[:200]
    details = f"موعد بين {appt.host.shown_name} و{appt.requester.shown_name}"
    r = reminders.create(appt.host, {"kind": "meeting", "title": title, "details": details, "at": appt.start_at,
                                     "alerts": [1440, 60]},
                         user_ids=[appt.requester_id], include_me=True, notify_others=False)
    appt.reminder = r
    appt.save(update_fields=["reminder"])


def _drop_reminder(appt):
    r = appt.reminder
    if r is not None and r.cancelled_at is None:
        r.cancelled_at = timezone.now()
        r.save(update_fields=["cancelled_at"])
        r.targets.update(next_at=None)


def confirm(user, appt) -> Appointment:
    if not can_answer(user, appt):
        raise PermissionDenied("Only the host or their office manager answers.")
    if appt.status != "pending":
        raise ValidationError({"status": "لم يعد هذا الطلب بانتظار الرد."})
    with transaction.atomic():
        _decide(appt, user, "confirmed")
        _make_reminder(appt)
        notify([appt.requester_id], "appointment_confirmed", ref_type="appointment", ref_id=appt.id, actor=user)
        others = [u for u in answerers(appt.host) if u != user.id]
        if others:
            notify(others, "appointment_confirmed", ref_type="appointment", ref_id=appt.id, actor=user)
    log(actor=user, action="appointment_confirmed", target_type="appointment", target_id=appt.id)
    return appt


def decline(user, appt) -> Appointment:
    if not can_answer(user, appt):
        raise PermissionDenied("Only the host or their office manager answers.")
    if appt.status not in ("pending", "proposed"):
        raise ValidationError({"status": "لم يعد هذا الطلب بانتظار الرد."})
    with transaction.atomic():
        _decide(appt, user, "declined")
        notify([appt.requester_id], "appointment_declined", ref_type="appointment", ref_id=appt.id, actor=user)
    log(actor=user, action="appointment_declined", target_type="appointment", target_id=appt.id)
    return appt


def propose(user, appt, start_at) -> Appointment:
    if not can_answer(user, appt):
        raise PermissionDenied("Only the host or their office manager answers.")
    if appt.status not in ("pending", "proposed"):
        raise ValidationError({"status": "لم يعد هذا الطلب بانتظار الرد."})
    with transaction.atomic():
        _lock(appt.host)
        if not _is_free(appt.host, start_at, exclude_id=appt.id):
            raise ValidationError({"start_at": "هذا الوقت غير متاح — اختر وقتًا آخر."})
        appt.proposed_start_at = start_at
        _decide(appt, user, "proposed", ["proposed_start_at"])
        notify([appt.requester_id], "appointment_proposed", ref_type="appointment", ref_id=appt.id, actor=user)
    log(actor=user, action="appointment_proposed", target_type="appointment", target_id=appt.id)
    return appt


def accept_proposal(user, appt) -> Appointment:
    if appt.requester_id != user.id:
        raise PermissionDenied("Only the requester answers a proposal.")
    if appt.status != "proposed" or appt.proposed_start_at is None:
        raise ValidationError({"status": "لا يوجد وقت مقترح بانتظار ردك."})
    if appt.proposed_start_at <= timezone.now():
        raise ValidationError({"status": "فات الوقت المقترح."})
    with transaction.atomic():
        length = appt.end_at - appt.start_at
        appt.start_at = appt.proposed_start_at
        appt.end_at = appt.start_at + length
        appt.proposed_start_at = None
        appt.status = "confirmed"
        appt.save(update_fields=["start_at", "end_at", "proposed_start_at", "status"])
        _make_reminder(appt)
        notify(answerers(appt.host), "appointment_confirmed", ref_type="appointment", ref_id=appt.id, actor=user)
    log(actor=user, action="appointment_proposal_accepted", target_type="appointment", target_id=appt.id)
    return appt


def reject_proposal(user, appt) -> Appointment:
    if appt.requester_id != user.id:
        raise PermissionDenied("Only the requester answers a proposal.")
    if appt.status != "proposed":
        raise ValidationError({"status": "لا يوجد وقت مقترح بانتظار ردك."})
    with transaction.atomic():
        appt.status = "cancelled"
        appt.save(update_fields=["status"])
        notify(answerers(appt.host), "appointment_proposal_rejected", ref_type="appointment", ref_id=appt.id,
               actor=user)
    log(actor=user, action="appointment_proposal_rejected", target_type="appointment", target_id=appt.id)
    return appt


def cancel(user, appt) -> Appointment:
    """The requester withdraws (any open or confirmed one); the host side cancels a confirmed one."""
    role = role_of(user, appt)
    if role == "requester":
        allowed = ("pending", "proposed", "confirmed")
    elif role in ("host", "delegate"):
        allowed = ("confirmed",)
    else:
        raise PermissionDenied("You cannot cancel this appointment.")
    if appt.status not in allowed:
        raise ValidationError({"status": "لا يمكن إلغاء هذا الموعد الآن."})
    if appt.start_at <= timezone.now() and appt.status == "confirmed":
        raise ValidationError({"status": "بدأ الموعد أو انتهى."})
    with transaction.atomic():
        was_confirmed = appt.status == "confirmed"
        appt.status = "cancelled"
        appt.save(update_fields=["status"])
        if was_confirmed:
            _drop_reminder(appt)
        to = answerers(appt.host) if role == "requester" else [appt.requester_id, *answerers(appt.host)]
        notify([u for u in to if u != user.id], "appointment_cancelled", ref_type="appointment", ref_id=appt.id,
               actor=user)
    log(actor=user, action="appointment_cancelled", target_type="appointment", target_id=appt.id,
        metadata={"by": role})
    return appt


# --- the every-minute job --------------------------------------------------------------------

def expire_due(now=None) -> int:
    """Requests nobody answered (or proposals nobody accepted) by their time lapse,
    and the requester is told. Locked (SKIP LOCKED) so overlapping runs never double."""
    now = now or timezone.now()
    n = 0
    with transaction.atomic():
        rows = list(
            Appointment.objects.select_for_update(skip_locked=True)
            .filter(status="pending", start_at__lte=now)[:500]
        ) + list(
            Appointment.objects.select_for_update(skip_locked=True)
            .filter(status="proposed", proposed_start_at__lte=now)[:500]
        )
        for a in rows:
            a.status = "expired"
            a.save(update_fields=["status"])
            notify([a.requester_id], "appointment_expired", ref_type="appointment", ref_id=a.id)
            n += 1
    return n
