"""«التقرير الشامل الأسبوعي» and the minutes' «توصيات ومتابعات» (user decision
2026-12-22, from the meeting minutes of the same day).

* A week starts on Saturday. Its report is built from the branch's minutes of
  that week: each day's status, the department reports' totals (numbers summed,
  yes/no counted, text listed by day), the decisions, the manager's directives,
  and the follow-up items.
* «نسبة الإنجاز» = follow-ups done by the end of the week ÷ those of the week
  (written that week, plus those still open from before it), dropped ones not
  counted.
* The branch manager adds their notes (sealed) and submits it by the next
  Saturday; past that it is marked late. Submitting freezes the counts and tells
  the executives, the regional managers and the quality follow-up (fixed title).
* Read access: a member of at least one of the branch's meetings that week —
  participation, never a role-wide view. The overview of branches is counts
  only (who may see the monthly report).
"""
from datetime import date, timedelta

from django.db import IntegrityError, transaction
from django.db.models import Q
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log
from apps.branch_audits.services import branch_manager_ids
from apps.notifications.services import notify
from apps.org.models import Branch

from . import services as s
from .models import (
    BranchMeeting,
    MeetingAction,
    MeetingItem,
    MeetingMember,
    MeetingNotice,
    WeeklyReport,
)

REF = "branch_weekly"
SATURDAY = 5  # Monday = 0
MAX_ACTION = 1000
MAX_NOTES = 6000
DONE_STATUSES = ("held", "partial", "weak")


def week_of(day: date) -> date:
    return day - timedelta(days=(day.weekday() - SATURDAY) % 7)


def week_days(start: date) -> list[date]:
    return [start + timedelta(days=i) for i in range(7)]


def deadline(start: date) -> date:
    """The day the report is due: the next Saturday (inclusive)."""
    return start + timedelta(days=7)


def submit_from(start: date, cfg=None) -> date:
    """The week's last working day — the report may be submitted from then."""
    working = [d for d in week_days(start) if s.is_working_day(d, cfg)]
    return working[-1] if working else start + timedelta(days=6)


# --- follow-up items («توصيات ومتابعات») ------------------------------------------------

def action_text(action) -> str:
    return s.open_json(action.body_enc, "branch-meeting-action", action.id, {"text": ""}).get("text", "")


def can_add_action(user, meeting, now=None) -> bool:
    return meeting.manager_id == user.id and s.is_open(meeting, now)


def can_settle_action(user, action) -> bool:
    """Done / reopen: the branch's manager, or the head of the item's department."""
    if str(action.branch_id) in s.managed_branch_ids(user):
        return True
    return bool(action.department) and action.department in s.headed_departments(user, action.branch)


def add_action(user, meeting, *, text: str, department: str = "", now=None) -> MeetingAction:
    if not can_add_action(user, meeting, now):
        raise PermissionDenied("مدير الفرع يكتب التوصيات والمحضر مفتوح.")
    text = s._clean(text, MAX_ACTION)
    if not text:
        raise ValidationError({"text": "اكتب التوصية."})
    if department and department not in s.DEPT_LABEL:
        raise ValidationError({"department": "قسم غير معروف."})
    action = MeetingAction(meeting=meeting, branch=meeting.branch, department=department, created_by=user)
    action.body_enc = vault.seal_json({"text": text}, purpose="branch-meeting-action", owner=action.id)
    action.save()
    log(actor=user, action="branch_meeting_action_added", target_type=s.REF, target_id=meeting.id,
        metadata={"department": department})
    return action


