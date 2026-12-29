"""«اجتماعات الفروع» — business rules (see models.py for the flow).

Read access is `MeetingMember` only. Content (items, decisions, objections) is
sealed per row; notifications carry fixed titles; audit metadata holds counts
and flags. A location is used once to compute the distance to the branch and is
never stored or logged.
"""
import hashlib
import hmac
import math
import secrets
from datetime import date, datetime, time, timedelta

from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.status import HTTP_409_CONFLICT

from apps import vault
from apps.accounts.models import User
from apps.audit.services import log
from apps.authorization.services import has_permission
from apps.branch_audits.services import _active_roles, branch_manager_ids, executive_ids
from apps.notifications.services import notify
from apps.org.models import Branch

from .models import (
    ATTACH_MODES,
    CORE_DEPARTMENTS,
    DEPARTMENTS,
    FIELD_KINDS,
    NONE_REASONS,
    REMOTE_REASONS,
    BranchMeeting,
    BranchSite,
    DepartmentHead,
    MeetingAttendance,
    MeetingConfig,
    MeetingHoliday,
    MeetingItem,
    MeetingItemFile,
    MeetingLeave,
    MeetingMember,
    MeetingNotice,
    MeetingWarning,
    MeetingWitness,
    QualityFollower,
    ReportField,
)

REF = "branch_meeting"
DEPT_LABEL = dict(DEPARTMENTS)
REASON_LABEL = dict(REMOTE_REASONS)
MAX_TEXT = 2000
MAX_DECISIONS = 6000
MAX_ACCURACY_M = 100
MAX_CODE_TRIES = 8
MAX_LEAVE_DAYS = 366
CODE_SECONDS = 60
MIN_PROOFS = 2
MAX_FIELDS = 40          # active fields per department and scope
MAX_LABEL = 120
KIND_LABEL = dict(FIELD_KINDS)
ATTACH_LABEL = dict(ATTACH_MODES)
NONE_LABEL = dict(NONE_REASONS)
MAX_BOX_FILES = 5        # files on one box of a report
MAX_NONE_NOTE = 200
LEGACY_LABELS = (("done", "اللي اتعمل امبارح"), ("today", "اللي هيتعمل النهارده"), ("blockers", "المعوقات"))


class Conflict(APIException):
    status_code = HTTP_409_CONFLICT
    default_detail = "conflict"
    default_code = "conflict"


def _now():
    return timezone.now()


def config() -> MeetingConfig:
    cfg, _ = MeetingConfig.objects.get_or_create(pk=1)
    return cfg


# --- who is who ------------------------------------------------------------------

def is_executive(user) -> bool:
    return str(user.id) in executive_ids()


def can_manage(user) -> bool:
    """The administrators of «أنواع الطلبات» and the executive director."""
    return has_permission(user, "approvals.define", unit=None) or is_executive(user)


def can_assign(user) -> bool:
    """Switching a branch on, its location, and who heads, follows or attends
    it — the system admin only (user decision 2026-12-26); the executive keeps
    the times, limits, fields, leaves and the WKA criteria."""
    return has_permission(user, "approvals.define", unit=None)


def regional_ids(branch) -> list[str]:
    return sorted({str(u) for u in _active_roles(
        role__code="regional_manager", branch_id=branch.id, department__isnull=True,
    ).values_list("user_id", flat=True)})


def managed_branch_ids(user) -> set[str]:
    return {str(b) for b in _active_roles(user=user, role__code="branch_manager", branch__isnull=False)
            .values_list("branch_id", flat=True)}


def regional_branch_ids(user) -> set[str]:
    return {str(b) for b in _active_roles(user=user, role__code="regional_manager", branch__isnull=False)
            .values_list("branch_id", flat=True)}


def heads_of(branch) -> dict[str, list[str]]:
    """{user_id: [departments]} of the branch's heads (active accounts)."""
    out: dict[str, list[str]] = {}
    for h in DepartmentHead.objects.filter(branch=branch, user__is_active=True).order_by("department"):
        out.setdefault(str(h.user_id), []).append(h.department)
    return out


def headed_departments(user, branch) -> list[str]:
    return list(DepartmentHead.objects.filter(branch=branch, user=user).order_by("department")
                .values_list("department", flat=True))


def quality_ids(branch) -> list[str]:
    return sorted({str(u) for u in QualityFollower.objects.filter(branch=branch, user__is_active=True)
                   .values_list("user_id", flat=True)})


def quality_branch_ids(user) -> set[str]:
    return {str(b) for b in QualityFollower.objects.filter(user=user).values_list("branch_id", flat=True)}


def is_witness(user, branch) -> bool:
    """Named for the branch's meeting by the administrators — employment in the
    branch alone gives nothing."""
    return MeetingWitness.objects.filter(user=user, branch=branch, user__is_active=True).exists()


def witness_branch_ids(user) -> set[str]:
    return {str(b) for b in MeetingWitness.objects.filter(user=user).values_list("branch_id", flat=True)}


def enabled_sites():
    return BranchSite.objects.filter(enabled=True, branch__is_active=True).select_related("branch", "branch__institute")


def site_of(branch) -> BranchSite | None:
    return BranchSite.objects.filter(branch=branch).first()


# --- calendar --------------------------------------------------------------------

def local_today(now=None) -> date:
    return timezone.localtime(now or _now()).date()


def at_minutes(day: date, minutes: int) -> datetime:
    tz = timezone.get_current_timezone()
    return timezone.make_aware(datetime.combine(day, time.min), tz) + timedelta(minutes=minutes)


def window(day: date, cfg=None) -> dict:
    cfg = cfg or config()
    return {
        "start": at_minutes(day, cfg.window_start),
        "remind": at_minutes(day, cfg.window_end - cfg.remind_before),
        "end": at_minutes(day, cfg.window_end),
        "close": at_minutes(day, cfg.window_end + cfg.close_grace),
    }


def first_counted_day(now=None, cfg=None) -> date:
    """The first day a branch switched on now is held to: today while its
    manager can still start the meeting, otherwise the next day — switching on
    at noon must not record today as «لم يُعقد»."""
    now = now or _now()
    today = local_today(now)
    return next_working_day(today if now < window(today, cfg)["end"] else today + timedelta(days=1), cfg)


def next_working_day(day: date, cfg=None) -> date:
    """`day` itself when it is a working day, otherwise the first one after it."""
    for _ in range(31):
        if is_working_day(day, cfg):
            return day
        day += timedelta(days=1)
    return day


def is_working_day(day: date, cfg=None) -> bool:
    cfg = cfg or config()
    return day.weekday() not in set(cfg.off_days or []) and not MeetingHoliday.objects.filter(date=day).exists()


def on_leave_ids(user_ids, day: date) -> set[str]:
    return {str(u) for u in MeetingLeave.objects.filter(
        user_id__in=list(user_ids), start__lte=day, end__gte=day,
    ).values_list("user_id", flat=True)}


def month_start(day: date) -> date:
    return day.replace(day=1)


def next_month(day: date) -> date:
    return date(day.year + (day.month == 12), day.month % 12 + 1, 1)


# --- the location (never stored) --------------------------------------------------

