"""«قارن بالذكاء الاصطناعي» — weeks or months side by side, branch by branch, for
the executives and the system administrators. The numbers and the charts come
from us; the model gets codes and numbers only, and picks the charts and writes
the analysis; everything stays sealed for the one who asked."""
import json
from datetime import date

import pytest

from apps.audit.models import AuditLog
from apps.branch_meetings import ai_compare
from apps.branch_meetings.models import AiComparison, BranchMeeting, BranchSite

from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka_analysis import _month_with

pytestmark = pytest.mark.django_db

COMPARE = f"{API}compare/"


def _meetings(o):
    BranchSite.objects.filter(branch=o["branch"]).update(enabled_since=date(2026, 11, 1))
    for d, st in ((13, "held"), (14, "held"), (20, "held"), (21, "missed")):
        BranchMeeting.objects.create(branch=o["branch"], date=date(2026, 12, d), status=st, manager=o["mgr"])


def test_weeks_side_by_side_and_who_may(api_client, org, clock):
    h, bid = org["h"], str(org["branch"].id)
    _meetings(org)
    q = {"kind": "weeks", "periods": "2026-12-19,2026-12-12"}
    for who in ("bm_mgr", "bm_rm", "bm_fin"):
        assert api_client.get(COMPARE, q, **h[who]).status_code == 403
    r = api_client.get(COMPARE, q, **h["bm_exec"])
    assert r.status_code == 200, r.content
    data = r.json()["data"]
    assert data["periods"] == ["2026-12-12", "2026-12-19"] and data["branches"][0]["id"] == bid
    assert data["values"][bid]["2026-12-12"]["held"] == 2 and data["values"][bid]["2026-12-19"]["held"] == 1
    assert data["default_charts"] and data["default_charts"][0]["kind"] == "bars"
    assert r.json()["ai_enabled"] is False and r.json()["comparisons"] == []
    # A Wednesday inside a week counts as its Saturday; a week that has not started is refused.
    assert api_client.get(COMPARE, {"kind": "weeks", "periods": "2026-12-16,2026-12-19"},
                          **h["bm_exec"]).json()["data"]["periods"] == ["2026-12-12", "2026-12-19"]
    for bad in ({"kind": "weeks", "periods": "2026-12-26"}, {"kind": "weeks", "periods": "x"},
                {"kind": "days", "periods": "2026-12-19"},
                {"kind": "weeks", "periods": "2026-12-19", "branches": bid},
                {"kind": "weeks", "periods": "2026-12-19", "branches": "00000000-0000-0000-0000-000000000000"},
                {"kind": "months", "periods": ",".join(f"2026-{m:02d}" for m in range(5, 13))}):
        assert api_client.get(COMPARE, bad, **h["bm_admin"]).status_code == 400, bad


def test_months_with_wka(api_client, org, clock):
    h, bid = org["h"], str(org["branch"].id)
    _meetings(org)
    _month_with(api_client, org, "2026-11", 90000)
    _month_with(api_client, org, "2026-12", 60000)
    r = api_client.get(COMPARE, {"kind": "months", "periods": "2026-11,2026-12,2026-10", "branches": bid},
                       **h["bm_exec"])
    assert r.status_code == 200, r.content
    data = r.json()["data"]
    nov, dec, oct_ = (data["values"][bid][k] for k in ("2026-11", "2026-12", "2026-10"))
    assert nov["wka_departments"] > dec["wka_departments"] and oct_["wka_departments"] is None
    assert data["section_values"][bid]["2026-12"]["fin"] < data["section_values"][bid]["2026-11"]["fin"]
    assert dec["score"] is not None and dec["missed"] == 1
    # An old month nobody opened is not created by looking at it.
    from apps.branch_meetings.models import WkaMonth
    assert not WkaMonth.objects.filter(branch=org["branch"], month=date(2026, 10, 1)).exists()
    assert any(c["kind"] == "sections" for c in data["default_charts"])