def settle_action(user, action_id, *, status: str, now=None) -> MeetingAction:
    action = MeetingAction.objects.select_related("branch", "meeting").filter(id=action_id).first()
    if action is None:
        raise PermissionDenied("لست من المشاركين في هذا الاجتماع.")
    if status not in ("open", "done", "dropped"):
        raise ValidationError({"status": "حالة غير معروفة."})
    manager = str(action.branch_id) in s.managed_branch_ids(user)
    if status in ("open", "dropped") and not manager:
        raise PermissionDenied("مدير الفرع يلغي التوصية أو يعيد فتحها.")
    if not can_settle_action(user, action):
        raise PermissionDenied("مدير الفرع أو رئيس القسم المعني يعلّم التوصية «تمت».")
    if action.status == status:
        return action
    action.status = status
    action.done_at, action.done_by = ((now or s._now()), user) if status == "done" else (None, None)
    action.save(update_fields=["status", "done_at", "done_by"])
    log(actor=user, action=f"branch_meeting_action_{status}", target_type=s.REF, target_id=action.meeting_id,
        metadata={"department": action.department})
    return action


def meeting_actions(meeting, now=None) -> list[MeetingAction]:
    """This meeting's items, and — while it is open — the branch's items still
    open from earlier days (carried until done)."""
    q = Q(meeting=meeting)
    if s.is_open(meeting, now):
        q |= Q(branch_id=meeting.branch_id, status="open", meeting__date__lt=meeting.date)
    return list(MeetingAction.objects.filter(q).select_related("meeting", "branch", "created_by", "done_by")
                .order_by("meeting__date", "created_at"))


# --- the weekly report ------------------------------------------------------------------------

def can_view(user, branch, start: date) -> bool:
    return MeetingMember.objects.filter(
        user=user, meeting__branch=branch, meeting__date__gte=start, meeting__date__lt=start + timedelta(days=7),
    ).exists()


def get_report(user, *, report_id=None, branch_id=None, week=None) -> WeeklyReport:
    if report_id:
        report = WeeklyReport.objects.select_related("branch", "branch__institute", "submitted_by").filter(id=report_id).first()
    else:
        branch = Branch.objects.filter(id=branch_id).select_related("institute").first() if branch_id else None
        if branch is None or week is None:
            raise ValidationError({"branch": "اختر الفرع والأسبوع."})
        start = week_of(week)
        if not can_view(user, branch, start):
            raise PermissionDenied("لست من المشاركين في اجتماعات هذا الفرع هذا الأسبوع.")
        report, _ = WeeklyReport.objects.get_or_create(branch=branch, week_start=start)
    if report is None or not can_view(user, report.branch, report.week_start):
        raise PermissionDenied("لست من المشاركين في اجتماعات هذا الفرع هذا الأسبوع.")
    return report


def notes_text(report) -> str:
    return s.open_json(report.notes_enc, "branch-weekly-notes", report.id, {"text": ""}).get("text", "")


def _week_actions(branch, start: date):
    """The week's follow-ups: written in it, or still open (or settled within it)
    from before it."""
    end = start + timedelta(days=7)
    rows = MeetingAction.objects.filter(branch=branch).filter(
        Q(meeting__date__gte=start, meeting__date__lt=end)
        | Q(meeting__date__lt=start) & (Q(status="open") | Q(done_at__gte=s.at_minutes(start, 0)))
    )
    return list(rows.select_related("meeting", "done_by").order_by("meeting__date", "created_at"))


def achievement(branch, start: date, actions=None) -> tuple[int, int]:
    """(done by the end of the week, counted) — dropped ones left out."""
    end_at = s.at_minutes(start + timedelta(days=7), 0)
    counted = [a for a in (actions if actions is not None else _week_actions(branch, start)) if a.status != "dropped"]
    done = sum(1 for a in counted if a.status == "done" and a.done_at and a.done_at < end_at)
    return done, len(counted)


def _rate(done, total):
    return round(100 * done / total) if total else None


NONE_STREAK_FLAG = 5     # «مفيش جديد» this many reports in a row on one box = flagged in the reports


