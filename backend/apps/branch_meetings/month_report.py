"""«تقرير الشهر المفصّل» and «التسويق حسب البرنامج» (user decision 2026-12-28).

* The month of one branch in detail: every recommendation with how it went
  (done on which day and after how many days, open for how many days, dropped,
  the «إنشاء مهمة» order on it), the department reports' totals, the decisions
  and the manager's directives, day by day with links to the minutes.
* Read access is participation: a member of at least one of the branch's
  meetings that month. The branch manager, the executives, the regional managers
  and the quality follow-up see the whole month; a department head sees their own
  department only (user decision: «رؤساء الأقسام بيشوفوا قسمه»). A witness sees
  the minutes they joined, not this report.
* Marketing programmes: the administrators keep the list; each programme has
  two number fields on the daily marketing report (inquiries, registered). The
  branch manager or the executive sets the month's registration target per
  programme (sealed). The rates: target achieved, conversion (registered ÷
  inquiries), the change from last month and, for the running month, the
  projection at the same pace.
"""
from datetime import date, timedelta

from django.db import transaction
from django.db.models import Q
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log

from . import services as s
from .models import BranchMeeting, MeetingAction, MeetingHoliday, MeetingItem, MeetingMember, ProgramTarget, ReportField

METRICS = [("inquiries", "الاستفسارات"), ("registered", "المسجلين")]
MAX_PROGRAMS = 12
MAX_PROGRAM_LABEL = 60
MAX_TARGET = 100_000
OVERDUE_DAYS = 7          # an open recommendation older than this shows red
FULL_ROLES = ("manager", "executive", "regional", "quality")


# --- the programmes ------------------------------------------------------------------------------

def programs(cfg=None) -> list[dict]:
    cfg = cfg or s.config()
    return [p for p in (cfg.programs or []) if isinstance(p, dict) and p.get("key") and p.get("label")]


def _field_label(label: str, metric: str) -> str:
    return f"{label} — {dict(METRICS)[metric]}"


def save_programs(actor, items) -> list[dict]:
    """`items`: [{key?, label}] in order. A programme keeps its key (and so its
    past figures); a new one gets two fields; a removed one's fields are hidden
    from new reports, past reports keep them."""
    if not s.can_manage(actor):
        raise PermissionDenied("برامج التسويق يحددها المسؤول والمدير التنفيذي.")
    if not isinstance(items, list) or len(items) > MAX_PROGRAMS:
        raise ValidationError({"programs": f"حتى {MAX_PROGRAMS} برنامج."})
    cfg = s.config()
    old = {p["key"]: p for p in programs(cfg)}
    used = set(ReportField.objects.exclude(program="").values_list("program", flat=True)) | set(old)
    clean, labels = [], set()
    for raw in items:
        label = " ".join(str((raw or {}).get("label", "")).split())[:MAX_PROGRAM_LABEL] if isinstance(raw, dict) else ""
        if not label:
            raise ValidationError({"programs": "اكتب اسم البرنامج."})
        if label in labels:
            raise ValidationError({"programs": f"«{label}» مكرر."})
        labels.add(label)
        key = str(raw.get("key") or "")
        if key not in old or any(c["key"] == key for c in clean):
            n = len(used) + 1
            key = f"p{n}"
            while key in used:
                n += 1
                key = f"p{n}"
            used.add(key)
        clean.append({"key": key, "label": label})
    now = s._now()
    with transaction.atomic():
        live = {(f.program, f.metric): f for f in ReportField.objects.select_for_update()
                .filter(department="marketing", branch__isnull=True, active=True).exclude(program="")}
        last = max(ReportField.objects.filter(department="marketing", branch__isnull=True)
                   .values_list("order", flat=True), default=0)
        keep = {c["key"] for c in clean}
        for (program, _metric), f in live.items():
            if program not in keep:
                f.active, f.removed_by, f.removed_at = False, actor, now
                f.save(update_fields=["active", "removed_by", "removed_at"])
        for c in clean:
            for metric, _name in METRICS:
                label = _field_label(c["label"], metric)
                f = live.get((c["key"], metric))
                if f is None:
                    last += 1
                    ReportField.objects.create(department="marketing", label=label, kind="number", order=last,
                                               program=c["key"], metric=metric, created_by=actor)
                elif f.label != label:
                    f.label = label
                    f.save(update_fields=["label"])
        cfg.programs = clean
        cfg.save(update_fields=["programs", "updated_at"])
    log(actor=actor, action="branch_meeting_programs", target_type="branch_meeting_config", target_id=None,
        metadata={"programs": len(clean), "added": len(keep - set(old)), "removed": len(set(old) - keep)})
    return clean


