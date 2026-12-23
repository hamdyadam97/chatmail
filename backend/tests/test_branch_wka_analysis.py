"""«تحليل الأداء» — the executives and the system administrators see every branch
beside its previous month (up/down, what dropped and rose, the ranking); «حلّل
بالذكاء الاصطناعي» sends percentages and item names under branch codes only,
and keeps the answer sealed for the one who asked."""
import json

import pytest

from apps.audit.models import AuditLog
from apps.branch_meetings import wka_analysis
from apps.branch_meetings.models import WkaAnalysis, WkaMember

from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka import WKA, _open, _put

pytestmark = pytest.mark.django_db

ANALYSIS = f"{WKA}analysis/"


def _month_with(api_client, o, month, revenue):
    wid = _open(api_client, o, "bm_exec", month).json()["id"]
    assert _put(api_client, o, "bm_exec", wid, "targets", {"rev_total": 100000, "reg_dip": 100}).status_code == 200
    assert _put(api_client, o, "bm_mgr", wid, "values", {"rev_total": revenue, "reg_dip": 100}).status_code == 200
    return wid


def test_who_sees_it_and_the_comparison(api_client, org, clock):
    h = org["h"]
    _month_with(api_client, org, "2026-11", 90000)
    wid = _month_with(api_client, org, "2026-12", 60000)
    for who in ("bm_mgr", "bm_rm", "bm_fin"):
        assert api_client.get(ANALYSIS, {"month": "2026-12"}, **h[who]).status_code == 403
    assert not api_client.get(f"{API}meta/", **h["bm_mgr"]).json()["can_wka_analysis"]
    assert api_client.get(f"{API}meta/", **h["bm_admin"]).json()["can_wka_analysis"]
    r = api_client.get(ANALYSIS, {"month": "2026-12"}, **h["bm_exec"])
    assert r.status_code == 200, r.content
    body = r.json()
    row = body["rows"][0]
    assert row["wka_id"] == wid and row["prev"]["month"] == "2026-11"
    # Revenue 90% → 60%: the finance section and the departments went down, and it is the top drop.
    assert row["delta"]["sections"]["fin"] < 0 and row["delta"]["departments"] < 0 and row["trend"] == "down"
    assert row["drops"][0]["key"] == "rev_total" and row["drops"][0]["prev_pct"] == 90 and row["drops"][0]["pct"] == 60
    assert row["rank"] == 1 and row["prev_rank"] == 1 and row["no_visit_months"] == 2
    assert body["totals"]["down"] == 1 and body["ai_enabled"] is False and body["analyses"] == []
    # The system administrator joins the months (as «مدير النظام») and reads the same — never edits.
    r = api_client.get(ANALYSIS, {"month": "2026-12"}, **h["bm_admin"])
    assert r.status_code == 200 and r.json()["rows"][0]["wka_id"] == wid
    assert WkaMember.objects.filter(wka_id=wid, user=org["admin"], role="admin").exists()
    detail = api_client.get(f"{WKA}{wid}/", **h["bm_admin"]).json()
    assert not detail["can_edit"] and not detail["can_target"]


def test_ai_analysis_anonymous_sealed_and_private(api_client, org, clock, settings, monkeypatch):
    h = org["h"]
    _month_with(api_client, org, "2026-11", 90000)
    _month_with(api_client, org, "2026-12", 60000)
    name = org["branch"].name
    # Not enabled without a key.
    assert api_client.post(f"{ANALYSIS}ai/", {"month": "2026-12"}, format="json", **h["bm_exec"]).status_code == 409
    settings.ANTHROPIC_API_KEY = "test-key"
    settings.WKA_AI_SYNC = True
    sent = {}

    def fake(body):
        sent["body"] = body
        return {"summary": "[B1] تراجع في المالية.", "branches": [
            {"code": "[B1]", "headline": "[B1] نزل عن الشهر السابق", "points": ["الإيرادات 60%"],
             "actions": ["متابعة التحصيل"]}], "recommendations": ["زيارة [B1]"], "watch": []}

    monkeypatch.setattr(wka_analysis, "_call_model", fake)
    assert api_client.post(f"{ANALYSIS}ai/", {"month": "2026-12"}, format="json", **h["bm_mgr"]).status_code == 403
    r = api_client.post(f"{ANALYSIS}ai/", {"month": "2026-12"}, format="json", **h["bm_exec"])
    assert r.status_code == 201, r.content
    out = r.json()
    # What went out: codes, percentages and item names — no branch or institute name, no amounts.
    dumped = json.dumps(sent["body"], ensure_ascii=False)
    assert name not in dumped and org["branch"].institute.name not in dumped and "[B1]" in dumped
    assert "60000" not in dumped and "إيرادات التسجيل الكلية" in dumped
    # What came back: the codes put back as the branch's name; stored sealed.
    assert out["status"] == "done" and out["result"]["summary"] == f"{name} تراجع في المالية."
    assert out["result"]["branches"][0]["branch"] == name and out["result"]["recommendations"] == [f"زيارة {name}"]
    row = WkaAnalysis.objects.get(id=out["id"])
    assert name.encode() not in bytes(row.result_enc) and "المالية".encode() not in bytes(row.result_enc)
    # Theirs only: the admin may analyse too, but not read the executive's.
    assert api_client.get(f"{ANALYSIS}ai/{out['id']}/", **h["bm_admin"]).status_code == 403
    assert api_client.get(f"{ANALYSIS}ai/{out['id']}/", **h["bm_exec"]).json()["result"]["branches"][0]["actions"] \
        == ["متابعة التحصيل"]
    assert api_client.get(ANALYSIS, {"month": "2026-12"}, **h["bm_exec"]).json()["analyses"][0]["id"] == out["id"]
    meta = AuditLog.objects.get(action="branch_wka_ai_analysis").metadata
    assert meta == {"branches": 1, "ok": True}
    # A failure ends as «تعذر» with a fixed message.

    def broken(body):
        raise ValueError("boom")

    monkeypatch.setattr(wka_analysis, "_call_model", broken)
    r = api_client.post(f"{ANALYSIS}ai/", {"month": "2026-12"}, format="json", **h["bm_admin"])
    assert r.status_code == 201 and r.json()["status"] == "failed" and r.json()["error"] and r.json()["result"] is None
