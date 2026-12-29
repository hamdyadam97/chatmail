"""«تقييم الأسبوع» — the branch manager's weekly score (user decision 2026-12-23,
«كمل بترتيب»; the weights proposed then, editable by the executive director).

Computed from the records, nothing typed in:

* الاجتماعات اليومية (30): meetings held ÷ the week's working days (exempt ones out).
* تقارير الأقسام (20): the departments' reports written in the held meetings ÷
  the departments each meeting shows.
* التوصيات (25): follow-ups done by the end of the week ÷ the week's (as the
  weekly report counts them) — once the week is over.
* التقرير الأسبوعي (15): on time 100, late 50, missing past its day 0; left out
  until it is due.
* زيارات الفصول (10): the week's class visits ÷ a quarter of the month's need
  (trainers × visits each), up to 100; left out for a branch without trainers.

A part without data is left out and the others are re-weighted. The sweep warns
the regional managers, the executives and the quality follow-up once a week
when last week's score is under the line, or when it fell two weeks running —
the fixed title only, linking the weekly report (which they read as members of
the week's meetings).
"""
import math
from datetime import timedelta

from django.db import IntegrityError, transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.audit.services import log
from apps.branch_audits.services import executive_ids
from apps.notifications.services import notify

from . import services as s
from .models import BranchMeeting, ClassVisit, DepartmentHead, MeetingItem, MeetingNotice, Trainer, WeeklyReport
from .weekly import DONE_STATUSES, REF, achievement, deadline, week_days, week_of

PARTS = [
    ("meetings", "الاجتماعات اليومية", 30),
    ("reports", "تقارير الأقسام", 20),
    ("follow_ups", "التوصيات المنفذة", 25),
    ("weekly", "التقرير الأسبوعي في ميعاده", 15),
    ("classes", "زيارات الفصول", 10),
]
LABELS = {k: label for k, label, _w in PARTS}
ALERT = 70
SUNDAY = 6


def weights(cfg=None) -> dict[str, int]:
    saved = (cfg or s.config()).week_weights or {}
    return {k: int(saved.get(k, w)) if isinstance(saved.get(k, w), (int, float)) else w for k, _l, w in PARTS}


def alert_line(cfg=None) -> int:
    return (cfg or s.config()).week_alert or ALERT


def save_config(actor, *, weights_=None, alert=None) -> dict:
    if not s.can_manage(actor):
        raise PermissionDenied("أوزان تقييم الأسبوع يعدّلها المدير التنفيذي.")
    cfg = s.config()
    if weights_ is not None:
        if not isinstance(weights_, dict):
            raise ValidationError({"weights": "قيم غير صالحة."})
        clean = {}
        for k, _l, w in PARTS:
            raw = weights_.get(k, weights(cfg)[k])
            try:
                n = int(raw)
            except (TypeError, ValueError):
                raise ValidationError({"weights": f"وزن «{LABELS[k]}» عدد صحيح."})
            if not 0 <= n <= 100:
                raise ValidationError({"weights": "كل وزن من 0 إلى 100."})
            clean[k] = n
        if not sum(clean.values()):
            raise ValidationError({"weights": "لازم بند واحد على الأقل له وزن."})
        cfg.week_weights = clean
    if alert is not None:
        try:
            n = int(alert)
        except (TypeError, ValueError):
            raise ValidationError({"alert": "عدد صحيح."})
        if not 1 <= n <= 100:
            raise ValidationError({"alert": "من 1 إلى 100."})
        cfg.week_alert = n
    cfg.save()
    log(actor=actor, action="branch_week_eval_config", target_type="branch_meeting_config", target_id=None,
        metadata={"weights": sum(weights(cfg).values()), "alert": alert_line(cfg)})
    return {"weights": weights(cfg), "alert": alert_line(cfg)}


def _pct(done, total):
    return None if not total else min(done / total, 1) * 100


def _classes(branch, start, end) -> tuple[float | None, str]:
    from .class_visits import target

    start_at, end_at = s.at_minutes(start, 0), s.at_minutes(end, 0)
    trainers = [t for t in Trainer.objects.filter(branch=branch, created_at__lt=end_at)
                if t.removed_at is None or t.removed_at >= start_at]
    if not trainers:
        return None, "لا مدربين مسجلين"
    need = max(1, math.ceil(len(trainers) * target() / 4))
    done = ClassVisit.objects.filter(branch=branch, date__gte=start, date__lt=end).count()
    return _pct(done, need), f"{done} زيارة من {need} مطلوبة هذا الأسبوع (ربع المطلوب في الشهر)"


def expected_departments(branch, written, headed) -> list[str]:
    """The departments a held meeting expects a report from. «القسم الإداري»
    (2026-12-28) counts only where it has a head (or wrote) — a branch is not
    marked down before the administrator names one."""
    return [k for k in s.shown_departments(branch, written) if k != "general" or k in headed or k in written]