# --- targets -------------------------------------------------------------------------------------

def can_target(user, branch) -> bool:
    return str(branch.id) in s.managed_branch_ids(user) or s.is_executive(user)


def targets(branch, month: date) -> dict:
    row = ProgramTarget.objects.filter(branch=branch, month=s.month_start(month)).first()
    data = s.open_json(row.targets_enc, "branch-program-target", row.id, {}) if row else {}
    return {k: v for k, v in data.items() if isinstance(v, int) and v > 0} if isinstance(data, dict) else {}


def save_targets(user, branch, month: date, values, now=None) -> dict:
    """`values`: {programme key: number | null}. The running month and the next
    one — a past month stays as it was."""
    if not can_target(user, branch):
        raise PermissionDenied("مدير الفرع أو المدير التنفيذي يحدد المستهدف.")
    first = s.month_start(month)
    this = s.month_start(s.local_today(now))
    if first < this or first > s.next_month(this):
        raise ValidationError({"month": "المستهدف للشهر الحالي أو الشهر الجاي."})
    if not isinstance(values, dict):
        raise ValidationError({"targets": "قائمة غير صالحة."})
    known = {p["key"] for p in programs()}
    clean = {}
    for key, raw in values.items():
        if key not in known:
            raise ValidationError({"targets": "برنامج غير معروف."})
        if raw in (None, ""):
            continue
        try:
            n = int(str(raw).translate(s._ARABIC_DIGITS))
        except ValueError:
            raise ValidationError({"targets": "المستهدف رقم صحيح."})
        if not 0 <= n <= MAX_TARGET:
            raise ValidationError({"targets": f"المستهدف من 0 إلى {MAX_TARGET}."})
        if n:
            clean[key] = n
    with transaction.atomic():
        row = ProgramTarget.objects.select_for_update().filter(branch=branch, month=first).first()
        if row is None:
            row = ProgramTarget(branch=branch, month=first, set_by=user)
        row.set_by = user
        row.targets_enc = vault.seal_json(clean, purpose="branch-program-target", owner=row.id)
        row.save()
    log(actor=user, action="branch_program_targets", target_type="branch_program_target", target_id=row.id,
        metadata={"programs": len(clean)})
    return clean


# --- figures -------------------------------------------------------------------------------------

def _program_fields() -> dict[str, tuple[str, str]]:
    """{field id: (programme, metric)} — removed fields too, for past reports."""
    return {str(f["id"]): (f["program"], f["metric"]) for f in ReportField.objects.filter(department="marketing")
            .exclude(program="").values("id", "program", "metric")}


def _month_figures(branch, month: date, fields=None) -> tuple[dict, int]:
    """({programme: {metric: sum}}, days with a marketing report)."""
    fields = fields if fields is not None else _program_fields()
    first, nxt = s.month_start(month), s.next_month(month)
    out: dict[str, dict] = {}
    days = 0
    for item in MeetingItem.objects.filter(meeting__branch=branch, meeting__date__gte=first, meeting__date__lt=nxt,
                                           department="marketing"):
        days += 1
        for v in s.item_values(item):
            ref = fields.get(v.get("field_id") or "")
            if ref is None or not v.get("value"):
                continue
            try:
                n = float(v["value"])
            except ValueError:
                continue
            bucket = out.setdefault(ref[0], {})
            bucket[ref[1]] = bucket.get(ref[1], 0) + n
    return out, days


def _num(x):
    return None if x is None else int(x) if x == int(x) else round(x, 2)


def _working_days(first: date, last: date, cfg) -> int:
    holidays = set(MeetingHoliday.objects.filter(date__gte=first, date__lte=last).values_list("date", flat=True))
    off = set(cfg.off_days or [])
    n, d = 0, first
    while d <= last:
        n += int(d.weekday() not in off and d not in holidays)
        d += timedelta(days=1)
    return n