def test_ai_comparison_anonymous_sealed_and_private(api_client, org, clock, settings, monkeypatch):
    h, bid = org["h"], str(org["branch"].id)
    name = org["branch"].name
    _meetings(org)
    _month_with(api_client, org, "2026-11", 90000)
    _month_with(api_client, org, "2026-12", 60000)
    body = {"kind": "months", "periods": ["2026-11", "2026-12"], "branches": []}
    assert api_client.post(f"{COMPARE}ai/", body, format="json", **h["bm_exec"]).status_code == 409
    settings.ANTHROPIC_API_KEY = "test-key"
    settings.WKA_AI_SYNC = True
    sent = {}

    def fake(payload, kind):
        sent["body"], sent["kind"] = payload, kind
        return {"summary": "[B1] نزل في المالية.", "findings": ["تقييم الأقسام في [B1] نزل"],
                "branches": [{"code": "B1", "headline": "[B1] تراجع", "points": ["المالي"], "actions": ["متابعة"]}],
                "recommendations": ["زيارة [B1]"],
                "charts": [
                    {"kind": "line", "metric": "wka_departments", "branch": "", "title": "الأقسام", "caption": "نزل"},
                    {"kind": "sections", "metric": "", "branch": "[B1]", "title": "الأقسام", "caption": "المالي"},
                    {"kind": "sections", "metric": "", "branch": "[B9]", "title": "x", "caption": ""},
                    {"kind": "bars", "metric": "bogus", "branch": "", "title": "x", "caption": ""},
                    {"kind": "pie", "metric": "score", "branch": "", "title": "x", "caption": ""},
                ]}

    monkeypatch.setattr(ai_compare, "_call_model", fake)
    assert api_client.post(f"{COMPARE}ai/", body, format="json", **h["bm_mgr"]).status_code == 403
    r = api_client.post(f"{COMPARE}ai/", body, format="json", **h["bm_exec"])
    assert r.status_code == 201, r.content
    out = r.json()
    dumped = json.dumps(sent["body"], ensure_ascii=False)
    assert name not in dumped and org["branch"].institute.name not in dumped and bid not in dumped
    assert "[B1]" in dumped and "60000" not in dumped and sent["kind"] == "months"
    assert out["status"] == "done" and out["result"]["summary"] == f"{name} نزل في المالية."
    assert out["result"]["branches"][0] == {"branch": name, "branch_id": bid, "headline": f"{name} تراجع",
                                            "points": ["المالي"], "actions": ["متابعة"]}
    # Only drawable charts stay: a line over two months becomes bars; unknown codes, metrics and kinds go.
    assert [(c["kind"], c["metric"], c["branch"]) for c in out["result"]["charts"]] == [
        ("bars", "wka_departments", ""), ("sections", "", bid)]
    assert out["data"]["values"][bid]["2026-12"]["wka_departments"] is not None
    row = AiComparison.objects.get(id=out["id"])
    for blob in (row.dataset_enc, row.result_enc):
        assert name.encode() not in bytes(blob) and "المالية".encode() not in bytes(blob)
    assert row.periods == ["2026-11", "2026-12"] and row.branches == 1
    # Theirs only.
    assert api_client.get(f"{COMPARE}ai/{out['id']}/", **h["bm_admin"]).status_code == 403
    assert api_client.get(f"{COMPARE}ai/{out['id']}/", **h["bm_exec"]).json()["result"]["findings"] == [
        f"تقييم الأقسام في {name} نزل"]
    listed = api_client.get(COMPARE, {"kind": "weeks", "periods": "2026-12-19,2026-12-12"}, **h["bm_exec"]).json()
    assert listed["ai_enabled"] is True and listed["comparisons"][0]["id"] == out["id"]
    assert "data" not in listed["comparisons"][0]
    meta = AuditLog.objects.get(action="branch_ai_comparison").metadata
    assert meta == {"kind": "months", "branches": 1, "periods": 2, "ok": True}

    def broken(payload, kind):
        raise ValueError("boom")

    monkeypatch.setattr(ai_compare, "_call_model", broken)
    r = api_client.post(f"{COMPARE}ai/", {**body, "kind": "weeks", "periods": ["2026-12-12", "2026-12-19"]},
                        format="json", **h["bm_admin"])
    assert r.status_code == 201 and r.json()["status"] == "failed" and r.json()["error"]
    assert r.json()["result"] is None and r.json()["data"]["kind"] == "weeks"
