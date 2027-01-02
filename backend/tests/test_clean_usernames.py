"""clean_usernames (2027-01-02): hidden characters leave stored login names; a clash is
left for an administrator; running it again changes nothing."""
from io import StringIO

import pytest
from django.core.management import call_command

from apps.accounts.models import User
from apps.audit.models import AuditLog

pytestmark = pytest.mark.django_db


def _run(*args):
    out = StringIO()
    call_command("clean_usernames", *args, stdout=out)
    return out.getvalue()


def test_hidden_marks_leave_login_names(user_factory):
    maha = user_factory("\u200fmahawaqaa")
    zw = user_factory("sara\u200b.ali\ufeff")
    user_factory("omar")
    clash = user_factory("\u200eomar")

    assert "would clean 2" in _run("--check")
    assert User.objects.get(id=maha.id).username == "\u200fmahawaqaa"

    out = _run()
    assert "cleaned 2" in out and "left as is" in out
    assert User.objects.get(id=maha.id).username == "mahawaqaa"
    assert User.objects.get(id=zw.id).username == "sara.ali"
    assert User.objects.get(id=clash.id).username == "\u200eomar"
    assert AuditLog.objects.filter(action="username_changed", target_id=str(maha.id)).exists()

    assert "cleaned 0" in _run()