def program_stats(branch, month: date, now=None, cfg=None, fields=None) -> list[dict]:
    cfg = cfg or s.config()
    fields = fields if fields is not None else _program_fields()
    first = s.month_start(month)
    figures, _days = _month_figures(branch, first, fields)
    before, before_days = _month_figures(branch, first - timedelta(days=1), fields)
    goal = targets(branch, first)
    today = s.local_today(now)
    nxt = s.next_month(first)
    running = first <= today < nxt
    total_days = _working_days(first, nxt - timedelta(days=1), cfg)
    elapsed = _working_days(first, today, cfg) if running else total_days
    rows = []
    for p in programs(cfg):
        f = figures.get(p["key"], {})
        inq, reg = f.get("inquiries"), f.get("registered")
        target = goal.get(p["key"])
        last_reg = before.get(p["key"], {}).get("registered") if before_days else None
        projection = None
        if running and reg is not None and 0 < elapsed < total_days:
            projection = round(reg * total_days / elapsed)
        rows.append({
            "key": p["key"], "label": p["label"],
            "inquiries": _num(inq), "registered": _num(reg), "target": target,
            "achievement": round(100 * (reg or 0) / target) if target else None,
            "conversion": round(100 * reg / inq) if inq and reg is not None else None,
            "last_registered": _num(last_reg),
            "change": _num((reg or 0) - last_reg) if last_reg is not None else None,
            "projection": projection,
        })
    return rows


# --- who reads -----------------------------------------------------------------------------------

def scope(user, branch, month: date) -> list[str] | None:
    """None = the whole month; a list = only those departments (a head)."""
    first, nxt = s.month_start(month), s.next_month(month)
    roles = set(MeetingMember.objects.filter(user=user, meeting__branch=branch, meeting__date__gte=first,
                                             meeting__date__lt=nxt).values_list("role", flat=True))
    if roles & set(FULL_ROLES):
        return None
    if "head" in roles:
        mine = s.headed_departments(user, branch)
        if mine:
            return mine
    raise PermissionDenied("تقرير الشهر لمدير الفرع ورؤساء الأقسام والمتابعين المشاركين في اجتماعاته.")


# --- the month in detail -------------------------------------------------------------------------

def _month_actions(branch, first: date, nxt: date):
    """Written in the month, or from before it and still open or settled in it."""
    rows = MeetingAction.objects.filter(branch=branch).filter(
        Q(meeting__date__gte=first, meeting__date__lt=nxt)
        | Q(meeting__date__lt=first) & (Q(status="open") | Q(done_at__gte=s.at_minutes(first, 0)))
    )
    return list(rows.select_related("meeting", "done_by").prefetch_related("task_orders__assignee")
                .order_by("meeting__date", "created_at"))


def _action_row(a, *, first, end_at, today) -> dict:
    from .weekly import action_text

    done_day = s.local_today(a.done_at) if a.done_at else None
    open_days = (today - a.meeting.date).days if a.status == "open" else None
    return {
        "id": str(a.id), "date": a.meeting.date.isoformat(), "department": a.department,
        "text": action_text(a), "status": a.status,
        "done_at": a.done_at.isoformat() if a.done_at else None,
        "done_by": a.done_by.shown_name if a.done_by_id else None,
        "done_days": (done_day - a.meeting.date).days if done_day and a.status == "done" else None,
        "done_in_month": a.status == "done" and a.done_at is not None and a.done_at < end_at,
        "open_days": open_days,
        "overdue": open_days is not None and open_days > OVERDUE_DAYS,
        "carried": a.meeting.date < first,
        "orders": [{"assignee": o.assignee.shown_name, "status": o.status}
                   for o in sorted(a.task_orders.all(), key=lambda o: o.created_at) if o.status != "replaced"],
    }


def _coverage(branch, meetings, items, depts) -> list[dict]:
    """{department, label, expected, written, missing: [dates]} for each department in
    scope that a held meeting of the month expected a report from — the same rule as
    «تقييم الأسبوع»; departments with no report at all come first."""
    from .models import DepartmentHead
    from .week_eval import expected_departments
    from .weekly import DONE_STATUSES

    headed = set(DepartmentHead.objects.filter(branch=branch).values_list("department", flat=True))
    wrote: dict = {}
    for i in items:
        wrote.setdefault(i.meeting_id, set()).add(i.department)
    rows: dict[str, dict] = {}
    for m in meetings:
        if m.status not in DONE_STATUSES:
            continue
        for k in expected_departments(branch, wrote.get(m.id, set()), headed):
            if k not in depts:
                continue
            r = rows.setdefault(k, {"department": k, "label": s.DEPT_LABEL[k], "expected": 0, "written": 0, "missing": []})
            r["expected"] += 1
            if k in wrote.get(m.id, set()):
                r["written"] += 1
            else:
                r["missing"].append(m.date.isoformat())
    order = [k for k, _ in s.DEPARTMENTS]
    return sorted(rows.values(), key=lambda r: (r["written"] > 0, order.index(r["department"])))