def _distance_m(lat1, lng1, lat2, lng2) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def locate(branch, location, *, from_app: bool) -> tuple[int, bool]:
    """(distance in metres, inside the branch) from the phone's location."""
    if not from_app:
        raise ValidationError({"location": "سجّل من تطبيق المراسلات على الموبايل — الموقع لا يُقرأ من المتصفح."})
    site = site_of(branch)
    if site is None or site.latitude is None or site.longitude is None:
        raise ValidationError({"location": "لم يُحدَّد موقع الفرع بعد — راجع الإدارة."})
    loc = location or {}
    if loc.get("mocked"):
        raise ValidationError({"location": "الموبايل يستخدم موقعًا مزيفًا — أوقف تطبيق تغيير الموقع."})
    try:
        lat, lng = float(loc["latitude"]), float(loc["longitude"])
        accuracy = float(loc["accuracy"])
    except (KeyError, TypeError, ValueError):
        raise ValidationError({"location": "تعذر قراءة موقعك — فعّل الموقع (GPS) وحاول مرة أخرى."})
    if not (-90 <= lat <= 90 and -180 <= lng <= 180) or accuracy < 0:
        raise ValidationError({"location": "موقع غير صالح."})
    if accuracy > MAX_ACCURACY_M:
        raise ValidationError({"location": f"الموقع غير دقيق ({int(accuracy)} متر) — فعّل GPS وانتظر لحظة ثم حاول."})
    radius = site.radius_m or config().radius_m
    distance = _distance_m(lat, lng, site.latitude, site.longitude)
    return int(round(distance)), distance <= radius


# --- the rotating code -----------------------------------------------------------------

def code_at(meeting, at) -> str:
    slot = int(at.timestamp()) // CODE_SECONDS
    mac = hmac.new(bytes.fromhex(meeting.code_secret), str(slot).encode(), hashlib.sha256).digest()
    return f"{int.from_bytes(mac[:4], 'big') % 1_000_000:06d}"


def current_code(meeting, now=None) -> tuple[str, int]:
    now = now or _now()
    return code_at(meeting, now), CODE_SECONDS - int(now.timestamp()) % CODE_SECONDS


def _check_code(meeting, user, code, now) -> None:
    key = f"branch-meeting-code:{meeting.id}:{user.id}"
    tries = cache.get(key, 0)
    if tries >= MAX_CODE_TRIES:
        raise PermissionDenied("محاولات كثيرة بكود خطأ — اطلب من المدير متابعة حضورك.")
    code = "".join(ch for ch in str(code or "") if ch.isdigit())
    valid = {code_at(meeting, now), code_at(meeting, now - timedelta(seconds=CODE_SECONDS))}
    if code not in valid:
        cache.set(key, tries + 1, 3 * 3600)
        raise ValidationError({"code": "الكود غير صحيح أو انتهى — اكتب الكود الظاهر الآن على شاشة المدير."})


# --- reading -------------------------------------------------------------------------

def is_member(user, meeting) -> bool:
    return MeetingMember.objects.filter(meeting=meeting, user=user).exists()


def get_viewable(user, meeting_id) -> BranchMeeting:
    m = (BranchMeeting.objects.select_related("branch", "branch__institute", "manager")
         .filter(id=meeting_id).first())
    if m is None or not is_member(user, m):
        raise PermissionDenied("لست من المشاركين في هذا الاجتماع.")
    return m


def get_for_check_in(user, meeting_id) -> BranchMeeting:
    """Check-in is how a witness becomes a member: a member, a head of the
    branch or a witness named for it may reach it (nothing of it is shown)."""
    m = BranchMeeting.objects.select_related("branch", "branch__institute", "manager").filter(id=meeting_id).first()
    if m is None or not (is_member(user, m) or headed_departments(user, m.branch) or is_witness(user, m.branch)):
        raise PermissionDenied("لست من المشاركين في هذا الاجتماع.")
    return m


def open_json(blob, purpose, owner, default):
    if not blob:
        return default
    try:
        return vault.open_json(bytes(blob), purpose=purpose, owner=owner)
    except vault.VaultError:
        return default


def item_values(item) -> list[dict]:
    """The item's own copy: [{field_id, label, kind, value}]. An item written
    before the report fields (done / today / blockers) reads as three text boxes."""
    body = open_json(item.body_enc, "branch-meeting-item", item.id, {})
    if isinstance(body.get("values"), list):
        return [v for v in body["values"] if isinstance(v, dict)]
    return [{"field_id": "", "label": label, "kind": "text", "value": str(body.get(key) or "")}
            for key, label in LEGACY_LABELS if body.get(key)]


def review_text(item) -> str:
    return open_json(item.review_enc, "branch-meeting-review", item.id, {"text": ""}).get("text", "")


def active_fields(branch) -> dict[str, list[ReportField]]:
    """{department: [fields]} for the branch: the shared ones first, then the
    branch's own, each in the order they were added."""
    out: dict[str, list[ReportField]] = {}
    rows = ReportField.objects.filter(active=True).filter(Q(branch__isnull=True) | Q(branch=branch))
    for f in sorted(rows, key=lambda f: (f.branch_id is not None, f.order, f.created_at)):
        out.setdefault(f.department, []).append(f)
    return out


def shown_departments(branch, item_departments=()) -> list[str]:
    """The four core departments always; any other where the branch has a head
    for it or it already has an item."""
    headed = set(DepartmentHead.objects.filter(branch=branch).values_list("department", flat=True))
    return [k for k, _ in DEPARTMENTS if k in CORE_DEPARTMENTS or k in headed or k in set(item_departments)]


def decisions_text(meeting) -> str:
    return open_json(meeting.decisions_enc, "branch-meeting-decisions", meeting.id, {"text": ""}).get("text", "")


def objection_text(att) -> str:
    return open_json(att.objection_enc, "branch-meeting-objection", att.id, {"text": ""}).get("text", "")


def is_open(meeting, now=None) -> bool:
    return meeting.status == "open" and (now or _now()) < window(meeting.date)["close"]


# --- membership --------------------------------------------------------------------------

def _add_member(meeting, user_id, role) -> None:
    MeetingMember.objects.get_or_create(meeting=meeting, user_id=user_id, defaults={"role": role})


def _seed_members(meeting) -> None:
    branch = meeting.branch
    if meeting.manager_id:
        _add_member(meeting, meeting.manager_id, "manager")
    for uid in branch_manager_ids(branch):
        _add_member(meeting, uid, "manager")
    for uid in heads_of(branch):
        _add_member(meeting, uid, "head")
    for uid in executive_ids():
        _add_member(meeting, uid, "executive")
    for uid in regional_ids(branch):
        _add_member(meeting, uid, "regional")
    for uid in quality_ids(branch):
        _add_member(meeting, uid, "quality")


def _watchers(branch) -> list[str]:
    return sorted(set(executive_ids()) | set(regional_ids(branch)))


# --- actions -------------------------------------------------------------------------------

