"""«مهلة التدقيق» in working hours (user decision 2026-12-26): Friday and the
official holidays (the list in «متابعة الفروع ← الإعدادات») do not count, from
midnight to midnight, Riyadh time (settings.TIME_ZONE).

Pure functions: the holiday dates come in as a set, so the data migration
that recomputed the open deadlines uses them too."""
from datetime import date, datetime, time, timedelta

from django.utils import timezone

FRIDAY = 4  # date.weekday()
MAX_DAYS = 400  # a guard: a deadline never walks further than this


def is_off(day: date, holidays: set[date]) -> bool:
    return day.weekday() == FRIDAY or day in holidays


def _midnight(day: date) -> datetime:
    return timezone.make_aware(datetime.combine(day, time.min))


def add_working(start: datetime, delta: timedelta, holidays: set[date]) -> datetime:
    """`start` moved by `delta` (forward, or back when negative), counting only
    the time outside Fridays and holidays."""
    left = abs(delta)
    forward = delta >= timedelta(0)
    cur = timezone.localtime(start)
    for _ in range(MAX_DAYS * 2):
        if left <= timedelta(0):
            return cur
        day = cur.date()
        if forward:
            edge = _midnight(day + timedelta(days=1))
            if is_off(day, holidays):
                cur = edge
                continue
            step = min(left, edge - cur)
            cur, left = cur + step, left - step
        else:
            edge = _midnight(day)
            if cur == edge:  # at midnight: what is behind is the previous day
                day -= timedelta(days=1)
                edge = _midnight(day)
            if is_off(day, holidays):
                cur = edge
                continue
            step = min(left, cur - edge)
            cur, left = cur - step, left - step
        cur = timezone.localtime(cur)
    return cur


def holidays_near(start: datetime, *, days: int = 120) -> set[date]:
    """The registered official holidays around `start` (both directions)."""
    from apps.branch_meetings.models import MeetingHoliday

    day = timezone.localtime(start).date()
    return set(MeetingHoliday.objects.filter(
        date__gte=day - timedelta(days=days), date__lte=day + timedelta(days=days),
    ).values_list("date", flat=True))


def audit_deadline(start: datetime, hours: int) -> datetime:
    return add_working(start, timedelta(hours=hours), holidays_near(start))


def before_deadline(due: datetime, lead: timedelta) -> datetime:
    """`lead` of working time before `due` (when the auditor is reminded)."""
    return add_working(due, -lead, holidays_near(due))
