"""«الزيارة الإشرافية» — WKA phase 2 (user decisions 2026-12-22, see
models.SupervisoryVisit).

* The executive director schedules a visit to a branch (date and time, in
  person or remote with an outside meeting link) — the branch's managers and
  regional managers are told. A scheduled visit may be cancelled.
* From its day on, the minutes and a score out of 100 are recorded — the
  minutes typed, or uploaded as a file (a PDF, or photos of the paper joined
  into one PDF), or both. Only a recorded visit counts; the month's score is
  the average of its recorded visits, and it is half of the final WKA score.
* «مكتب المدير التنفيذي» (WkaConfig.office, user decision 2026-12-23) may do all
  of this on the executive's behalf; the record shows who did it, and the
  executives are told. The score counts at once; an executive may correct it.
* The branch manager confirms the minutes or comments on them. After that only
  an executive may correct the record — the manager is then asked again. The
  month's edit window and its submission lock apply too.
* The sweep reminds the executive who scheduled a visit a day after it if no
  minutes were written, and tells the executives once a month about a branch
  without a recorded visit for two months.

Read access is the WKA month's membership. Notifications carry fixed titles.
"""
from datetime import timedelta

from django.db import IntegrityError, transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log
from apps.branch_audits.services import branch_manager_ids, executive_ids
from apps.notifications.services import notify

from . import services as s
from . import wka as w
from .models import MeetingNotice, SupervisoryVisit

REF = "branch_wka"
MAX_MINUTES = 6000
MAX_LINK = 500
OVERDUE_DAYS = 60
MODES = dict(SupervisoryVisit.MODES)


# --- reading --------------------------------------------------------------------------------

def link_of(v) -> str:
    return s.open_json(v.link_enc, "branch-visit-link", v.id, {"url": ""}).get("url", "")


def report_of(v) -> dict:
    data = s.open_json(v.report_enc, "branch-visit-report", v.id, {})
    return data if isinstance(data, dict) else {}


def response_text(v) -> str:
    return s.open_json(v.response_enc, "branch-visit-response", v.id, {"text": ""}).get("text", "")


def get_visit(user, visit_id) -> SupervisoryVisit:
    v = (SupervisoryVisit.objects.select_related("wka", "wka__branch", "branch", "created_by", "recorded_by",
                                                 "responded_by").filter(id=visit_id).first())
    if v is None or not w.is_member(user, v.wka):
        raise PermissionDenied("لست من المشاركين في تقييم هذا الفرع.")
    return v


def month_score(wka) -> tuple[float | None, str]:
    """The average score of the month's recorded visits."""
    scores = []
    for v in SupervisoryVisit.objects.filter(wka=wka, status="recorded"):
        score = report_of(v).get("score")
        if isinstance(score, (int, float)):
            scores.append(float(score))
    if not scores:
        return None, "لا توجد زيارة مسجلة بمحضر وتقييم هذا الشهر"
    shown = "، ".join(w.fmt(x) for x in scores)
    return sum(scores) / len(scores), (f"زيارة واحدة: {shown} من 100" if len(scores) == 1
                                       else f"متوسط {len(scores)} زيارات: {shown}")


def local_day(v):
    return s.local_today(v.scheduled_at)


def can_record(user, v, now=None) -> bool:
    return (not w.is_locked(v.wka) and v.status in ("scheduled", "recorded") and w.can_visit(user)
            and (v.response == "" or s.is_executive(user))
            and w.is_member(user, v.wka) and s.local_today(now) >= local_day(v) and w.is_editable(v.wka, now))


def can_respond(user, v, now=None) -> bool:
    return (not w.is_locked(v.wka) and v.status == "recorded" and v.response == "" and str(user.id) in set(branch_manager_ids(v.branch))
            and w.is_member(user, v.wka) and w.is_editable(v.wka, now))


def can_cancel(user, v, now=None) -> bool:
    return (not w.is_locked(v.wka) and v.status == "scheduled" and w.can_visit(user) and w.is_member(user, v.wka)
            and w.is_editable(v.wka, now))


def _ref(u):
    return None if u is None else {"id": str(u.id), "full_name": u.shown_name, "username": u.username}


def visit_dict(v, viewer, now=None) -> dict:
    from apps.correspondence.services import file_meta

    report = report_of(v) if v.status == "recorded" else {}
    return {
        "id": str(v.id),
        "scheduled_at": v.scheduled_at.isoformat(),
        "mode": v.mode,
        "link": link_of(v) if v.mode == "remote" else "",
        "status": v.status,
        "created_by": _ref(v.created_by),
        "minutes": report.get("minutes", ""),
        "score": report.get("score"),
        "recorded_at": v.recorded_at.isoformat() if v.recorded_at else None,
        "recorded_by": _ref(v.recorded_by),
        "minutes_file": file_meta(v.minutes_file) if v.status == "recorded" and v.minutes_file_id else None,
        "on_behalf": bool(v.recorded_by_id) and str(v.recorded_by_id) not in set(executive_ids()),
        "response": v.response,
        "response_text": response_text(v),
        "responded_at": v.responded_at.isoformat() if v.responded_at else None,
        "responded_by": _ref(v.responded_by),
        "can_record": can_record(viewer, v, now),
        "can_respond": can_respond(viewer, v, now),
        "can_cancel": can_cancel(viewer, v, now),
    }