def _remote_days_used(user, day, *, as_manager: bool) -> int:
    first, nxt = month_start(day), next_month(day)
    if as_manager:
        return BranchMeeting.objects.filter(manager=user, mode="remote", date__gte=first, date__lt=nxt).count()
    rows = MeetingAttendance.objects.filter(user=user, kind="remote", meeting__date__gte=first, meeting__date__lt=nxt)
    # Heading a department in another branch: «في فرع آخر» is not a remote day.
    if DepartmentHead.objects.filter(user=user).values("branch_id").distinct().count() > 1:
        rows = rows.exclude(remote_reason="other_branch")
    return rows.count()


def _clean_reason(reason) -> str:
    reason = str(reason or "")
    if reason not in REASON_LABEL:
        raise ValidationError({"reason": "اختر سبب الحضور عن بُعد."})
    return reason


def start(user, *, branch_id, mode: str, reason: str = "", location=None, from_app: bool = False,
          now=None) -> BranchMeeting:
    now = now or _now()
    branch = Branch.objects.filter(id=branch_id, is_active=True).select_related("institute").first() if branch_id else None
    if branch is None:
        raise ValidationError({"branch_id": "اختر الفرع."})
    if str(branch.id) not in managed_branch_ids(user):
        raise PermissionDenied("مدير الفرع فقط يبدأ الاجتماع اليومي.")
    site = site_of(branch)
    if site is None or not site.enabled:
        raise ValidationError({"branch_id": "الاجتماع اليومي غير مفعّل لهذا الفرع."})
    cfg = config()
    day = local_today(now)
    if not is_working_day(day, cfg):
        raise ValidationError({"detail": "اليوم ليس يوم عمل."})
    w = window(day, cfg)
    if now < w["start"]:
        raise ValidationError({"detail": f"الاجتماع يبدأ من {timezone.localtime(w['start']):%H:%M}."})
    if now >= w["end"]:
        raise ValidationError({"detail": f"انتهى وقت بدء الاجتماع ({timezone.localtime(w['end']):%H:%M})."})
    if mode not in ("in_branch", "remote"):
        raise ValidationError({"mode": "اختر: داخل الفرع أو عن بُعد."})
    distance, over = None, False
    if mode == "in_branch":
        distance, inside = locate(branch, location, from_app=from_app)
        if not inside:
            raise ValidationError({"location": f"أنت خارج نطاق الفرع ({distance} متر) — ابدأه «عن بُعد» واختر السبب."})
        reason = ""
    else:
        reason = _clean_reason(reason)
        over = _remote_days_used(user, day, as_manager=True) >= cfg.remote_days
    try:
        with transaction.atomic():
            meeting = BranchMeeting.objects.create(
                branch=branch, date=day, manager=user, mode=mode, remote_reason=reason, over_remote_limit=over,
                start_distance_m=distance, code_secret=secrets.token_hex(32), started_at=now,
            )
            _seed_members(meeting)
    except IntegrityError:
        existing = BranchMeeting.objects.filter(branch=branch, date=day).first()
        if existing is not None and existing.status == "open":
            raise Conflict("بدأ اجتماع اليوم بالفعل.")
        raise Conflict("انتهى وقت اجتماع اليوم.")
    heads = set(heads_of(branch)) - {str(user.id)}
    heads -= on_leave_ids(heads, day)
    notify(sorted(heads), "branch_meeting_started", ref_type=REF, ref_id=meeting.id, actor=user)
    log(actor=user, action="branch_meeting_started", target_type=REF, target_id=meeting.id,
        metadata={"mode": mode, "reason": reason, "over_remote_limit": over, "inside": mode == "in_branch"})
    return meeting


def _locked(meeting) -> BranchMeeting:
    return BranchMeeting.objects.select_for_update(of=("self",)).select_related("branch").get(pk=meeting.pk)


def check_in(user, meeting, *, code, mode: str, reason: str = "", location=None, from_app: bool = False,
             now=None) -> MeetingAttendance:
    now = now or _now()
    if not is_open(meeting, now):
        raise Conflict("الاجتماع ليس مفتوحًا.")
    if meeting.manager_id == user.id:
        raise ValidationError({"detail": "أنت من بدأ الاجتماع — لا تحتاج تسجيل حضور."})
    if MeetingAttendance.objects.filter(meeting=meeting, user=user).exists():
        raise Conflict("سجّلت حضورك بالفعل.")
    branch = meeting.branch
    role = "head" if headed_departments(user, branch) else ("witness" if is_witness(user, branch) else "")
    if not role:
        raise PermissionDenied("الحضور لرؤساء أقسام الفرع ومن حددته الإدارة لاجتماعه فقط.")
    if not from_app:
        raise ValidationError({"location": "سجّل حضورك من تطبيق المراسلات على الموبايل."})
    if mode not in ("in_branch", "remote"):
        raise ValidationError({"mode": "اختر: داخل الفرع أو عن بُعد."})
    if role == "witness" and mode != "in_branch":
        raise ValidationError({"mode": "الشاهد يسجّل من داخل الفرع فقط."})
    _check_code(meeting, user, code, now)
    distance, over = None, False
    if mode == "in_branch":
        distance, inside = locate(branch, location, from_app=from_app)
        if not inside:
            raise ValidationError({"location": f"أنت خارج نطاق الفرع ({distance} متر) — سجّل «عن بُعد» واختر السبب."})
        reason = ""
    else:
        reason = _clean_reason(reason)
        over = _remote_days_used(user, meeting.date, as_manager=False) >= config().remote_days
    try:
        with transaction.atomic():
            att = MeetingAttendance.objects.create(
                meeting=meeting, user=user, role=role, kind=mode, remote_reason=reason, over_remote_limit=over,
                distance_m=distance, checked_at=now,
            )
            _add_member(meeting, user.id, role)
    except IntegrityError:
        raise Conflict("سجّلت حضورك بالفعل.")
    log(actor=user, action="branch_meeting_checked_in", target_type=REF, target_id=meeting.id,
        metadata={"role": role, "mode": mode, "reason": reason, "over_remote_limit": over})
    return att


def _clean(text, limit) -> str:
    return str(text or "").strip()[:limit]


def can_write_item(user, meeting, department) -> bool:
    if meeting.manager_id == user.id:
        return True
    if department not in headed_departments(user, meeting.branch):
        return False
    return MeetingAttendance.objects.filter(meeting=meeting, user=user).exists()


_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹٫", "01234567890123456789.")


def _clean_value(field, raw) -> str:
    value = str(raw if raw is not None else "").strip()
    if field.kind == "number":
        value = value.translate(_ARABIC_DIGITS).replace(",", "").replace("٬", "").replace(" ", "")
        if value:
            try:
                number = float(value)
            except ValueError:
                raise ValidationError({"values": f"«{field.label}» رقم فقط."})
            if not math.isfinite(number) or abs(number) >= 1e12:
                raise ValidationError({"values": f"«{field.label}» رقم غير صالح."})
            value = str(int(number)) if number == int(number) else f"{number:.2f}".rstrip("0")
    elif field.kind == "yesno":
        if value not in ("", "yes", "no"):
            raise ValidationError({"values": f"«{field.label}»: نعم أو لا."})
    else:
        value = value[:MAX_TEXT]
    if field.required and not value:
        raise ValidationError({"values": f"اكتب «{field.label}»."})
    return value


