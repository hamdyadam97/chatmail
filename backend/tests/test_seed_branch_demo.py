"""The local trial's «متابعة الفروع» data (start-trial.ps1): it builds through
the real services, runs once, and never with DEBUG off."""
import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.accounts.models import User
from apps.branch_meetings import services as s, wka
from apps.branch_meetings.models import WkaMonth

from .correspondence_utils import _blob_root  # noqa: F401 — sealed files land in a temp dir

pytestmark = pytest.mark.django_db


def test_seeds_every_role_and_two_months(settings):
    settings.DEBUG = True
    call_command("seed_branch_demo")
    ex = User.objects.get(username="executive")
    this = s.month_start(s.local_today())
    rows = wka.overview(ex, month=this)
    assert len(rows) == 3 and all(r["final"] is not None for r in rows)
    assert WkaMonth.objects.count() == 6
    mgr = User.objects.get(username="manager")
    assert wka.can_open_any(mgr) and not wka.can_open_any(User.objects.get(username="training"))
    assert User.objects.get(username="manager2").check_password("Manager2@12345")
    call_command("seed_branch_demo")  # a second run changes nothing
    assert WkaMonth.objects.count() == 6


def test_refuses_without_debug(settings):
    settings.DEBUG = False
    with pytest.raises(CommandError):
        call_command("seed_branch_demo")
    assert not User.objects.filter(username="executive").exists()