def _totals(items_by_day) -> list[dict]:
    """Per department: number fields summed, yes/no counted, text by day; each
    box's files by day, its «مفيش جديد» days with their reasons, the days it was
    left empty, and the longest run of «مفيش جديد» in a row."""
    out: dict[str, dict] = {}
    items_by_day = sorted(items_by_day, key=lambda x: x[0])
    metas = s.item_file_metas([item for _, item in items_by_day])
    empty: dict[tuple, int] = {}
    runs: dict[tuple, int] = {}
    for day, item in items_by_day:
        dept = out.setdefault(item.department, {"department": item.department, "label": s.DEPT_LABEL[item.department],
                                                "days": 0, "approved": 0, "fields": {}})
        dept["days"] += 1
        dept["approved"] += int(item.approved_at is not None)
        for v in s.item_values(item):
            key = v.get("field_id") or v.get("label")
            box = [metas[i] for i in v.get("files") or [] if i in metas]
            run_key = (item.department, key)
            runs[run_key] = runs.get(run_key, 0) + 1 if v.get("none") else 0
            if not v.get("value") and not box and not v.get("none"):
                empty[run_key] = empty.get(run_key, 0) + 1
                continue
            f = dept["fields"].setdefault(key, {"label": v.get("label", ""), "kind": v.get("kind", "text"),
                                               "sum": 0.0, "count": 0, "yes": 0, "no": 0, "entries": [], "files": [],
                                               "none": 0, "none_reasons": {}, "none_run": 0})
            f["label"] = v.get("label", f["label"])
            f["files"] += [{"date": day.isoformat(), **meta} for meta in box]
            if v.get("none"):
                f["none"] += 1
                f["none_reasons"][v["none"]] = f["none_reasons"].get(v["none"], 0) + 1
                f["none_run"] = max(f["none_run"], runs[run_key])
                continue
            if not v.get("value"):
                continue
            f["count"] += 1
            if f["kind"] == "number":
                try:
                    f["sum"] += float(v["value"])
                except ValueError:
                    pass
            elif f["kind"] == "yesno":
                f["yes" if v["value"] == "yes" else "no"] += 1
            else:
                f["entries"].append({"date": day.isoformat(), "value": v["value"]})
    rows = []
    for key, _ in s.DEPARTMENTS:
        if key not in out:
            continue
        dept = out[key]
        fields = []
        for fkey, f in dept["fields"].items():
            total = f["sum"]
            fields.append({"label": f["label"], "kind": f["kind"], "count": f["count"],
                           "sum": (int(total) if total == int(total) else round(total, 2)) if f["kind"] == "number" else None,
                           "yes": f["yes"], "no": f["no"], "entries": f["entries"] if f["kind"] == "text" else [],
                           "files": f["files"],
                           "none": f["none"], "none_reasons": f["none_reasons"],
                           "empty": empty.get((key, fkey), 0),
                           "none_run": f["none_run"], "none_flag": f["none_run"] >= NONE_STREAK_FLAG})
        rows.append({**{k: dept[k] for k in ("department", "label", "days", "approved")}, "fields": fields})
    return rows