def _box_files(user, field, wanted, existing: set[str]) -> list[str]:
    """The file ids for one box: kept ones of this item, or the writer's own
    fresh uploads (`/attachments/`); a box «بدون ملف» takes no new file."""
    ids = list(dict.fromkeys(str(i) for i in (wanted or [])))
    if len(ids) > MAX_BOX_FILES:
        raise ValidationError({"files": f"«{field.label}»: حتى {MAX_BOX_FILES} ملفات."})
    fresh = [i for i in ids if i not in existing]
    if fresh:
        if field.attach == "none":
            raise ValidationError({"files": f"«{field.label}» من غير ملفات."})
        from apps.correspondence.models import StoredFile

        own = {str(i) for i in StoredFile.objects.filter(id__in=fresh, uploader=user, deleted_at__isnull=True)
               .values_list("id", flat=True)}
        if len(own) != len(fresh):
            raise ValidationError({"files": "ملف غير موجود — ارفعه تاني."})
    if field.attach == "required" and not ids:
        raise ValidationError({"files": f"ارفع ملف لـ«{field.label}»."})
    return ids


def _none_mark(field, raw) -> dict | None:
    """«مفيش جديد» on a box: {reason, note} or None."""
    if raw is None:
        return None
    if not field.allow_none:
        raise ValidationError({"none": f"«{field.label}» لازم تتكتب — «مفيش جديد» مقفول عليها."})
    reason = str((raw or {}).get("reason") or "") if isinstance(raw, dict) else ""
    if reason not in NONE_LABEL:
        raise ValidationError({"none": f"«{field.label}»: اختار السبب."})
    note = " ".join(str(raw.get("note") or "").split())[:MAX_NONE_NOTE]
    return {"reason": reason, "note": note}


def write_item(user, meeting, department: str, *, values=None, files=None, none=None, now=None) -> MeetingItem:
    """`values`: {field_id: value} for the department's report fields.
    `files`: {field_id: [file ids]} — None (an older app) keeps the saved ones.
    `none`: {field_id: {reason, note?}} — «مفيش جديد» instead of a value (and a required file)."""
    if department not in DEPT_LABEL:
        raise ValidationError({"department": "قسم غير معروف."})
    if not is_open(meeting, now):
        raise Conflict("أُغلق المحضر.")
    if not can_write_item(user, meeting, department):
        raise PermissionDenied("رئيس القسم يكتب تقريره بعد تسجيل حضوره، أو مدير الفرع.")
    fields = active_fields(meeting.branch).get(department, [])
    if not fields:
        raise ValidationError({"values": "لا خانات لتقرير هذا القسم — راجع الإعدادات."})
    raw = values if isinstance(values, dict) else {}
    raw_files = files if isinstance(files, dict) else None
    with transaction.atomic():
        item = MeetingItem.objects.select_for_update().filter(meeting=meeting, department=department).first()
        saved = item_values(item) if item else []
        saved_files = {v.get("field_id"): [str(i) for i in v.get("files") or []] for v in saved if v.get("field_id")}
        snapshot = []
        marks = none if isinstance(none, dict) else {}
        for f in fields:
            key = str(f.id)
            mark = _none_mark(f, marks.get(key))
            if mark is not None:
                wanted = raw_files.get(key) if raw_files is not None else []
                if str(raw.get(key) or "").strip() or wanted:
                    raise ValidationError({"none": f"«{f.label}»: يا تكتبها يا «مفيش جديد»."})
                row = {"field_id": key, "label": f.label, "kind": f.kind, "value": "", "none": mark["reason"]}
                if mark["note"]:
                    row["none_note"] = mark["note"]
                snapshot.append(row)
                continue
            row = {"field_id": key, "label": f.label, "kind": f.kind, "value": _clean_value(f, raw.get(key))}
            existing = set(saved_files.get(key, []))
            box = (_box_files(user, f, raw_files.get(key), existing) if raw_files is not None
                   else _box_files(user, f, saved_files.get(key, []), existing))
            if box:
                row["files"] = box
            snapshot.append(row)
        every = [i for v in snapshot for i in v.get("files") or []]
        if len(every) != len(set(every)):
            raise ValidationError({"files": "نفس الملف في خانتين."})
        if not any(v["value"] or v.get("files") or v.get("none") for v in snapshot):
            raise ValidationError({"values": "اكتب التقرير."})
        reset = False
        if item is None:
            item = MeetingItem(meeting=meeting, department=department, author=user)
        else:
            # A field removed after this item was written keeps its value (and files) here.
            live = {v["field_id"] for v in snapshot}
            snapshot += [v for v in saved if v.get("field_id") not in live and (v.get("value") or v.get("files"))]
            # («مفيش جديد» on a removed box is not kept: nothing to read there.)
            reset = item.approved_at is not None and saved != snapshot
        item.author = user
        item.body_enc = vault.seal_json({"values": snapshot}, purpose="branch-meeting-item", owner=item.id)
        if reset:
            item.approved_at, item.approved_by = None, None
        item.save()
        wanted = {(v["field_id"], i) for v in snapshot for i in v.get("files") or []}
        have = {(r.field_id, str(r.file_id)): r for r in item.files.all()}
        gone = [r.id for k, r in have.items() if k not in wanted]
        if gone:
            MeetingItemFile.objects.filter(id__in=gone).delete()
        MeetingItemFile.objects.bulk_create([MeetingItemFile(item=item, field_id=fid, file_id=i, added_by=user)
                                             for fid, i in wanted if (fid, i) not in have])
    log(actor=user, action="branch_meeting_item", target_type=REF, target_id=meeting.id,
        metadata={"department": department, "filled": sum(1 for v in snapshot if v["value"]), "approval_reset": reset,
                  "files": len(wanted), "none": sum(1 for v in snapshot if v.get("none"))})
    return item


def item_file_metas(items) -> dict[str, dict]:
    """{file id: {id, name, mime, size}} for the files on these items."""
    from apps.correspondence.services import file_meta

    rows = MeetingItemFile.objects.filter(item__in=list(items)).select_related("file")
    return {str(r.file_id): file_meta(r.file) for r in rows}


def can_download_file(user, stored_file) -> bool:
    """A file on a department's report: the members of that meeting."""
    return any(is_member(user, r.item.meeting)
               for r in MeetingItemFile.objects.filter(file=stored_file).select_related("item__meeting"))


def approve_item(user, meeting, department: str, *, note: str = "", now=None) -> MeetingItem:
    """«الاعتماد»: the manager has read the department's report and adds their
    note or directive. Editing the report afterwards clears the approval."""
    if meeting.manager_id != user.id:
        raise PermissionDenied("مدير الفرع يعتمد تقارير الأقسام.")
    if not is_open(meeting, now):
        raise Conflict("أُغلق المحضر.")
    item = MeetingItem.objects.filter(meeting=meeting, department=department).first()
    if item is None:
        raise ValidationError({"department": "القسم لم يكتب تقريره بعد."})
    note = _clean(note, MAX_TEXT)
    item.approved_at, item.approved_by = now or _now(), user
    item.review_enc = vault.seal_json({"text": note}, purpose="branch-meeting-review", owner=item.id) if note else None
    item.save(update_fields=["approved_at", "approved_by", "review_enc", "updated_at"])
    log(actor=user, action="branch_meeting_item_approved", target_type=REF, target_id=meeting.id,
        metadata={"department": department, "note": bool(note)})
    return item