def evaluate(branch, start, now=None, cfg=None) -> dict:
    """{"score", "parts": [{key, label, weight, pct, detail}], "line"} for the week."""
    now = now or s._now()
    cfg = cfg or s.config()
    start = week_of(start)
    end = start + timedelta(days=7)
    today = s.local_today(now)
    site = s.site_of(branch)
    since = site.enabled_since if site and site.enabled_since else start
    meetings = list(BranchMeeting.objects.filter(branch=branch, date__gte=start, date__lt=end))
    by_day = {m.date: m for m in meetings}
    working = sum(1 for d in week_days(start) if s.is_working_day(d, cfg) and (d >= since or d in by_day)
                  and (d < today or d in by_day and by_day[d].status != "open"))
    exempt = sum(1 for m in meetings if m.status == "exempt")
    held = [m for m in meetings if m.status in DONE_STATUSES]
    parts = {}
    counted = working - exempt
    parts["meetings"] = (_pct(len(held), counted), f"{len(held)} اجتماع من {max(counted, 0)} يوم عمل")

    items = {}
    for i in MeetingItem.objects.filter(meeting__in=held).values_list("meeting_id", "department"):
        items.setdefault(i[0], set()).add(i[1])
    expected = written = 0
    headed = set(DepartmentHead.objects.filter(branch=branch).values_list("department", flat=True))
    for m in held:
        shown = expected_departments(branch, items.get(m.id, set()), headed)
        expected += len(shown)
        written += len(items.get(m.id, set()) & set(shown))
    parts["reports"] = (_pct(written, expected), f"{written} تقرير قسم من {expected}" if expected else "لا اجتماعات منعقدة")

    report = WeeklyReport.objects.filter(branch=branch, week_start=start).first()
    if today < end:
        parts["follow_ups"] = (None, "بتتحسب لما الأسبوع يخلص")
    else:
        if report and report.submitted_at is not None and report.actions_total is not None:
            done, total = report.actions_done or 0, report.actions_total
        else:
            done, total = achievement(branch, start)
        parts["follow_ups"] = (_pct(done, total), f"{done} توصية منفذة من {total}" if total else "لا توصيات")

    if report and report.submitted_at is not None:
        parts["weekly"] = (50.0 if report.late else 100.0, "سُلّم متأخرًا" if report.late else "سُلّم في ميعاده")
    elif today > deadline(start) and held:
        parts["weekly"] = (0.0, "لم يُسلّم")
    else:
        parts["weekly"] = (None, "لسه ما جاش ميعاده")

    parts["classes"] = _classes(branch, start, end)

    w = weights(cfg)
    before = site is None or end <= since  # not followed yet that week
    rows, total_w, total = [], 0, 0.0
    for k, label, _d in PARTS:
        pct, detail = parts[k]
        rows.append({"key": k, "label": label, "weight": w[k], "pct": None if pct is None else round(pct, 1),
                     "detail": detail})
        if pct is not None and w[k] and not before:
            total_w += w[k]
            total += pct * w[k]
    return {"score": round(total / total_w, 1) if total_w else None, "parts": rows, "line": alert_line(cfg),
            "week_start": start.isoformat()}


def alert_of(branch, start, now=None, cfg=None) -> str:
    """'low' under the line, 'falling' after two drops in a row, else ''."""
    cfg = cfg or s.config()
    now_ev = evaluate(branch, start, now, cfg)["score"]
    if now_ev is None:
        return ""
    if now_ev < alert_line(cfg):
        return "low"
    before = [evaluate(branch, start - timedelta(days=7 * n), now, cfg)["score"] for n in (1, 2)]
    if None not in before and now_ev < before[0] < before[1]:
        return "falling"
    return ""


def sweep(now=None) -> int:
    """On Sunday, once a branch: the alert on last week's score (its report was due Saturday)."""
    now = now or s._now()
    today = s.local_today(now)
    if today.weekday() != SUNDAY or now < s.window(today)["start"]:
        return 0
    start = today - timedelta(days=8)
    cfg = s.config()
    sent = 0
    for site in s.enabled_sites().select_related("branch"):
        branch = site.branch
        if MeetingNotice.objects.filter(branch=branch, date=today, kind="weeklow").exists():
            continue
        if not BranchMeeting.objects.filter(branch=branch, date__gte=start, date__lt=start + timedelta(days=7)).exists():
            continue
        kind = alert_of(branch, start, now, cfg)
        if not kind:
            continue
        try:
            with transaction.atomic():
                MeetingNotice.objects.create(branch=branch, date=today, kind="weeklow")
        except IntegrityError:
            continue
        report, _ = WeeklyReport.objects.get_or_create(branch=branch, week_start=start)
        to = sorted(set(s.regional_ids(branch)) | set(executive_ids()) | set(s.quality_ids(branch)))
        if to:
            notify(to, "branch_week_low", ref_type=REF, ref_id=report.id)
        log(actor=None, action="branch_week_alert", target_type=REF, target_id=report.id,
            metadata={"falling": kind == "falling", "notified": len(to)})
        sent += 1
    return sent