def month_visits(wka, viewer, now=None) -> list[dict]:
    rows = (SupervisoryVisit.objects.filter(wka=wka).exclude(status="cancelled")
            .select_related("created_by", "recorded_by", "responded_by", "minutes_file").order_by("scheduled_at"))
    return [visit_dict(v, viewer, now) for v in rows]


def can_schedule(user, wka, now=None) -> bool:
    return not w.is_locked(wka) and w.can_visit(user) and w.is_member(user, wka) and w.is_editable(wka, now)


# --- actions --------------------------------------------------------------------------------

def _branch_people(branch) -> list[str]:
    return sorted(set(branch_manager_ids(branch)) | set(s.regional_ids(branch)))


def schedule(user, wka, *, at, mode: str, link: str = "", now=None) -> SupervisoryVisit:
    """A visit of `wka`'s branch on a day of `wka`'s month."""
    if not w.can_visit(user) or not w.is_member(user, wka):
        raise PermissionDenied("المدير التنفيذي أو مكتبه يحدد الزيارة الإشرافية.")
    if mode not in MODES:
        raise ValidationError({"mode": "حضوري أو عن بُعد."})
    link = str(link or "").strip()
    if mode == "remote" and link:
        if len(link) > MAX_LINK or not link.lower().startswith("https://") or any(c.isspace() for c in link):
            raise ValidationError({"link": "رابط الاجتماع يبدأ بـ https:// ومن غير مسافات."})
    if at is None:
        raise ValidationError({"at": "حدد موعد الزيارة."})
    if s.month_start(s.local_today(at)) != wka.month:
        raise ValidationError({"at": "موعد الزيارة يكون في شهر التقييم نفسه."})
    if not w.is_editable(wka, now):
        raise s.Conflict("انتهت مدة تعديل تقييم هذا الشهر.")
    if w.is_locked(wka):
        raise s.Conflict(w.LOCKED)
    v = SupervisoryVisit(wka=wka, branch=wka.branch, scheduled_at=at, mode=mode, created_by=user)
    if mode == "remote" and link:
        v.link_enc = vault.seal_json({"url": link}, purpose="branch-visit-link", owner=v.id)
    v.save(force_insert=True)
    notify(_branch_people(wka.branch), "branch_visit_scheduled", ref_type=REF, ref_id=wka.id, actor=user)
    log(actor=user, action="branch_visit_scheduled", target_type=REF, target_id=wka.id,
        metadata={"mode": mode, "link": bool(link) and mode == "remote"})
    return v


def _locked(v) -> SupervisoryVisit:
    return SupervisoryVisit.objects.select_for_update().select_related("wka", "branch").get(pk=v.pk)


def record(user, v, *, minutes: str, score, files=None, now=None) -> SupervisoryVisit:
    """`files` = [(data, name)]: the minutes as uploaded (several are joined
    into one PDF); without new files an earlier upload is kept."""
    from apps.approvals import receipts
    from apps.correspondence.services import store_blob

    minutes = s._clean(minutes, MAX_MINUTES)
    built = receipts.build(files, noun="محضر الزيارة", merged_name="محضر الزيارة الإشرافية")
    if not minutes and built is None and not v.minutes_file_id:
        raise ValidationError({"minutes": "ارفع ملف المحضر أو اكتبه."})
    try:
        score = float(str(score).translate(s._ARABIC_DIGITS).strip())
    except (TypeError, ValueError):
        raise ValidationError({"score": "التقييم رقم من 0 إلى 100."})
    if not (0 <= score <= 100):
        raise ValidationError({"score": "التقييم رقم من 0 إلى 100."})
    score = int(score) if score == int(score) else round(score, 1)
    with transaction.atomic():
        v = _locked(v)
        if not can_record(user, v, now):
            if v.status == "scheduled" and s.local_today(now) < local_day(v):
                raise ValidationError({"detail": "المحضر يُسجَّل من يوم الزيارة."})
            raise PermissionDenied("المدير التنفيذي أو مكتبه يسجّل المحضر، وبعد رد مدير الفرع يصححه المدير التنفيذي فقط.")
        if not minutes and built is None and not v.minutes_file_id:
            raise ValidationError({"minutes": "ارفع ملف المحضر أو اكتبه."})
        first = v.status == "scheduled"
        answered = v.response != ""
        fields = ["report_enc", "status", "recorded_at", "recorded_by"]
        if built is not None:
            data, name, mime, _count = built
            v.minutes_file = store_blob(user, data, name=name, mime=mime)
            fields.append("minutes_file")
        v.report_enc = vault.seal_json({"minutes": minutes, "score": score}, purpose="branch-visit-report", owner=v.id)
        v.status, v.recorded_at, v.recorded_by = "recorded", now or s._now(), user
        if answered:  # an executive's correction after the manager's answer: the manager reviews it again
            v.response, v.response_enc, v.responded_at, v.responded_by = "", None, None, None
            fields += ["response", "response_enc", "responded_at", "responded_by"]
        v.save(update_fields=fields)
    me = str(user.id)
    if first or answered:
        notify([u for u in branch_manager_ids(v.branch) if u != me], "branch_visit_recorded",
               ref_type=REF, ref_id=v.wka_id, actor=user)
    office = not s.is_executive(user)
    if office:
        notify([u for u in executive_ids() if u != me], "branch_visit_logged", ref_type=REF, ref_id=v.wka_id,
               actor=user)
    log(actor=user, action="branch_visit_recorded", target_type=REF, target_id=v.wka_id,
        metadata={"first": first, "file": built is not None, "office": office, "reopened": answered})
    return v


