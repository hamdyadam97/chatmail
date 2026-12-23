"""«لماذا X؟» — what each WKA item cost the final score: every loss is
(100 − its percentage) × its share of the final, the losses add up to 100 −
the final, and the report and the page show the same numbers."""
import io
from datetime import datetime, timezone

import pytest
from pypdf import PdfReader

from apps import vault
from apps.branch_meetings import wka, wka_explain, wka_pdf
from apps.branch_meetings.models import SupervisoryVisit, WkaMonth

from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka import WKA, _find, _open, _put
from .test_signed_requests import _png

pytestmark = pytest.mark.django_db


def _leaves(node):
    for c in node.get("children", []):
        if "children" in c:
            yield from _leaves(c)
        else:
            yield c


def _visit(o, m, score):
    v = SupervisoryVisit.objects.create(wka=m, branch=m.branch, created_by=o["ex"], status="recorded", mode="in_person",
                                        scheduled_at=datetime(2026, 12, 20, 8, tzinfo=timezone.utc))
    v.report_enc = vault.seal_json({"minutes": "", "score": score}, purpose="branch-visit-report", owner=v.id)
    v.save()


def test_losses_add_up_and_explain(api_client, org, clock):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    assert _put(api_client, org, "bm_exec", wid, "targets",
                {"rev_total": 100000, "rev_internal": 100000, "expenses": 50000}).status_code == 200
    assert _put(api_client, org, "bm_mgr", wid, "values",
                {"rev_total": 87500, "rev_internal": 100000, "expenses": 46000, "close_late": 1,
                 "trn_comments": 12, "hr_score": 90, "rec_full": 30, "rec_comments": 15}).status_code == 200
    _visit(org, WkaMonth.objects.get(id=wid), 88)
    body = api_client.get(f"{WKA}{wid}/", **org["h"]["bm_mgr"]).json()
    tree, steps = body["tree"], body["explain"]["steps"]
    # The visit is half of the final: 12 points × 50% = 6.
    visit = _find(tree, "visit")
    assert visit["share"] == 0.5 and abs(visit["loss"] - 6) < 1e-6
    assert steps["visit"]["loss"] == 6 and steps["final"]["pct"] == body["final"]
    # Every node's loss is its children's (to the rounding of the shown percentages), and all of them 100 − final.
    leaves = [ln for ln in _leaves(tree) if ln.get("loss") is not None]
    assert abs(sum(ln["loss"] for ln in leaves) - (100 - body["final"])) < 0.1
    assert abs(steps["total_loss"] - round(100 - body["final"], 2)) < 1e-6
    fin = _find(tree, "fin")
    assert abs(sum(c["loss"] for c in fin["children"] if c.get("loss") is not None) - fin["loss"]) < 0.1
    # A line left out costs nothing; information never does.
    assert _find(tree, "coll_cont")["loss"] is None and _find(tree, "rev_external")["status"] == "no_target"
    assert all(ln["loss"] is None for ln in _leaves(tree) if ln["kind"] in ("count", "info"))
    # The sentences: what lowered it, what scored full, what was left out.
    why = fin["why"]
    assert why["calc"].startswith("متوسط") and why["top"] and why["top"][0]["loss"] > 0
    rev = _find(tree, "fin_rev")
    assert "إيرادات التسجيل الداخلي" in rev["why"]["full"]
    assert {"label": "إيرادات التسجيل الخارجي", "reason": "لم يُحدَّد المستهدف"} in rev["why"]["out"]
    assert {"label": "التسويق الخارجي", "reason": "بنوده كلها للمعلومة"} in _find(tree, "mkt")["why"]["out"]
    # The rubric reads as points: 45 of 100 for «الاستقبال».
    assert _find(tree, "adm_rec")["why"]["calc"].startswith("مجموع الدرجات 45 من 100")
    reasons = body["explain"]["reasons"]
    assert reasons[0]["label"] == "الزيارة الإشرافية" and reasons[0]["loss"] == 6
    assert reasons == sorted(reasons, key=lambda r: -r["loss"]) and len(reasons) <= wka_explain.TOP_REASONS
    # The report: the same steps, eight-ish pages, the reference on it.
    m = WkaMonth.objects.select_related("branch", "branch__institute").get(id=wid)
    result = wka.evaluate(m)
    data = wka_pdf.build(wka=m, result=result, visits=[], signer_name=org["mgr"].shown_name, signature_png=_png(),
                         when="05/01/2027 10:00", date="05/01/2027", reference="WKA-TEST-1", version=1, trial=True)
    pages = PdfReader(io.BytesIO(data)).pages
    assert len(pages) >= 6 and "WKA-TEST-1" in pages[0].extract_text()


def test_no_visit_and_empty_month(api_client, org, clock):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    body = api_client.get(f"{WKA}{wid}/", **org["h"]["bm_mgr"]).json()
    steps = body["explain"]["steps"]
    assert body["no_visit"] and steps["visit"]["loss"] is None
    if body["final"] is None:
        assert steps["total_loss"] is None and body["explain"]["reasons"] == []
    else:
        assert "بدون زيارة إشرافية" in steps["final"]["calc"]
    m = WkaMonth.objects.select_related("branch", "branch__institute").get(id=wid)
    data = wka_pdf.build(wka=m, result=wka.evaluate(m), visits=[], signer_name="x", signature_png=None, when="-",
                         date="-", reference="R", version=1, trial=False)
    assert data[:4] == b"%PDF"
