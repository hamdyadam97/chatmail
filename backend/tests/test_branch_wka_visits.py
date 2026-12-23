"""«الزيارة الإشرافية» — WKA phase 2 (user decisions 2026-12-22): the executive
director schedules a visit (in person or remote with a meeting link), writes the
minutes and a score out of 100 from its day on; the branch manager confirms or
comments, then the record is locked. Only recorded visits count; the month's
visit score is their average and the final = (departments + visit) ÷ 2. Read
access by the WKA month's membership; link, minutes, score and comment sealed;
notifications with fixed titles; audit flags only."""
from datetime import date, timedelta

import pytest

from apps.audit.models import AuditLog
from apps.branch_meetings import visits
from apps.branch_meetings.models import BranchSite, SupervisoryVisit
from apps.notifications.models import Notification

from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka import MONTH, WKA, _find, _open

pytestmark = pytest.mark.django_db


def _schedule(api_client, o, who, wid, when, mode="in_person", link=""):
    return api_client.post(f"{WKA}{wid}/visits/", {"at": when.isoformat(), "mode": mode, "link": link},
                           format="json", **o["h"][who])


def _act(api_client, o, who, vid, action, body=None):
    return api_client.post(f"{WKA}visits/{vid}/{action}/", body or {}, format="json", **o["h"][who])


def _kinds(kind):
    return set(Notification.objects.filter(kind=kind).values_list("user__username", flat=True))


def test_schedule_record_confirm_and_the_final_score(api_client, org, clock):
    h = org["h"]
    wid = _open(api_client, org, "bm_exec").json()["id"]
    when = at(11, 0, day=date(2026, 12, 24))
    # Only the executive schedules; the link must be https; the month must match.
    assert _schedule(api_client, org, "bm_mgr", wid, when).status_code == 403
    assert _schedule(api_client, org, "bm_rm", wid, when).status_code == 403
    assert _schedule(api_client, org, "bm_exec", wid, when, mode="zoom").status_code == 400
    assert _schedule(api_client, org, "bm_exec", wid, when, mode="remote", link="http://x.test/m").status_code == 400
    assert _schedule(api_client, org, "bm_exec", wid, at(11, 0, day=date(2027, 1, 4))).status_code == 400
    r = _schedule(api_client, org, "bm_exec", wid, when, mode="remote", link="https://meet.example.test/abc")
    assert r.status_code == 201, r.content
    body = r.json()
    assert body["can_schedule"] and body["no_visit"]
    [v] = body["visits"]
    assert v["status"] == "scheduled" and v["link"] == "https://meet.example.test/abc" and v["can_cancel"]
    assert not v["can_record"]  # not before its day
    assert _kinds("branch_visit_scheduled") == {"bm_mgr", "bm_rm"}
    row = SupervisoryVisit.objects.get(id=v["id"])
    assert b"meet.example" not in bytes(row.link_enc)
    # The manager sees it, cannot record or cancel; an outsider cannot touch it.
    mv = api_client.get(f"{WKA}{wid}/", **h["bm_mgr"]).json()["visits"][0]
    assert mv["link"] and not mv["can_record"] and not mv["can_cancel"] and not mv["can_respond"]
    assert _act(api_client, org, "bm_out", v["id"], "cancel").status_code == 403
    assert _act(api_client, org, "bm_exec", v["id"], "record", {"minutes": "تمت", "score": 80}).status_code == 400
    # From its day on: the executive writes the minutes and the score.
    clock["now"] = at(12, 0, day=date(2026, 12, 24))
    assert _act(api_client, org, "bm_mgr", v["id"], "record", {"minutes": "x", "score": 80}).status_code == 403
    assert _act(api_client, org, "bm_exec", v["id"], "record", {"minutes": "", "score": 80}).status_code == 400
    assert _act(api_client, org, "bm_exec", v["id"], "record", {"minutes": "تمت", "score": 101}).status_code == 400
    r = _act(api_client, org, "bm_exec", v["id"], "record", {"minutes": "محضر الزيارة: الفرع منظم", "score": "٨٠"})
    assert r.status_code == 200, r.content
    body = r.json()
    rec = body["visits"][0]
    assert rec["status"] == "recorded" and rec["score"] == 80 and rec["minutes"].startswith("محضر")
    assert not body["no_visit"] and body["visit"] == 80
    assert _find(body["tree"], "visit_score")["pct"] == 80
    if body["departments"] is not None:
        assert body["final"] == round((body["departments"] + 80) / 2, 1)
    assert _kinds("branch_visit_recorded") == {"bm_mgr"}
    row.refresh_from_db()
    assert "محضر".encode() not in bytes(row.report_enc)
    # The executive may correct it before the manager answers (no new notice).
    assert _act(api_client, org, "bm_exec", v["id"], "record", {"minutes": "محضر معدل", "score": 90}).status_code == 200
    assert Notification.objects.filter(kind="branch_visit_recorded").count() == 1
    assert _act(api_client, org, "bm_exec", v["id"], "cancel").status_code == 403  # recorded: no cancel
    # The manager confirms; then only an executive may correct it.
    assert _act(api_client, org, "bm_rm", v["id"], "respond").status_code == 403
    r = _act(api_client, org, "bm_mgr", v["id"], "respond")
    assert r.status_code == 200, r.content
    assert r.json()["visits"][0]["response"] == "confirmed"
    assert _kinds("branch_visit_answered") == {"bm_exec"}
    assert _act(api_client, org, "bm_mgr", v["id"], "respond", {"comment": "تعليق"}).status_code == 403
    # An executive's correction after the answer: the manager is asked again.
    r = _act(api_client, org, "bm_exec", v["id"], "record", {"minutes": "محضر بعد التصحيح", "score": 85})
    assert r.status_code == 200, r.content
    assert r.json()["visits"][0]["response"] == "" and r.json()["visits"][0]["can_respond"] is False
    assert Notification.objects.filter(kind="branch_visit_recorded", user__username="bm_mgr").count() == 2
    # «لا ينطبق» cannot hide the visit.
    r = api_client.put(f"{WKA}{wid}/off/", {"off": ["visit_score"]}, format="json", **h["bm_exec"])
    assert r.status_code == 400
    # The audit log has flags only.
    meta = list(AuditLog.objects.filter(action__startswith="branch_visit_").values_list("metadata", flat=True))
    assert len(meta) == 5 and all("score" not in m and "minutes" not in m for m in meta)


