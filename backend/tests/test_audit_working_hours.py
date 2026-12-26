"""«مهلة التدقيق» in working hours (user decision 2026-12-26): Fridays and the
official holidays don't count, the reminder is 4 working hours before, and the
audits already waiting were recomputed once."""
from datetime import date, datetime, timedelta

import pytest
from django.utils import timezone

from apps.approvals import worktime
from apps.branch_meetings.models import MeetingHoliday

pytestmark = pytest.mark.django_db


def at(y, m, d, h=0, mi=0):
    return timezone.make_aware(datetime(y, m, d, h, mi))


# 2026-12-24 is a Thursday, 12-25 a Friday, 12-26 a Saturday, 12-27 a Sunday.

def test_friday_does_not_count():
    assert worktime.audit_deadline(at(2026, 12, 24, 14), 48) == at(2026, 12, 27, 14)  # Thu 14:00 → Sun 14:00
    assert worktime.audit_deadline(at(2026, 12, 22, 9), 24) == at(2026, 12, 23, 9)    # no Friday on the way
    assert worktime.audit_deadline(at(2026, 12, 25, 10), 4) == at(2026, 12, 26, 4)    # starts on a Friday
    assert worktime.audit_deadline(at(2026, 12, 24, 20), 4) == at(2026, 12, 25, 0)    # ends right at Thursday midnight


def test_holidays_do_not_count():
    MeetingHoliday.objects.create(date=date(2026, 12, 26), label="إجازة")
    assert worktime.audit_deadline(at(2026, 12, 24, 14), 48) == at(2026, 12, 28, 14)  # Fri + Sat holiday → Mon


def test_reminder_is_working_hours_before():
    assert worktime.before_deadline(at(2026, 12, 26, 2), timedelta(hours=4)) == at(2026, 12, 24, 22)
    assert worktime.before_deadline(at(2026, 12, 27, 14), timedelta(hours=4)) == at(2026, 12, 27, 10)
    assert worktime.before_deadline(at(2026, 12, 26, 0), timedelta(hours=1)) == at(2026, 12, 24, 23)
