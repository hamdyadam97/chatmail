"""Working-hours arithmetic: limits run only inside the working day."""
from datetime import datetime, time, timedelta

from django.utils import timezone


def add_work_hours(start, hours: float, *, work_start: int, work_end: int, off_days) -> datetime:
    """`start` plus `hours` of working time (local time). A limit that ends
    exactly at closing time falls on that closing time, not the next morning."""
    if not 0 <= work_start < work_end <= 24 or len(set(off_days)) >= 7:
        raise ValueError("no working time")
    tz = timezone.get_current_timezone()
    now = timezone.localtime(start, tz)
    left = timedelta(hours=hours)
    day = now.date()
    while True:
        if day.weekday() not in off_days:
            midnight = timezone.make_aware(datetime.combine(day, time.min), tz)
            begin = max(midnight + timedelta(hours=work_start), now)
            end = midnight + timedelta(hours=work_end)
            if begin < end:
                if begin + left <= end:
                    return begin + left
                left -= end - begin
        day += timedelta(days=1)