def test_two_visits_average_comment_and_cancel(api_client, org, clock):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    a = _schedule(api_client, org, "bm_exec", wid, at(10, 0, day=date(2026, 12, 2))).json()["visits"][0]["id"]
    _schedule(api_client, org, "bm_exec", wid, at(10, 0, day=date(2026, 12, 9)))
    c = _schedule(api_client, org, "bm_exec", wid, at(10, 0, day=date(2026, 12, 28))).json()
    ids = [x["id"] for x in c["visits"]]
    assert len(ids) == 3
    b = ids[1]
    _act(api_client, org, "bm_exec", a, "record", {"minutes": "أولى", "score": 70})
    r = _act(api_client, org, "bm_exec", b, "record", {"minutes": "ثانية", "score": 85.5})
    assert r.json()["visit"] == 77.8  # (70 + 85.5) / 2, rounded
    r = _act(api_client, org, "bm_mgr", b, "respond", {"comment": "عندي ملاحظة على البند الثاني"})
    v = next(x for x in r.json()["visits"] if x["id"] == b)
    assert v["response"] == "commented" and v["response_text"].startswith("عندي")
    # Cancel the third (still scheduled): it leaves the list, the branch is told.
    r = _act(api_client, org, "bm_exec", ids[2], "cancel")
    assert r.status_code == 200 and len(r.json()["visits"]) == 2
    assert _kinds("branch_visit_cancelled") == {"bm_mgr", "bm_rm"}


def test_sweep_record_due_and_overdue(api_client, org, clock):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    _schedule(api_client, org, "bm_exec", wid, at(10, 0, day=date(2026, 12, 21)))
    now = at(10, 30)  # Dec 23: more than a day after the visit, no minutes
    assert visits.sweep(now)["visit_record_due"] == 1
    assert visits.sweep(now + timedelta(minutes=1))["visit_record_due"] == 0  # once
    assert _kinds("branch_visit_record_due") == {"bm_exec"}
    # Overdue: a branch enabled two months ago with no recorded visit — once a month.
    assert visits.sweep(now)["visit_overdue"] == 0  # enabled today
    BranchSite.objects.filter(branch=org["branch"]).update(enabled_since=date(2026, 9, 1))
    assert visits.sweep(now)["visit_overdue"] == 1
    assert visits.sweep(now + timedelta(hours=1))["visit_overdue"] == 0
    assert _kinds("branch_visit_overdue") == {"bm_exec"}
    n = Notification.objects.get(kind="branch_visit_overdue")
    assert str(n.ref_id) == wid


def test_closed_month_and_readers(api_client, org, clock):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    v = _schedule(api_client, org, "bm_exec", wid, at(10, 0, day=date(2026, 12, 22))).json()["visits"][0]["id"]
    # Not members: no reading, no acting.
    for who in ("bm_fin", "bm_out", "bm_admin"):
        assert _act(api_client, org, who, v, "respond").status_code == 403, who
    # After the edit window (end of next month), nothing changes.
    clock["now"] = at(10, 0, day=date(2027, 2, 1))
    assert _act(api_client, org, "bm_exec", v, "record", {"minutes": "متأخر", "score": 50}).status_code == 403
    assert _act(api_client, org, "bm_exec", v, "cancel").status_code == 403
    assert _schedule(api_client, org, "bm_exec", wid, at(10, 0, day=date(2026, 12, 30))).status_code == 409
    body = api_client.get(f"{WKA}{wid}/", **org["h"]["bm_rm"]).json()
    assert not body["can_schedule"] and body["visits"][0]["status"] == "scheduled"
    assert MONTH == body["month"]
