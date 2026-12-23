"""«تحليل الأداء» PDF (user decision 2026-12-23): the executives and the
system administrators download it — with one of their own finished AI
write-ups if they choose — or send it as a correspondence; the audit log
holds counts only."""
import io

import pytest
from pypdf import PdfReader

from apps.audit.models import AuditLog
from apps.correspondence.models import Correspondence, EncryptedAttachment
from apps.correspondence.services import can_read

from .correspondence_utils import _blob_root  # noqa: F401 — sealed files land in a temp dir
from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka_analysis import ANALYSIS, _month_with
from apps.branch_meetings import wka_analysis

pytestmark = pytest.mark.django_db


def _text(content: bytes) -> str:
    return "\n".join(p.extract_text() for p in PdfReader(io.BytesIO(content)).pages)


def _ai(api_client, org, settings, monkeypatch, who="bm_exec"):
    settings.ANTHROPIC_API_KEY = "test-key"
    settings.WKA_AI_SYNC = True
    monkeypatch.setattr(wka_analysis, "_call_model", lambda body: {
        "summary": "خلاصة الشهر هنا [B1]", "branches": [{"code": "[B1]", "headline": "عنوان الفرع هنا",
                                                            "points": ["نقطة"], "actions": ["إجراء"]}],
        "recommendations": ["توصية عامة هنا"], "watch": ["متابعة قادمة هنا"]})
    r = api_client.post(f"{ANALYSIS}ai/", {"month": "2026-12"}, format="json", **org["h"][who])
    assert r.status_code == 201 and r.json()["status"] == "done"
    return r.json()["id"]


def test_download_with_and_without_the_ai_write_up(api_client, org, clock, settings, monkeypatch):
    h = org["h"]
    _month_with(api_client, org, "2026-11", 90000)
    _month_with(api_client, org, "2026-12", 60000)
    for who in ("bm_mgr", "bm_rm", "bm_fin"):
        assert api_client.get(f"{ANALYSIS}pdf/", {"month": "2026-12"}, **h[who]).status_code == 403
    r = api_client.get(f"{ANALYSIS}pdf/", {"month": "2026-12"}, **h["bm_exec"])
    assert r.status_code == 200 and r["Content-Type"] == "application/pdf" and r.content.startswith(b"%PDF")
    assert "wka-analysis-2026-12.pdf" in r["Content-Disposition"]
    text = _text(r.content)
    assert "ترتيب الفروع" in text and "التحليل المكتوب" not in text
    ai = _ai(api_client, org, settings, monkeypatch)
    text = _text(api_client.get(f"{ANALYSIS}pdf/", {"month": "2026-12", "ai": ai}, **h["bm_exec"]).content)
    for mark in ("التحليل المكتوب", "خلاصة الشهر هنا", "عنوان الفرع هنا", "توصية عامة هنا", "متابعة قادمة هنا"):
        assert mark in text, mark
    # Someone else's write-up, or another month's: refused.
    assert api_client.get(f"{ANALYSIS}pdf/", {"month": "2026-12", "ai": ai}, **h["bm_admin"]).status_code == 403
    assert api_client.get(f"{ANALYSIS}pdf/", {"month": "2026-11", "ai": ai}, **h["bm_exec"]).status_code == 400
    logs = list(AuditLog.objects.filter(action="branch_wka_analysis_pdf").values_list("metadata", flat=True))
    assert logs == [{"branches": 1, "ai": False}, {"branches": 1, "ai": True}]


def test_send_as_a_correspondence(api_client, org, clock, settings, monkeypatch):
    h = org["h"]
    _month_with(api_client, org, "2026-12", 60000)
    body = {"month": "2026-12", "to_ids": [str(org["rm"].id)], "cc_ids": [str(org["mgr"].id)], "note": "للاطلاع"}
    assert api_client.post(f"{ANALYSIS}send/", body, format="json", **h["bm_mgr"]).status_code == 403
    assert api_client.post(f"{ANALYSIS}send/", {**body, "to_ids": []}, format="json", **h["bm_exec"]).status_code == 400
    ai = _ai(api_client, org, settings, monkeypatch)
    r = api_client.post(f"{ANALYSIS}send/", {**body, "ai": ai}, format="json", **h["bm_exec"])
    assert r.status_code == 201, r.content
    c = Correspondence.objects.get(id=r.json()["correspondence_id"])
    assert can_read(org["rm"], c) and can_read(org["mgr"], c) and not can_read(org["fin"], c)
    att = EncryptedAttachment.objects.filter(correspondence=c).select_related("stored_file")
    assert att.count() == 1
    meta = AuditLog.objects.get(action="branch_wka_analysis_sent").metadata
    assert meta == {"branches": 1, "ai": True, "to": 1, "cc": 1}
