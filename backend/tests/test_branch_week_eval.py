"""«تقييم الأسبوع» — the branch manager's weekly score from the records (meetings,
department reports, follow-ups, the weekly report, class visits), shown on the
weekly report and its overview; the Sunday alert to the regional managers and
the executives, once."""
from datetime import date, timedelta

import pytest
from django.utils import timezone

from apps.audit.models import AuditLog
from apps.branch_meetings import services, week_eval
from apps.branch_meetings.models import BranchMeeting, ClassVisit, MeetingAction, MeetingItem, Trainer
from apps.notifications.models import Notification

from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures

pytestmark = pytest.mark.django_db

WEEK = date(2026, 12, 19)  # Saturday → Friday 25; the branch is enabled from Wednesday the 23rd


def day(d):
    return date(2026, 12, d)


def _week(org):
    """Wed 23 held (finance + training reports, 1 of 2 follow-ups done), Thu 24 missed;
    two trainers, one class visit; the weekly report not submitted."""
    b, mgr = org["branch"], org["mgr"]
    m23 = BranchMeeting.objects.create(branch=b, date=day(23), status="held", manager=mgr)
    m24 = BranchMeeting.objects.create(branch=b, date=day(24), status="missed", manager=mgr)
    for m in (m23, m24):
        services._seed_members(m)  # as the day's notice does
    for dept in ("finance", "training"):
        MeetingItem.objects.create(meeting=m23, department=dept, author=mgr, body_enc=b"x")
    MeetingAction.objects.create(meeting=m23, branch=b, body_enc=b"x", created_by=mgr, status="done",
                                 done_at=at(10, 0, day=day(24)), done_by=mgr)
    MeetingAction.objects.create(meeting=m23, branch=b, body_enc=b"x", created_by=mgr)
    early = timezone.make_aware(timezone.datetime(2026, 12, 1, 9, 0))
    trainers = [Trainer.objects.create(branch=b, name_enc=b"x", created_by=mgr) for _ in range(2)]
    Trainer.objects.filter(id__in=[t.id for t in trainers]).update(created_at=early)
    ClassVisit.objects.create(branch=b, trainer=trainers[0], date=day(24), visitor=mgr, report_enc=b"x")


def test_the_score_and_where_it_shows(api_client, org, clock):
    h = org["h"]
    _week(org)
    clock["now"] = at(11, 0, day=day(27))  # Sunday: the week is over and its report was due yesterday
    ev = week_eval.evaluate(org["branch"], WEEK)
    parts = {p["key"]: p for p in ev["parts"]}
    assert parts["meetings"]["pct"] == 50.0 and parts["meetings"]["detail"] == "1 اجتماع من 2 يوم عمل"
    assert parts["reports"]["pct"] == 50.0 and parts["reports"]["detail"] == "2 تقرير قسم من 4"
    assert parts["follow_ups"]["pct"] == 50.0
    assert parts["weekly"]["pct"] == 0.0 and parts["weekly"]["detail"] == "لم يُسلّم"
    assert parts["classes"]["pct"] == 100.0  # 1 of ceil(2 trainers × 2 ÷ 4)
    # (30×50 + 20×50 + 25×50 + 15×0 + 10×100) ÷ 100
    assert ev["score"] == 47.5 and ev["line"] == 70
    # On the weekly report (the manager reads his own) and in the overview.
    r = api_client.get(f"{API}weekly/?branch={org['branch'].id}&week=2026-12-23", **h["bm_mgr"])
    assert r.status_code == 200 and r.json()["evaluation"]["score"] == 47.5
    body = api_client.get(f"{API}weekly/overview/?week=2026-12-23", **h["bm_rm"]).json()
    assert body["rows"][0]["score"] == 47.5 and body["evaluation"]["weights"]["meetings"] == 30
    assert not body["evaluation"]["can_edit"]
    # While the week runs, the follow-ups and the report are left out.
    clock["now"] = at(11, 0, day=day(24))
    parts = {p["key"]: p for p in week_eval.evaluate(org["branch"], WEEK)["parts"]}
    assert parts["follow_ups"]["pct"] is None and parts["weekly"]["pct"] is None
    # A week before the branch was enabled has no score.
    assert week_eval.evaluate(org["branch"], WEEK - timedelta(days=7))["score"] is None


def test_the_executive_sets_the_weights(api_client, org, clock):
    h = org["h"]
    _week(org)
    clock["now"] = at(11, 0, day=day(27))
    url = f"{API}week-evaluation/"
    assert api_client.put(url, {"alert": 80}, format="json", **h["bm_mgr"]).status_code == 403
    assert api_client.put(url, {"weights": {k: 0 for k, _l, _w in week_eval.PARTS}}, format="json", **h["bm_exec"]).status_code == 400
    assert api_client.put(url, {"alert": 0}, format="json", **h["bm_exec"]).status_code == 400
    r = api_client.put(url, {"weights": {"classes": 0, "weekly": 0}, "alert": 40}, format="json", **h["bm_exec"])
    assert r.status_code == 200 and r.json() == {
        "weights": {"meetings": 30, "reports": 20, "follow_ups": 25, "weekly": 0, "classes": 0}, "alert": 40}
    assert week_eval.evaluate(org["branch"], WEEK)["score"] == 50.0
    assert week_eval.alert_of(org["branch"], WEEK) == ""


def test_the_sunday_alert_once(api_client, org, clock, monkeypatch):
    _week(org)
    clock["now"] = at(8, 0, day=day(27))
    assert week_eval.sweep() == 0  # before the window opens
    clock["now"] = at(11, 0, day=day(27))
    assert week_eval.sweep() == 1
    told = set(Notification.objects.filter(kind="branch_week_low").values_list("user__username", flat=True))
    assert {"bm_rm", "bm_exec"} <= told and "bm_mgr" not in told
    assert week_eval.sweep() == 0  # once
    audit = AuditLog.objects.get(action="branch_week_alert")
    assert audit.metadata["falling"] is False and audit.metadata["notified"] >= 2
    # Falling two weeks running, though above the line.
    scores = {WEEK: 72.0, WEEK - timedelta(days=7): 80.0, WEEK - timedelta(days=14): 90.0}
    monkeypatch.setattr(week_eval, "evaluate", lambda b, start, now=None, cfg=None: {"score": scores.get(start)})
    assert week_eval.alert_of(org["branch"], WEEK) == "falling"
    scores[WEEK - timedelta(days=14)] = None
    assert week_eval.alert_of(org["branch"], WEEK) == ""