def detail(user, branch, month: date, now=None) -> dict:
    from . import marketers
    from .weekly import _totals

    now = now or s._now()
    cfg = s.config()
    first, nxt = s.month_start(month), s.next_month(month)
    only = scope(user, branch, first)
    depts = only if only is not None else [k for k, _ in s.DEPARTMENTS]
    today = s.local_today(now)
    site = s.site_of(branch)
    meetings = list(BranchMeeting.objects.filter(branch=branch, date__gte=first, date__lt=nxt).order_by("date"))
    member_of = set(MeetingMember.objects.filter(user=user, meeting__in=meetings).values_list("meeting_id", flat=True))
    mm = s.month_meetings(site, first, now, cfg) if site else None

    items = [i for i in MeetingItem.objects.filter(meeting__in=meetings).select_related("meeting")
             .order_by("meeting__date") if i.department in depts]
    end_at = s.at_minutes(nxt, 0)
    actions = [a for a in _month_actions(branch, first, nxt) if only is None or a.department in depts]
    rows = [_action_row(a, first=first, end_at=end_at, today=today) for a in actions]
    counted = [r for r in rows if r["status"] != "dropped"]
    done = [r for r in counted if r["done_in_month"]]
    took = [r["done_days"] for r in done if r["done_days"] is not None]
    days = [{
        "date": m.date.isoformat(), "status": m.status, "mode": m.mode, "absent": len(m.absent_ids or []),
        "meeting_id": str(m.id) if m.id in member_of else None,
        "reports": sum(1 for i in items if i.meeting_id == m.id),
    } for m in meetings]
    marketing = only is None or "marketing" in depts
    mk_role = marketers.role_of(user, branch)
    mk_items = marketers.metrics() if mk_role else []
    mk_totals = marketers.month_totals(branch, first) if mk_role else {}
    return {
        "branch": {"id": str(branch.id), "name": branch.name, "institute": branch.institute.name},
        "month": first.strftime("%Y-%m"),
        "scope": "full" if only is None else "department",
        "departments": [{"key": k, "label": s.DEPT_LABEL[k]} for k in depts],
        "meetings": None if mm is None else {
            "working_days": mm["working_days"], "rate": mm["rate"], **mm["by"]},
        "days": days,
        "actions": rows,
        "actions_summary": {
            "total": len(counted), "done": len(done), "open": sum(1 for r in counted if not r["done_in_month"]),
            "dropped": len(rows) - len(counted), "overdue": sum(1 for r in rows if r["overdue"]),
            "rate": round(100 * len(done) / len(counted)) if counted else None,
            "avg_days": round(sum(took) / len(took), 1) if took else None,
            "overdue_after": OVERDUE_DAYS,
        },
        "reports": _totals([(i.meeting.date, i) for i in items]),
        # Per department: reports written out of the held meetings that expected one, and the days missed.
        "coverage": _coverage(branch, meetings, items, depts),
        "decisions": [] if only is not None else [
            {"date": m.date.isoformat(), "text": s.decisions_text(m)} for m in meetings if s.decisions_text(m)],
        "directives": [{"date": i.meeting.date.isoformat(), "department": i.department,
                        "label": s.DEPT_LABEL[i.department], "text": s.review_text(i)} for i in items if i.review_enc],
        "programs": program_stats(branch, first, now, cfg) if marketing else None,
        "can_target": marketing and can_target(user, branch) and s.month_start(today) <= first <= s.next_month(s.month_start(today)),
        "marketers": None if not mk_role else [
            {"key": m["key"], "label": m["label"], "total": mk_totals.get(m["key"])} for m in mk_items],
    }


def programs_overview(user, month: date, now=None) -> dict:
    """Per branch whose whole month the viewer reads (participation): the
    programmes' figures side by side."""
    cfg = s.config()
    first, nxt = s.month_start(month), s.next_month(month)
    sites = list(s.enabled_sites().order_by("branch__institute__name", "branch__name"))
    full = set(str(b) for b in MeetingMember.objects.filter(
        user=user, role__in=FULL_ROLES, meeting__date__gte=first, meeting__date__lt=nxt,
        meeting__branch_id__in=[site.branch_id for site in sites]).values_list("meeting__branch_id", flat=True))
    fields = _program_fields()
    rows = [{"branch": {"id": str(site.branch_id), "name": site.branch.name, "institute": site.branch.institute.name},
             "programs": program_stats(site.branch, first, now, cfg, fields)}
            for site in sites if str(site.branch_id) in full]
    return {"month": first.strftime("%Y-%m"), "programs": programs(cfg), "rows": rows}