# --- the report fields ------------------------------------------------------------------------

def can_edit_fields(user, department, branch) -> bool:
    """Shared fields: the administrators. A branch's own: also its manager and
    the head of that department there."""
    if can_manage(user):
        return True
    if branch is None:
        return False
    return str(branch.id) in managed_branch_ids(user) or department in headed_departments(user, branch)


def add_field(actor, *, department: str, label: str, kind: str = "text", required: bool = False,
              attach: str = "none", allow_none: bool = True, branch_id=None) -> ReportField:
    if department not in DEPT_LABEL:
        raise ValidationError({"department": "قسم غير معروف."})
    label = " ".join(str(label or "").split())[:MAX_LABEL]
    if not label:
        raise ValidationError({"label": "اكتب اسم الخانة."})
    if kind not in KIND_LABEL:
        raise ValidationError({"kind": "نوع الخانة غير معروف."})
    if attach not in ATTACH_LABEL:
        raise ValidationError({"attach": "اختيار الملف غير معروف."})
    branch = None
    if branch_id:
        branch = Branch.objects.filter(id=branch_id, is_active=True).first()
        if branch is None:
            raise ValidationError({"branch_id": "فرع غير موجود."})
    if not can_edit_fields(actor, department, branch):
        raise PermissionDenied("الخانات المشتركة للمسؤول، وخانات الفرع لمديره ورئيس القسم.")
    scope = ReportField.objects.filter(department=department, branch=branch, active=True)
    if scope.count() >= MAX_FIELDS:
        raise ValidationError({"label": f"الحد {MAX_FIELDS} خانة للقسم."})
    same = ReportField.objects.filter(department=department, active=True, label=label)
    clash = Q(branch__isnull=True) | Q(branch=branch) if branch is not None else Q(branch__isnull=True)
    if same.filter(clash).exists():
        raise Conflict("الخانة موجودة بالفعل.")
    last = scope.order_by("-order").values_list("order", flat=True).first() or 0
    field = ReportField.objects.create(department=department, branch=branch, label=label, kind=kind,
                                       required=bool(required), attach=attach, allow_none=bool(allow_none),
                                       order=last + 1, created_by=actor)
    log(actor=actor, action="branch_meeting_field_added", target_type="branch_meeting_field", target_id=field.id,
        metadata={"department": department, "scope": "branch" if branch else "shared", "kind": kind,
                  "required": bool(required), "attach": attach, "allow_none": bool(allow_none)})
    return field


def update_field(actor, field_id, *, attach: str | None = None, allow_none: bool | None = None) -> ReportField:
    """An existing box: «إرفاق ملف» (none / optional / required) and whether
    «مفيش جديد» is allowed — for new reports; a saved report keeps its copy."""
    if attach is not None and attach not in ATTACH_LABEL:
        raise ValidationError({"attach": "اختيار الملف غير معروف."})
    field = ReportField.objects.select_related("branch").filter(id=field_id, active=True).first()
    if field is None:
        raise ValidationError({"detail": "الخانة غير موجودة أو أُزيلت."})
    if not can_edit_fields(actor, field.department, field.branch):
        raise PermissionDenied("الخانات المشتركة للمسؤول، وخانات الفرع لمديره ورئيس القسم.")
    changed = {}
    if attach is not None and field.attach != attach:
        field.attach = changed["attach"] = attach
    if allow_none is not None and field.allow_none != bool(allow_none):
        field.allow_none = changed["allow_none"] = bool(allow_none)
    if changed:
        field.save(update_fields=list(changed))
        log(actor=actor, action="branch_meeting_field_changed", target_type="branch_meeting_field",
            target_id=field.id, metadata={"department": field.department, **changed})
    return field


def remove_field(actor, field_id) -> ReportField:
    field = ReportField.objects.select_related("branch").filter(id=field_id, active=True).first()
    if field is None:
        raise ValidationError({"detail": "الخانة غير موجودة أو أُزيلت."})
    if field.program:
        raise ValidationError({"detail": "خانة برنامج — تتشال من «برامج التسويق» في الإعدادات."})
    if not can_edit_fields(actor, field.department, field.branch):
        raise PermissionDenied("الخانات المشتركة للمسؤول، وخانات الفرع لمديره ورئيس القسم.")
    field.active, field.removed_by, field.removed_at = False, actor, _now()
    field.save(update_fields=["active", "removed_by", "removed_at"])
    log(actor=actor, action="branch_meeting_field_removed", target_type="branch_meeting_field", target_id=field.id,
        metadata={"department": field.department, "scope": "branch" if field.branch_id else "shared"})
    return field


def write_decisions(user, meeting, text: str, *, now=None) -> BranchMeeting:
    if meeting.manager_id != user.id:
        raise PermissionDenied("مدير الفرع يكتب القرارات.")
    if not is_open(meeting, now):
        raise Conflict("أُغلق المحضر.")
    text = _clean(text, MAX_DECISIONS)
    meeting.decisions_enc = vault.seal_json({"text": text}, purpose="branch-meeting-decisions", owner=meeting.id) if text else None
    meeting.save(update_fields=["decisions_enc"])
    log(actor=user, action="branch_meeting_decisions", target_type=REF, target_id=meeting.id,
        metadata={"empty": not text})
    return meeting


def confirm(user, meeting, *, objection: str = "", now=None) -> MeetingAttendance:
    if not is_open(meeting, now):
        raise Conflict("أُغلق المحضر.")
    att = MeetingAttendance.objects.filter(meeting=meeting, user=user).first()
    if att is None:
        raise PermissionDenied("سجّل حضورك أولًا.")
    objection = _clean(objection, MAX_TEXT)
    att.confirmed_at = now or _now()
    att.objection_enc = (vault.seal_json({"text": objection}, purpose="branch-meeting-objection", owner=att.id)
                         if objection else None)
    att.save(update_fields=["confirmed_at", "objection_enc"])
    log(actor=user, action="branch_meeting_confirmed", target_type=REF, target_id=meeting.id,
        metadata={"objection": bool(objection)})
    return att


def _finalize(meeting, *, now, by_system: bool) -> BranchMeeting:
    """Freeze who was missing and decide the status (inside the caller's lock)."""
    heads = set(heads_of(meeting.branch)) - {str(meeting.manager_id)}
    excused = on_leave_ids(heads, meeting.date)
    rows = list(MeetingAttendance.objects.filter(meeting=meeting))
    present = {str(a.user_id) for a in rows if not a.over_remote_limit}
    absent = sorted(heads - excused - present)
    proofs = sum(1 for a in rows if a.kind == "in_branch" and a.confirmed_at is not None)
    unconfirmed = any(a.confirmed_at is None for a in rows)
    if proofs < MIN_PROOFS:
        status = "weak"
    elif absent or unconfirmed or by_system or meeting.over_remote_limit:
        status = "partial"
    else:
        status = "held"
    meeting.status, meeting.closed_at, meeting.closed_by_system = status, now, by_system
    meeting.absent_ids, meeting.excused_ids, meeting.proofs = absent, sorted(excused & heads), proofs
    meeting.save(update_fields=["status", "closed_at", "closed_by_system", "absent_ids", "excused_ids", "proofs"])
    return meeting


