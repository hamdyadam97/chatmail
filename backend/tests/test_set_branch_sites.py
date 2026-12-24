"""set_branch_sites: a pasted list of locations lands on the right branches —
table first, saved only with --apply, and never on another institute's branch."""
import io

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.audit.models import AuditLog
from apps.branch_meetings.models import BranchSite
from apps.org.models import Branch, Institute

pytestmark = pytest.mark.django_db

LIST = (
    "1\tمعهد آفاق التطور العالي للتدريب\tالدمام\t26.4504741\t50.0874401\n"
    "2\tمعهد الفاو المتقدم العالي للتدريب\tخميس مشيط*\t18.2357687\t42.7895572\n"
    "3\tالمعهد الأهلي العالي للتدريب\tعرعر\t30.9919737\t40.9974640\n"
    "4 | معهد الثقة الدائمة | عرعر | 30.9922337 | 40.9966231\n"
)


@pytest.fixture
def branches():
    inst = {i.code: i for i in Institute.objects.all()}
    mk = lambda code, name, bcode, city="": Branch.objects.create(institute=inst[code], name=name, code=bcode, city=city)
    return {
        "afq": mk("AFQ", "فرع الدمام", "DMM"),
        "faw": mk("FAW", "فرع خميس مشيط", "KMS", "خميس مشيط"),
        "ahl_m": mk("AHL", "فرع عرعر — رجال", "ARR"),
        "ahl_w": mk("AHL", "فرع عرعر - نساء", "ARR-W"),
        "thq": mk("THQ", "فرع عرعر", "ARR"),
        "fas": mk("FAS", "فرع خميس مشيط", "KMS"),  # same city, other institute: untouched
    }


def run(text, *args):
    out = io.StringIO()
    from unittest import mock
    with mock.patch("sys.stdin", io.StringIO(text)):
        call_command("set_branch_sites", "-", *args, stdout=out)
    return out.getvalue()


def test_preview_saves_nothing_and_apply_sets_only_coordinates(branches):
    BranchSite.objects.create(branch=branches["thq"], enabled=True, radius_m=300, latitude=1.0, longitude=1.0)
    out = run(LIST)
    assert "معاينة بس: 5 فرع" in out and "0 مشكلة" in out
    assert BranchSite.objects.filter(latitude__isnull=False).count() == 1

    run(LIST, "--apply")
    site = lambda k: BranchSite.objects.get(branch=branches[k])
    assert (site("afq").latitude, site("afq").longitude) == (26.4504741, 50.0874401)
    assert site("ahl_m").latitude == site("ahl_w").latitude == 30.9919737  # men's and women's: one point
    assert site("thq").latitude == 30.9922337 and site("thq").enabled and site("thq").radius_m == 300
    assert site("faw").latitude == 18.2357687
    assert not BranchSite.objects.filter(branch=branches["fas"]).exists()
    assert AuditLog.objects.filter(action="branch_meeting_sites_imported").exists()


def test_unknown_lines_block_apply(branches):
    bad = LIST + "5\tمعهد الفاو الجديد\tحفر الباطن\t28.4400555\t45.9478977\n"
    out = run(bad)
    assert "مفيش معهد في النظام" in out and "1 مشكلة" in out
    with pytest.raises(CommandError):
        run(bad, "--apply")
    assert not BranchSite.objects.exists()
    with pytest.raises(CommandError):
        run("معهد الأهلي\tعرعر\n")
