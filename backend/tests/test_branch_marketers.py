"""«أرقام المسوقين» — marketers are names only; the manager or the marketing head
enters each one's weekly figures, the manager (or the executive) sets the monthly
targets, a week expects a quarter; the month's total shows beside WKA's line."""
import pytest

from apps.audit.models import AuditLog
from apps.branch_meetings import wka
from apps.branch_meetings.models import Marketer, MarketerWeek

from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka import _open

pytestmark = pytest.mark.django_db

MK = f"{API}marketers/"


def _add(api_client, o, who, name):
    return api_client.post(MK, {"branch": str(o["branch"].id), "name": name}, format="json", **o["h"][who])


def _put(api_client, o, who, mid, body):
    return api_client.put(f"{MK}{mid}/", body, format="json", **o["h"][who])


def _row(page, name):
    return next(m for m in page["marketers"] if m["name"] == name)


def test_who_and_the_list(api_client, org, clock):
    h = org["h"]
    for who in ("bm_mgr", "bm_mkt", "bm_rm", "bm_exec", "bm_admin"):
        assert api_client.get(f"{API}meta/", **h[who]).json()["can_marketers"], who
    for who in ("bm_fin", "bm_out", "bm_clerk"):
        assert not api_client.get(f"{API}meta/", **h[who]).json()["can_marketers"], who
        assert api_client.get(MK, {"branch": str(org["branch"].id)}, **h[who]).status_code == 403
    assert _add(api_client, org, "bm_mgr", "خالد المسوق").status_code == 201
    r = _add(api_client, org, "bm_mkt", "منى المسوقة")
    assert r.status_code == 201 and r.json()["role"] == "head"
    assert _add(api_client, org, "bm_mgr", "خالد المسوق").status_code == 400
    assert _add(api_client, org, "bm_rm", "مسوق").status_code == 403
    page = api_client.get(MK, {"branch": str(org["branch"].id)}, **h["bm_rm"]).json()["page"]
    assert not page["can_write"] and not page["can_target"] and page["week_start"] == "2026-12-19"
    assert [m["key"] for m in page["metrics"]] == ["calls", "leads", "offers", "offers_reg", "visits", "revenue"]
    assert {m["key"] for m in page["metrics"] if m["wka"]} == {"offers", "offers_reg"}
    for m in Marketer.objects.all():
        assert "المسوق".encode() not in bytes(m.name_enc)


def test_targets_weeks_scores_and_wka(api_client, org, clock, monkeypatch):
    h = org["h"]
    _add(api_client, org, "bm_mgr", "خالد المسوق")
    mid = _row(_add(api_client, org, "bm_mgr", "منى المسوقة").json(), "خالد المسوق")["id"]
    # Targets: the manager or the executive, this month or the next.
    targets = {"month": "2026-12", "targets": {"calls": 100, "offers_reg": 8}}
    assert _put(api_client, org, "bm_mkt", mid, targets).status_code == 403
    assert _put(api_client, org, "bm_mgr", mid, {**targets, "month": "2026-10"}).status_code == 400
    assert _put(api_client, org, "bm_exec", mid, targets).status_code == 200
    assert _put(api_client, org, "bm_mgr", mid, targets).status_code == 200
    # The week's figures: this week and the one before; a quarter of the month expected.
    week = {"week": "2026-12-23", "values": {"calls": 30, "offers_reg": 2, "revenue": "12,500"}}
    assert _put(api_client, org, "bm_rm", mid, week).status_code == 403
    assert _put(api_client, org, "bm_mkt", mid, {**week, "week": "2026-12-05"}).status_code == 400
    assert _put(api_client, org, "bm_mkt", mid, {**week, "week": "2026-12-26"}).status_code == 400
    assert _put(api_client, org, "bm_mkt", mid, {**week, "values": {"calls": -1}}).status_code == 400
    page = _put(api_client, org, "bm_mkt", mid, week).json()
    row = _row(page, "خالد المسوق")
    assert row["week"]["revenue"] == 12500 and row["week_score"] == 100.0
    page = _put(api_client, org, "bm_mkt", mid, {"week": "2026-12-23", "values": {"calls": 20, "offers_reg": 1}}).json()
    assert _row(page, "خالد المسوق")["week_score"] == 65.0  # (80 + 50) ÷ 2
    page = _put(api_client, org, "bm_mkt", mid, {"week": "2026-12-12", "values": {"calls": 40, "offers_reg": 2}}).json()
    assert page["week_start"] == "2026-12-12"
    row = _row(page, "خالد المسوق")
    assert row["month"]["calls"] == 60 and row["month"]["offers_reg"] == 3
    assert row["month_score"] == 48.8  # (60 + 37.5) ÷ 2
    assert page["totals"]["month"]["calls"] == 60
    # Sealed; the audit holds counts.
    for r in MarketerWeek.objects.all():
        assert b"12500" not in bytes(r.values_enc)
    assert AuditLog.objects.filter(action="branch_marketer_week").latest("created_at").metadata == {"filled": 2}
    # Beside WKA's lines of the same key.
    assert _open(api_client, org, "bm_mgr").json()["marketers"] == {"offers_reg": 3}
    # Off the list: kept for the month, no more figures.
    page = api_client.delete(f"{MK}{mid}/", **h["bm_mgr"]).json()
    assert _row(page, "خالد المسوق")["removed"]
    assert _put(api_client, org, "bm_mgr", mid, week).status_code == 400
    # Once the month's WKA is signed nothing is written.
    other = _row(page, "منى المسوقة")["id"]
    monkeypatch.setattr(wka, "is_locked", lambda m: True)
    assert _put(api_client, org, "bm_mgr", other, week).status_code == 400
    assert _put(api_client, org, "bm_mgr", other, targets).status_code == 400


def test_a_week_that_started_last_month(api_client, org, clock):
    """1 Jan 2027 is a Friday: the open week started on 26 Dec, so its page shows December, and the
    manager can still set December's target for it (and January's, the current month)."""
    from datetime import date
    clock["now"] = at(9, 5, day=date(2027, 1, 1))
    page = _add(api_client, org, "bm_mgr", "خالد المسوق").json()
    assert page["week_start"] == "2026-12-26" and page["month"] == "2026-12" and page["can_target"]
    mid = _row(page, "خالد المسوق")["id"]
    for month in ("2026-12", "2027-01", "2027-02"):
        assert _put(api_client, org, "bm_mgr", mid, {"month": month, "targets": {"calls": 100}}).status_code == 200, month
    assert _put(api_client, org, "bm_mgr", mid, {"month": "2026-11", "targets": {"calls": 100}}).status_code == 400
    page = _put(api_client, org, "bm_mgr", mid, {"week": "2026-12-26", "values": {"calls": 25}}).json()
    assert _row(page, "خالد المسوق")["week_score"] == 100.0


def test_the_executive_sets_the_figures(api_client, org, clock):
    h = org["h"]
    url = f"{MK}config/"
    items = [{"key": "calls", "label": "المكالمات"}, {"label": "الرسائل"}]
    assert api_client.put(url, {"items": items}, format="json", **h["bm_mgr"]).status_code == 403
    assert api_client.put(url, {"items": []}, format="json", **h["bm_exec"]).status_code == 400
    r = api_client.put(url, {"items": items}, format="json", **h["bm_exec"])
    assert r.status_code == 200
    keys = [m["key"] for m in r.json()["metrics"]]
    assert keys[0] == "calls" and len(set(keys)) == 2