def close(user, meeting, *, now=None) -> BranchMeeting:
    now = now or _now()
    if meeting.manager_id != user.id:
        raise PermissionDenied("مدير الفرع يقفل المحضر.")
    with transaction.atomic():
        meeting = _locked(meeting)
        if not is_open(meeting, now):
            raise Conflict("أُغلق المحضر بالفعل.")
        _finalize(meeting, now=now, by_system=False)
    log(actor=user, action="branch_meeting_closed", target_type=REF, target_id=meeting.id,
        metadata={"status": meeting.status, "proofs": meeting.proofs, "absent": len(meeting.absent_ids)})
    _check_head_warnings(meeting)
    _check_manager_warnings(meeting.branch, meeting.date, meeting)
    return meeting


# --- warnings ---------------------------------------------------------------------------------

def manager_misses(branch, day) -> int:
    first, nxt = month_start(day), next_month(day)
    qs = BranchMeeting.objects.filter(branch=branch, date__gte=first, date__lt=nxt)
    return qs.filter(Q(status="missed") | Q(over_remote_limit=True)).count()


def head_absences(branch, user_id, day) -> int:
    first, nxt = month_start(day), next_month(day)
    return sum(1 for ids in BranchMeeting.objects.filter(branch=branch, date__gte=first, date__lt=nxt, closed_at__isnull=False)
               .values_list("absent_ids", flat=True) if str(user_id) in (ids or []))