def report_payload(report, viewer, now=None) -> dict:
    now = now or s._now()
    cfg = s.config()
    branch, start = report.branch, report.week_start
    days = week_days(start)
    meetings = {m.date: m for m in BranchMeeting.objects.filter(branch=branch, date__gte=start, date__lt=start + timedelta(days=7))}
    member_of = set(MeetingMember.objects.filter(user=viewer, meeting__in=list(meetings.values()))
                    .values_list("meeting_id", flat=True))
    today = s.local_today(now)
    site = s.site_of(branch)
    since = site.enabled_since if site and site.enabled_since else start
    day_rows, working = [], 0
    for d in days:
        m = meetings.get(d)
        working_day = s.is_working_day(d, cfg) and (d >= since or m is not None)
        if working_day and (d < today or m is not None and m.status != "open"):
            working += 1
        day_rows.append({
            "date": d.isoformat(),
            "working": working_day,
            "status": m.status if m else ("off" if not working_day else "upcoming" if d >= today else "none"),
            "meeting_id": str(m.id) if m and m.id in member_of else None,
            "mode": m.mode if m else "",
            "absent": len(m.absent_ids or []) if m else 0,
            "proofs": m.proofs if m else 0,
        })
    by = {k: sum(1 for m in meetings.values() if m.status == k) for k in ("held", "partial", "weak", "missed", "exempt")}
    held = sum(by[k] for k in DONE_STATUSES)
    counted_days = working - by["exempt"]
    items = list(MeetingItem.objects.filter(meeting__in=list(meetings.values())).select_related("meeting")
                 .order_by("meeting__date"))
    actions = _week_actions(branch, start)
    if report.submitted_at is not None and report.actions_total is not None:
        done, total = report.actions_done or 0, report.actions_total
    else:
        done, total = achievement(branch, start, actions)
    managers = set(branch_manager_ids(branch))
    is_manager = str(viewer.id) in managers
    return {
        "id": str(report.id),
        "branch": {"id": str(branch.id), "name": branch.name, "institute": branch.institute.name},
        "week_start": start.isoformat(),
        "week_end": (start + timedelta(days=6)).isoformat(),
        "deadline": deadline(start).isoformat(),
        "days": day_rows,
        "counts": {**by, "working_days": counted_days if counted_days > 0 else 0},
        "meetings_rate": _rate(held, counted_days) if counted_days > 0 else None,
        "departments": _totals([(i.meeting.date, i) for i in items]),
        "decisions": [{"date": m.date.isoformat(), "text": s.decisions_text(m)} for d, m in sorted(meetings.items())
                      if s.decisions_text(m)],
        "directives": [{"date": i.meeting.date.isoformat(), "department": i.department, "label": s.DEPT_LABEL[i.department],
                        "text": s.review_text(i)} for i in items if i.review_enc],
        "actions": [{
            "id": str(a.id), "date": a.meeting.date.isoformat(), "department": a.department,
            "text": action_text(a), "status": a.status, "done_at": a.done_at.isoformat() if a.done_at else None,
            "carried": a.meeting.date < start,
        } for a in actions],
        "actions_done": done,
        "actions_total": total,
        "achievement": _rate(done, total),
        "notes": notes_text(report),
        "submitted_at": report.submitted_at.isoformat() if report.submitted_at else None,
        "submitted_by": None if report.submitted_by is None else {
            "id": str(report.submitted_by.id), "full_name": report.submitted_by.shown_name,
            "username": report.submitted_by.username},
        "late": report.late or (report.submitted_at is None and today > deadline(start)),
        "can_edit": is_manager and report.submitted_at is None,
        "can_submit": is_manager and report.submitted_at is None and today >= submit_from(start, cfg),
        "submit_from": submit_from(start, cfg).isoformat(),
        "evaluation": week_eval.evaluate(branch, start, now, cfg),
    }


def save_notes(user, report, text: str) -> WeeklyReport:
    if str(user.id) not in set(branch_manager_ids(report.branch)):
        raise PermissionDenied("مدير الفرع يكتب ملاحظات التقرير الأسبوعي.")
    if report.submitted_at is not None:
        raise s.Conflict("سُلّم التقرير بالفعل.")
    text = s._clean(text, MAX_NOTES)
    report.notes_enc = vault.seal_json({"text": text}, purpose="branch-weekly-notes", owner=report.id) if text else None
    report.save(update_fields=["notes_enc"])
    log(actor=user, action="branch_weekly_notes", target_type=REF, target_id=report.id, metadata={"empty": not text})
    return report