def respond(user, v, *, comment: str = "", now=None) -> SupervisoryVisit:
    comment = s._clean(comment, MAX_MINUTES)
    with transaction.atomic():
        v = _locked(v)
        if not can_respond(user, v, now):
            raise PermissionDenied("مدير الفرع يرد على محضر الزيارة بعد تسجيله، مرة واحدة.")
        v.response = "commented" if comment else "confirmed"
        v.response_enc = vault.seal_json({"text": comment}, purpose="branch-visit-response", owner=v.id) if comment else None
        v.responded_at, v.responded_by = now or s._now(), user
        v.save(update_fields=["response", "response_enc", "responded_at", "responded_by"])
    to = {str(u) for u in (v.recorded_by_id, v.created_by_id) if u}
    notify(sorted(to - {str(user.id)}), "branch_visit_answered", ref_type=REF, ref_id=v.wka_id, actor=user)
    log(actor=user, action="branch_visit_answered", target_type=REF, target_id=v.wka_id,
        metadata={"response": v.response})
    return v


def cancel(user, v, now=None) -> SupervisoryVisit:
    with transaction.atomic():
        v = _locked(v)
        if not can_cancel(user, v, now):
            raise PermissionDenied("المدير التنفيذي أو مكتبه يلغي الزيارة قبل تسجيل محضرها.")
        v.status, v.cancelled_at, v.cancelled_by = "cancelled", now or s._now(), user
        v.save(update_fields=["status", "cancelled_at", "cancelled_by"])
    notify(_branch_people(v.branch), "branch_visit_cancelled", ref_type=REF, ref_id=v.wka_id, actor=user)
    log(actor=user, action="branch_visit_cancelled", target_type=REF, target_id=v.wka_id, metadata={})
    return v


# --- the sweep --------------------------------------------------------------------------------

def sweep(now=None) -> dict:
    now = now or s._now()
    today = s.local_today(now)
    due = 0
    for v in SupervisoryVisit.objects.filter(status="scheduled", reminded_at__isnull=True,
                                             scheduled_at__lte=now - timedelta(days=1)):
        if SupervisoryVisit.objects.filter(pk=v.pk, reminded_at__isnull=True).update(reminded_at=now):
            notify([str(v.created_by_id)], "branch_visit_record_due", ref_type=REF, ref_id=v.wka_id)
            due += 1
    overdue = 0
    if now >= s.window(today)["start"]:
        since = today - timedelta(days=OVERDUE_DAYS)
        executives = sorted(set(executive_ids()) | set(w.office_ids()))
        for site in s.enabled_sites():
            if not executives or site.enabled_since is None or site.enabled_since > since:
                continue
            if MeetingNotice.objects.filter(branch_id=site.branch_id, date=s.month_start(today), kind="visit").exists():
                continue
            if SupervisoryVisit.objects.filter(branch_id=site.branch_id, status="recorded",
                                               scheduled_at__gte=s.at_minutes(since, 0)).exists():
                continue
            try:
                with transaction.atomic():
                    MeetingNotice.objects.create(branch_id=site.branch_id, date=s.month_start(today), kind="visit")
            except IntegrityError:
                continue
            wka = w._ensure(site.branch, today, now)
            notify(executives, "branch_visit_overdue", ref_type=REF, ref_id=wka.id)
            overdue += 1
    return {"visit_record_due": due, "visit_overdue": overdue}
