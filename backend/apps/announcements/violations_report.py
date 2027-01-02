"""«تقرير مخالفات التعاميم» (user decision 2027-01-02): one month's announcements with
«إنذار وخصم» whose acknowledgement deadline fell in it — who was marked, what was
decided, how many days — as an .xlsx for the executive director (the one who decides).

Only announcements the viewer tracks; the title only where they may read it (the
publisher or a recipient, as on screen). Every text cell is an explicit string, so
a name can never become a formula. The download is audited (counts only).
"""
from datetime import date, datetime, time
from io import BytesIO

from django.utils import timezone
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from rest_framework.exceptions import PermissionDenied, ValidationError

from .models import Announcement, AnnouncementRecipient
from .services import COUNTED, DECISION_LABEL, announcement_content, can_track, can_view

HEADER_FILL = PatternFill("solid", fgColor="1E3A8A")
HEADER_FONT = Font(bold=True, color="FFFFFF")
TITLE_FONT = Font(bold=True, size=13)
MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر",
          "نوفمبر", "ديسمبر"]
STATE = {"unread": "لم يطّلع", "read": "اطّلع ولم يقرّ", "late_ack": "أقرّ متأخرًا"}


def can_report(user) -> bool:
    from apps.branch_audits.services import is_executive

    return is_executive(user)


def parse_month(raw) -> date:
    try:
        year, month = (int(x) for x in str(raw or "").split("-", 1))
        return date(year, month, 1)
    except (TypeError, ValueError):
        raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})


def _bounds(month: date):
    tz = timezone.get_current_timezone()
    nxt = date(month.year + (month.month == 12), month.month % 12 + 1, 1)
    return (timezone.make_aware(datetime.combine(month, time.min), tz),
            timezone.make_aware(datetime.combine(nxt, time.min), tz))


def _local(dt) -> str:
    return timezone.localtime(dt).strftime("%Y-%m-%d %H:%M") if dt else ""


def collect(user, month: date) -> list[dict]:
    """One row per marked recipient, oldest deadline first."""
    from apps.org.labels import primary_units

    if not can_report(user):
        raise PermissionDenied("تقرير المخالفات للمدير التنفيذي.")
    start, end = _bounds(month)
    announcements = [
        a for a in Announcement.objects.filter(
            ack_penalty=True, status__in=["published", "withdrawn"], ack_due_at__gte=start, ack_due_at__lt=end,
        ).select_related("content_message").order_by("ack_due_at", "reference_number")
        if can_track(user, a)
    ]
    titles = {}
    for a in announcements:
        content = announcement_content(a, user) if can_view(user, a) else None
        titles[a.id] = (content or {}).get("title") or ""
    rows = list(
        AnnouncementRecipient.objects.filter(COUNTED, announcement__in=announcements, overdue_at__isnull=False)
        .select_related("user", "decided_by", "announcement")
        .order_by("announcement__ack_due_at", "user__full_name")
    )
    units = primary_units(r.user_id for r in rows)
    out = []
    for r in rows:
        a = r.announcement
        state = "late_ack" if r.acknowledged_at else ("read" if r.read_at else "unread")
        unit = units.get(str(r.user_id), {})
        out.append({
            "user_id": str(r.user_id),
            "name": r.user.shown_name,
            "username": r.user.username,
            "branch": unit.get("branch") or "",
            "institute": unit.get("institute") or "",
            "reference": a.reference_number or "",
            "title": titles.get(a.id, ""),
            "published_at": _local(a.published_at),
            "due_at": _local(a.ack_due_at),
            "state": STATE[state],
            "decision": r.decision or "",
            "decision_label": DECISION_LABEL.get(r.decision, "") if r.decision else "لم يُقرَّر بعد",
            "days": r.decision_days if r.decision == "deduction" else None,
            "decided_by": r.decided_by.shown_name if r.decided_by_id else "",
            "decided_at": _local(r.decided_at),
        })
    return out


def _put(ws, row, col, value, *, font=None, fill=None):
    cell = ws.cell(row=row, column=col)
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"  # never a formula
    if font:
        cell.font = font
    if fill:
        cell.fill = fill
    cell.alignment = Alignment(horizontal="right" if isinstance(value, str) else "center")


def _sheet(wb, title, widths):
    ws = wb.create_sheet(title)
    ws.sheet_view.rightToLeft = True
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[chr(64 + i)].width = w
    return ws


def _table(ws, first_row, header, rows):
    for c, label in enumerate(header, start=1):
        _put(ws, first_row, c, label, font=HEADER_FONT, fill=HEADER_FILL)
    for i, values in enumerate(rows, start=first_row + 1):
        for c, v in enumerate(values, start=1):
            _put(ws, i, c, v)
    ws.freeze_panes = ws.cell(row=first_row + 1, column=1)


def build_workbook(rows: list[dict], month: date) -> bytes:
    label = f"{MONTHS[month.month - 1]} {month.year}"
    wb = Workbook()
    wb.remove(wb.active)

    # Per employee: how many times, what was decided, total deduction days.
    people: dict[str, dict] = {}
    for r in rows:
        p = people.setdefault(r["user_id"], {**{k: r[k] for k in ("name", "username", "branch", "institute")},
                                             "total": 0, "undecided": 0, "excused": 0, "notice": 0,
                                             "warning": 0, "deduction": 0, "days": 0})
        p["total"] += 1
        p[r["decision"] or "undecided"] += 1
        p["days"] += r["days"] or 0
    ws = _sheet(wb, "ملخص الموظفين", [28, 18, 22, 22, 11, 13, 11, 10, 10, 10, 14])
    _put(ws, 1, 1, f"مخالفات التعاميم — {label} (حسب موعد الإقرار)", font=TITLE_FONT)
    _table(ws, 3, ["الموظف", "اسم المستخدم", "الفرع", "المعهد", "المخالفات", "لم يُقرَّر بعد", "معذور",
                   "تنبيه", "إنذار", "خصم", "أيام الخصم"],
           [[p["name"], p["username"], p["branch"], p["institute"], p["total"], p["undecided"], p["excused"],
             p["notice"], p["warning"], p["deduction"], p["days"]]
            for p in sorted(people.values(), key=lambda p: (-p["total"], p["name"]))])

    ws = _sheet(wb, "التفاصيل", [20, 34, 17, 17, 26, 18, 20, 20, 15, 14, 11, 24, 17])
    _put(ws, 1, 1, f"تفاصيل المخالفات — {label}", font=TITLE_FONT)
    _table(ws, 3, ["رقم التعميم", "العنوان", "تاريخ النشر", "موعد الإقرار", "الموظف", "اسم المستخدم", "الفرع",
                   "المعهد", "الحالة", "القرار", "أيام الخصم", "قرّره", "تاريخ القرار"],
           [[r["reference"], r["title"], r["published_at"], r["due_at"], r["name"], r["username"], r["branch"],
             r["institute"], r["state"], r["decision_label"], r["days"] if r["days"] is not None else "",
             r["decided_by"], r["decided_at"]] for r in rows])
    if not rows:
        _put(ws, 4, 1, "مفيش مخالفات في الشهر ده.")
    out = BytesIO()
    wb.save(out)
    return out.getvalue()