def _raise_warnings(branch, user_id, kind, day, count, meeting) -> int:
    limit = max(1, config().absence_limit)
    raised = 0
    for level in range(1, count // limit + 1):
        _, created = MeetingWarning.objects.get_or_create(
            branch=branch, user_id=user_id, kind=kind, month=month_start(day), level=level,
            defaults={"count": count},
        )
        if not created:
            continue
        raised += 1
        to = {str(user_id)} | set(_watchers(branch))
        if kind == "head":
            to |= set(branch_manager_ids(branch))
        for uid in to:
            _add_member(meeting, uid, "executive" if uid in executive_ids() else "regional" if uid in regional_ids(branch)
                        else "manager" if uid in branch_manager_ids(branch) else "head")
        notify(sorted(to), "branch_meeting_warning" if kind == "manager" else "branch_meeting_head_warning",
               ref_type=REF, ref_id=meeting.id)
        log(actor=None, action="branch_meeting_warning", target_type=REF, target_id=meeting.id,
            metadata={"kind": kind, "level": level, "count": count, "limit": limit})
    return raised


def _check_manager_warnings(branch, day, meeting) -> int:
    count = manager_misses(branch, day)
    raised = 0
    for uid in branch_manager_ids(branch):
        raised += _raise_warnings(branch, uid, "manager", day, count, meeting)
    return raised


def _check_head_warnings(meeting) -> int:
    raised = 0
    for uid in meeting.absent_ids or []:
        raised += _raise_warnings(meeting.branch, uid, "head", meeting.date, head_absences(meeting.branch, uid, meeting.date), meeting)
    return raised


# --- the every-minute sweep ----------------------------------------------------------------------

def _notice_once(branch, day, kind) -> bool:
    try:
        with transaction.atomic():
            MeetingNotice.objects.create(branch=branch, date=day, kind=kind)
        return True
    except IntegrityError:
        return False


def _auto_close(meeting, now) -> bool:
    with transaction.atomic():
        meeting = _locked(meeting)
        if meeting.status != "open":
            return False
        _finalize(meeting, now=now, by_system=True)
    log(actor=None, action="branch_meeting_auto_closed", target_type=REF, target_id=meeting.id,
        metadata={"status": meeting.status, "proofs": meeting.proofs, "absent": len(meeting.absent_ids)})
    _check_head_warnings(meeting)
    _check_manager_warnings(meeting.branch, meeting.date, meeting)
    return True


def sweep(now=None) -> dict:
    """09:00 «حان الموعد», 09:45 «باقي ربع ساعة», 10:00 «لم يُعقد» (a row and the
    watchers told), 10:30 the open minutes lock as «ناقص»; the «إنذار» on
    repeated misses. Idempotent — runs every minute."""
    now = now or _now()
    cfg = config()
    day = local_today(now)
    w = window(day, cfg)
    counts = {"due": 0, "reminded": 0, "missed": 0, "exempt": 0, "auto_closed": 0}

    for m in BranchMeeting.objects.filter(status="open").select_related("branch"):
        if now >= window(m.date, cfg)["close"] and _auto_close(m, now):
            counts["auto_closed"] += 1

    if not is_working_day(day, cfg) or now < w["start"]:
        return counts
    for site in enabled_sites():
        if site.enabled_since and site.enabled_since > day:
            continue  # switched on after today's window: starts next time
        branch = site.branch
        managers = branch_manager_ids(branch)
        if not managers:
            continue
        exempt = on_leave_ids(managers, day) == set(managers)
        meeting = BranchMeeting.objects.filter(branch=branch, date=day).first()
        if meeting is not None:
            continue
        if now < w["end"]:
            if exempt:
                continue
            heads = set(heads_of(branch)) - set(managers)
            heads -= on_leave_ids(heads, day)
            if _notice_once(branch, day, "due"):
                notify(sorted(set(managers) | heads), "branch_meeting_due", ref_type=REF)
                counts["due"] += 1
            if now >= w["remind"] and _notice_once(branch, day, "remind"):
                notify(managers, "branch_meeting_remind", ref_type=REF)
                counts["reminded"] += 1
            continue
        try:
            with transaction.atomic():
                meeting = BranchMeeting.objects.create(
                    branch=branch, date=day, status="exempt" if exempt else "missed", closed_at=now,
                    closed_by_system=True,
                )
                _seed_members(meeting)
        except IntegrityError:
            continue
        log(actor=None, action="branch_meeting_missed" if not exempt else "branch_meeting_exempt",
            target_type=REF, target_id=meeting.id, metadata={"managers": len(managers)})
        if exempt:
            counts["exempt"] += 1
            continue
        notify(sorted(set(managers) | set(_watchers(branch))), "branch_meeting_missed", ref_type=REF, ref_id=meeting.id)
        counts["missed"] += 1
        _check_manager_warnings(branch, day, meeting)
    return counts


# --- settings ----------------------------------------------------------------------------------------

CONFIG_LIMITS = {
    "window_start": (0, 23 * 60), "window_end": (1, 24 * 60 - 1), "remind_before": (0, 120),
    "close_grace": (0, 240), "remote_days": (0, 31), "absence_limit": (1, 31), "radius_m": (20, 5000),
}


def save_settings(actor, *, values=None, sites=None, heads=None, quality=None, witnesses=None) -> MeetingConfig:
    """`values`: config fields; `sites`: {branch_id: {enabled, latitude, longitude, radius_m}};
    `heads`: {branch_id: {department: user_id or None}}; `quality`: {branch_id: [user_id]}
    — the branch's «متابعة الجودة»; `witnesses`: {branch_id: [user_id]} — the employees
    who attend its meeting; each list replaces the branch's."""
    if not can_manage(actor):
        raise PermissionDenied("للمسؤول والمدير التنفيذي فقط.")
    if (sites or heads or quality or witnesses) and not can_assign(actor):
        raise PermissionDenied("تفعيل الفروع وتعيين رؤساء الأقسام والمتابعين لمدير النظام فقط.")
    cfg = config()
    fields = []
    for key, value in (values or {}).items():
        if key == "off_days":
            days = sorted({int(d) for d in value})
            if any(d < 0 or d > 6 for d in days) or len(days) >= 7:
                raise ValidationError({"off_days": "أيام الإجازة الأسبوعية غير صالحة."})
            cfg.off_days = days
        elif key in CONFIG_LIMITS:
            lo, hi = CONFIG_LIMITS[key]
            if not (lo <= int(value) <= hi):
                raise ValidationError({key: f"القيمة بين {lo} و{hi}."})
            setattr(cfg, key, int(value))
        else:
            continue
        fields.append(key)
    if cfg.window_end <= cfg.window_start or cfg.remind_before > cfg.window_end - cfg.window_start \
            or cfg.window_end + cfg.close_grace >= 24 * 60:
        raise ValidationError({"window_end": "مواعيد الاجتماع غير متسقة."})
    changed_sites = changed_heads = changed_quality = changed_witnesses = 0
    with transaction.atomic():
        if fields:
            cfg.save(update_fields=[*fields, "updated_at"])
        for branch_id, row in (sites or {}).items():
            branch = Branch.objects.filter(id=branch_id).first()
            if branch is None:
                raise ValidationError({"sites": "فرع غير موجود."})
            site, _ = BranchSite.objects.get_or_create(branch=branch)
            lat, lng = row.get("latitude"), row.get("longitude")
            if (lat is None) != (lng is None):
                raise ValidationError({"sites": "اكتب خط العرض وخط الطول معًا."})
            if lat is not None and not (-90 <= float(lat) <= 90 and -180 <= float(lng) <= 180):
                raise ValidationError({"sites": "إحداثيات غير صالحة."})
            radius = row.get("radius_m")
            if radius is not None and not (20 <= int(radius) <= 5000):
                raise ValidationError({"sites": "نطاق الفرع بين 20 و5000 متر."})
            enabled = bool(row.get("enabled"))
            if enabled and lat is None:
                raise ValidationError({"sites": f"حدّد موقع {branch.name} قبل تفعيل الاجتماع اليومي."})
            if enabled and (not site.enabled or site.enabled_since is None):
                site.enabled_since = first_counted_day(cfg=cfg)
            site.enabled, site.latitude, site.longitude = enabled, (float(lat) if lat is not None else None), \
                (float(lng) if lng is not None else None)
            site.radius_m = int(radius) if radius is not None else None
            site.save()
            changed_sites += 1
        for branch_id, depts in (heads or {}).items():
            branch = Branch.objects.filter(id=branch_id).first()
            if branch is None:
                raise ValidationError({"heads": "فرع غير موجود."})
            for dept, user_id in depts.items():
                if dept not in DEPT_LABEL:
                    raise ValidationError({"heads": "قسم غير معروف."})
                if not user_id:
                    DepartmentHead.objects.filter(branch=branch, department=dept).delete()
                    changed_heads += 1
                    continue
                user = User.objects.filter(id=user_id, is_active=True).first()
                if user is None:
                    raise ValidationError({"heads": "موظف غير موجود أو غير نشط."})
                DepartmentHead.objects.update_or_create(branch=branch, department=dept, defaults={"user": user})
                changed_heads += 1
        for branch_id, user_ids in (quality or {}).items():
            branch = Branch.objects.filter(id=branch_id).first()
            if branch is None:
                raise ValidationError({"quality": "فرع غير موجود."})
            wanted = {str(u) for u in user_ids or []}
            users = {str(u.id): u for u in User.objects.filter(id__in=list(wanted), is_active=True)}
            if set(users) != wanted:
                raise ValidationError({"quality": "موظف غير موجود أو غير نشط."})
            QualityFollower.objects.filter(branch=branch).exclude(user_id__in=list(wanted)).delete()
            for uid in wanted:
                _, created = QualityFollower.objects.get_or_create(branch=branch, user=users[uid])
                changed_quality += int(created)
            # Today's meeting already exists: the follower reads it from now.
            for meeting in BranchMeeting.objects.filter(branch=branch, date=local_today()):
                for uid in wanted:
                    _add_member(meeting, uid, "quality")
        for branch_id, user_ids in (witnesses or {}).items():
            branch = Branch.objects.filter(id=branch_id).first()
            if branch is None:
                raise ValidationError({"witnesses": "فرع غير موجود."})
            wanted = {str(u) for u in user_ids or []}
            users = {str(u.id): u for u in User.objects.filter(id__in=list(wanted), is_active=True)}
            if set(users) != wanted:
                raise ValidationError({"witnesses": "موظف غير موجود أو غير نشط."})
            # Removal takes the meeting away from now on; minutes they attended keep them.
            MeetingWitness.objects.filter(branch=branch).exclude(user_id__in=list(wanted)).delete()
            for uid in wanted:
                _, created = MeetingWitness.objects.get_or_create(branch=branch, user=users[uid])
                changed_witnesses += int(created)
    log(actor=actor, action="branch_meeting_settings", target_type="branch_meeting_config", target_id=None,
        metadata={"fields": fields, "sites": changed_sites, "heads": changed_heads, "quality": changed_quality,
                  "witnesses": changed_witnesses})
    return cfg


def add_leave(actor, *, user_id, start, end) -> MeetingLeave:
    if not can_manage(actor):
        raise PermissionDenied("للمسؤول والمدير التنفيذي فقط.")
    user = User.objects.filter(id=user_id, is_active=True).first() if user_id else None
    if user is None:
        raise ValidationError({"user_id": "اختر الموظف."})
    if end < start:
        raise ValidationError({"end": "نهاية الإجازة قبل بدايتها."})
    if (end - start).days >= MAX_LEAVE_DAYS:
        raise ValidationError({"end": "الإجازة أطول من سنة."})
    leave = MeetingLeave.objects.create(user=user, start=start, end=end, created_by=actor)
    log(actor=actor, action="branch_meeting_leave_added", target_type="branch_meeting_leave", target_id=leave.id,
        metadata={"days": (end - start).days + 1})
    return leave


def remove_leave(actor, leave_id) -> None:
    if not can_manage(actor):
        raise PermissionDenied("للمسؤول والمدير التنفيذي فقط.")
    leave = MeetingLeave.objects.filter(id=leave_id).first()
    if leave is None:
        raise ValidationError({"detail": "إجازة غير موجودة."})
    leave.delete()
    log(actor=actor, action="branch_meeting_leave_removed", target_type="branch_meeting_leave", target_id=leave_id,
        metadata={})


def add_holiday(actor, *, day: date, label: str = "") -> MeetingHoliday:
    if not can_manage(actor):
        raise PermissionDenied("للمسؤول والمدير التنفيذي فقط.")
    holiday, created = MeetingHoliday.objects.get_or_create(date=day, defaults={"label": _clean(label, 120)})
    if not created:
        raise Conflict("هذا اليوم مسجَّل إجازة بالفعل.")
    log(actor=actor, action="branch_meeting_holiday_added", target_type="branch_meeting_holiday",
        target_id=holiday.id, metadata={})
    return holiday


def remove_holiday(actor, holiday_id) -> None:
    if not can_manage(actor):
        raise PermissionDenied("للمسؤول والمدير التنفيذي فقط.")
    holiday = MeetingHoliday.objects.filter(id=holiday_id).first()
    if holiday is None:
        raise ValidationError({"detail": "إجازة غير موجودة."})
    holiday.delete()
    log(actor=actor, action="branch_meeting_holiday_removed", target_type="branch_meeting_holiday",
        target_id=holiday_id, metadata={})


# --- the «اليوم» page and the monthly report ------------------------------------------------------------

def report_branch_ids(user) -> set[str] | None:
    """Branches whose counts the user sees; None = every enabled branch."""
    if can_manage(user):
        return None
    return managed_branch_ids(user) | regional_branch_ids(user) | quality_branch_ids(user)


def can_report(user) -> bool:
    return can_manage(user) or bool(managed_branch_ids(user) | regional_branch_ids(user) | quality_branch_ids(user))


def month_meetings(site, month: date, now=None, cfg=None) -> dict:
    """The branch's meetings of the month so far: working days (since it was
    enabled; today once its window ended or its meeting closed), the count per
    status, and the rate held ÷ working days (exempt days left out)."""
    now = now or _now()
    cfg = cfg or config()
    first, nxt = month_start(month), next_month(month)
    today = local_today(now)
    last = min(nxt - timedelta(days=1), today if now >= window(today, cfg)["end"] else today - timedelta(days=1))
    holidays = set(MeetingHoliday.objects.filter(date__gte=first, date__lt=nxt).values_list("date", flat=True))
    working, d = 0, max(first, site.enabled_since or first)
    while d <= last:
        if d.weekday() not in set(cfg.off_days or []) and d not in holidays:
            working += 1
        d += timedelta(days=1)
    meetings = list(BranchMeeting.objects.filter(branch_id=site.branch_id, date__gte=first, date__lt=nxt))
    # Today counts before 10:00 too once its meeting is closed.
    if last < today < nxt and any(m.date == today and m.status != "open" for m in meetings) \
            and is_working_day(today, cfg):
        working += 1
    by = {k: 0 for k in ("held", "partial", "weak", "missed", "exempt", "open")}
    for m in meetings:
        by[m.status] += 1
    counted = working - by["exempt"]
    done = by["held"] + by["partial"] + by["weak"]
    return {"working_days": working, "counted": max(0, counted), "done": done, "by": by, "meetings": meetings,
            "rate": round(100 * done / counted) if counted > 0 else None}


def report(user, *, month: date, now=None) -> list[dict]:
    """Per branch, for the month: working days so far and how each went —
    counts only, no content."""
    if not can_report(user):
        raise PermissionDenied("للمديرين والمدير التنفيذي والمسؤول فقط.")
    now = now or _now()
    cfg = config()
    allowed = report_branch_ids(user)
    first = month_start(month)
    rows = []
    for site in enabled_sites().order_by("branch__institute__name", "branch__name"):
        b = site.branch
        if allowed is not None and str(b.id) not in allowed:
            continue
        mm = month_meetings(site, first, now, cfg)
        by, meetings = mm["by"], mm["meetings"]
        rows.append({
            "branch": {"id": str(b.id), "name": b.name, "institute": b.institute.name},
            "working_days": mm["working_days"],
            **by,
            "remote": sum(1 for m in meetings if m.mode == "remote"),
            "over_remote_limit": sum(1 for m in meetings if m.over_remote_limit),
            "head_absences": sum(len(m.absent_ids or []) for m in meetings),
            "warnings": MeetingWarning.objects.filter(branch=b, month=first).count(),
            "rate": mm["rate"],
        })
    return rows


def today_cards(user, now=None) -> list[dict]:
    """The viewer's branches for today: their own (manager / head / a witness
    named for it) and those they follow (regional, executive). Status only —
    the minutes open from the meeting page, for its members."""
    now = now or _now()
    cfg = config()
    day = local_today(now)
    w = window(day, cfg)
    working = is_working_day(day, cfg)
    sites = {str(s.branch_id): s for s in enabled_sites()}
    managed = managed_branch_ids(user) & set(sites)
    headed: dict[str, list[str]] = {}
    for h in DepartmentHead.objects.filter(user=user, branch_id__in=list(sites)).order_by("department"):
        headed.setdefault(str(h.branch_id), []).append(h.department)
    regional = regional_branch_ids(user) & set(sites)
    quality = quality_branch_ids(user) & set(sites)
    watcher = is_executive(user) or can_manage(user)
    employee = witness_branch_ids(user) & set(sites)
    ids = managed | set(headed) | regional | quality | employee | (set(sites) if watcher else set())
    meetings = {str(m.branch_id): m for m in BranchMeeting.objects.filter(date=day, branch_id__in=list(ids))}
    member_of = set(MeetingMember.objects.filter(user=user, meeting__in=list(meetings.values()))
                    .values_list("meeting_id", flat=True))
    attended = {m: k for m, k in MeetingAttendance.objects.filter(user=user, meeting__in=list(meetings.values()))
                .values_list("meeting_id", "kind")}
    out = []
    for bid in sorted(ids, key=lambda b: (sites[b].branch.institute.name, sites[b].branch.name)):
        b = sites[bid].branch
        m = meetings.get(bid)
        role = ("manager" if bid in managed else "head" if bid in headed else "regional" if bid in regional
                else "quality" if bid in quality else "executive" if watcher else "witness")
        managers = branch_manager_ids(b)
        manager_on_leave = bool(managers) and on_leave_ids(managers, day) == set(managers)
        is_open_now = m is not None and is_open(m, now)
        since = sites[bid].enabled_since
        starts_on = next_working_day(since, cfg) if since and since > day else None
        can_check_in = bool(is_open_now and m.manager_id != user.id and (bid in headed or bid in employee)
                            and m.id not in attended)
        out.append({
            "branch": {"id": bid, "name": b.name, "institute": b.institute.name},
            "role": role,
            "departments": headed.get(bid, []),
            "status": m.status if m else "not_started",
            "meeting_id": str(m.id) if m and m.id in member_of else None,
            "mode": m.mode if m else "",
            "started_at": m.started_at.isoformat() if m and m.started_at else None,
            "manager_on_leave": manager_on_leave,
            "has_manager": bool(managers),
            "can_start": role == "manager" and working and m is None and starts_on is None and w["start"] <= now < w["end"],
            "starts_on": starts_on.isoformat() if starts_on else None,
            "attended": attended.get(m.id, "") if m else "",
            "can_check_in": can_check_in,
            "check_in_id": str(m.id) if can_check_in else None,
        })
    return out