def submit(user, report, now=None) -> WeeklyReport:
    now = now or s._now()
    if str(user.id) not in set(branch_manager_ids(report.branch)):
        raise PermissionDenied("مدير الفرع يسلّم التقرير الأسبوعي.")
    today = s.local_today(now)
    if today < submit_from(report.week_start):
        raise ValidationError({"detail": "يُسلَّم التقرير من آخر يوم عمل في الأسبوع."})
    with transaction.atomic():
        report = WeeklyReport.objects.select_for_update().select_related("branch").get(pk=report.pk)
        if report.submitted_at is not None:
            raise s.Conflict("سُلّم التقرير بالفعل.")
        done, total = achievement(report.branch, report.week_start)
        report.submitted_at, report.submitted_by = now, user
        report.late = today > deadline(report.week_start)
        report.actions_done, report.actions_total = done, total
        report.save(update_fields=["submitted_at", "submitted_by", "late", "actions_done", "actions_total"])
    to = (set(s._watchers(report.branch)) | set(s.quality_ids(report.branch))) - {str(user.id)}
    to = {uid for uid in to if MeetingMember.objects.filter(
        user_id=uid, meeting__branch=report.branch, meeting__date__gte=report.week_start,
        meeting__date__lt=report.week_start + timedelta(days=7)).exists()}
    notify(sorted(to), "branch_weekly_submitted", ref_type=REF, ref_id=report.id, actor=user)
    log(actor=user, action="branch_weekly_submitted", target_type=REF, target_id=report.id,
        metadata={"late": report.late, "actions_done": done, "actions_total": total})
    return report


def overview(user, *, week: date, now=None) -> list[dict]:
    """Per branch the viewer may report on: counts only, and the report's id."""
    if not s.can_report(user):
        raise PermissionDenied("للمديرين والمدير التنفيذي والمسؤول فقط.")
    now = now or s._now()
    cfg = s.config()
    start = week_of(week)
    end = start + timedelta(days=7)
    today = s.local_today(now)
    allowed = s.report_branch_ids(user)
    rows = []
    for site in s.enabled_sites().order_by("branch__institute__name", "branch__name"):
        b = site.branch
        if allowed is not None and str(b.id) not in allowed:
            continue
        meetings = list(BranchMeeting.objects.filter(branch=b, date__gte=start, date__lt=end))
        if not meetings:
            continue
        report, _ = WeeklyReport.objects.get_or_create(branch=b, week_start=start)
        working = sum(1 for d in week_days(start) if s.is_working_day(d, cfg)
                      and (d < today or any(m.date == d and m.status != "open" for m in meetings))
                      and d >= (site.enabled_since or d))
        exempt = sum(1 for m in meetings if m.status == "exempt")
        held = sum(1 for m in meetings if m.status in DONE_STATUSES)
        if report.submitted_at is not None and report.actions_total is not None:
            done, total = report.actions_done or 0, report.actions_total
        else:
            done, total = achievement(b, start)
        rows.append({
            "branch": {"id": str(b.id), "name": b.name, "institute": b.institute.name},
            "report_id": str(report.id) if can_view(user, b, start) else None,
            "held": held,
            "working_days": max(0, working - exempt),
            "meetings_rate": _rate(held, working - exempt) if working - exempt > 0 else None,
            "actions_done": done,
            "actions_total": total,
            "achievement": _rate(done, total),
            "submitted_at": report.submitted_at.isoformat() if report.submitted_at else None,
            "late": report.late or (report.submitted_at is None and today > deadline(start)),
            "score": week_eval.evaluate(b, start, now, cfg)["score"],
        })
    return rows


def sweep(now=None) -> int:
    """On the due Saturday, once: remind the managers whose last week's report is
    not submitted yet."""
    now = now or s._now()
    today = s.local_today(now)
    if today.weekday() != SATURDAY or now < s.window(today)["start"]:
        return 0
    start = today - timedelta(days=7)
    sent = 0
    for site in s.enabled_sites():
        branch = site.branch
        managers = branch_manager_ids(branch)
        if not managers or not BranchMeeting.objects.filter(branch=branch, date__gte=start, date__lt=today).exists():
            continue
        report, _ = WeeklyReport.objects.get_or_create(branch=branch, week_start=start)
        if report.submitted_at is not None:
            continue
        try:
            with transaction.atomic():
                MeetingNotice.objects.create(branch=branch, date=today, kind="weekly")
        except IntegrityError:
            continue
        notify(managers, "branch_weekly_due", ref_type=REF, ref_id=report.id)
        sent += 1
    return sent


from . import week_eval  # noqa: E402 — it imports this module
