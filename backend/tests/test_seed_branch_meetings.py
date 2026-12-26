"""The local trial's meetings (seed_branch_meetings): built through the real
services, every status present, runs once, and never with DEBUG off."""
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.accounts.models import User
from apps.branch_meetings import services as s, weekly
from apps.branch_meetings.models import BranchMeeting
from apps.notifications.models import Notification

from .correspondence_utils import _blob_root  # noqa: F401 — sealed files land in a temp dir

pytestmark = pytest.mark.django_db


def test_seeds_the_month_once_and_tells_nobody(settings, monkeypatch):
    settings.DEBUG = True
    last = s._now().replace(year=2026, month=12, day=24, hour=12, minute=30)
    monkeypatch.setattr(s, "_now", lambda: last)
    call_command("seed_branch_demo")
    before = Notification.objects.count()
    call_command("seed_branch_meetings")
    assert Notification.objects.count() == before
    assert set(BranchMeeting.objects.values_list("status", flat=True)) == {"held", "partial", "weak", "missed", "exempt"}
    ex = User.objects.get(username="executive")
    assert len(s.report(ex, month=s.month_start(s.local_today()))) == 3
    assert all(r["report_id"] for r in weekly.overview(ex, week=s.local_today()))
    # Today stays open, all day, for the trial user to start the meeting live.
    assert not BranchMeeting.objects.filter(date=s.local_today()).exists()
    cfg = s.config()
    assert (cfg.window_start, cfg.window_end) == (0, 1438)
    card = s.today_cards(User.objects.get(username="manager"))[0]
    assert card["status"] == "not_started" and card["can_start"]
    count = BranchMeeting.objects.count()
    call_command("seed_branch_meetings")  # a second run changes nothing
    assert BranchMeeting.objects.count() == count


def test_refuses_without_debug(settings):
    settings.DEBUG = False
    with pytest.raises(CommandError):
        call_command("seed_branch_meetings")
