"""«زيارات الفصول» — trainers are names only; the branch manager or the training
head scores a visit on the form's items; the month's visits against «2 per
trainer» are a line of WKA's training section."""
import pytest

from apps.audit.models import AuditLog
from apps.branch_meetings import class_visits, wka
from apps.branch_meetings.models import ClassVisit, Trainer, WkaMonth

from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka import _find, _open

pytestmark = pytest.mark.django_db

CV = f"{API}class-visits/"
ALL4 = {"prep": 4, "clarity": 4, "engage": 4, "time": 4, "practice": 4}


def _page(api_client, o, who, **params):
    return api_client.get(CV, {"branch": str(o["branch"].id), **params}, **o["h"][who])


def _add(api_client, o, who, name):
    return api_client.post(f"{CV}trainers/", {"branch": str(o["branch"].id), "name": name}, format="json", **o["h"][who])


def _visit(api_client, o, who, trainer, scores=ALL4, day="2026-12-23", **extra):
    body = {"branch": str(o["branch"].id), "trainer": trainer, "date": day, "scores": scores, **extra}
    return api_client.post(CV, body, format="json", **o["h"][who])


def _trainer_id(page, name):
    return next(t["id"] for t in page["trainers"] if t["name"] == name)


def test_who_keeps_the_list_and_who_reads(api_client, org, clock):
    h = org["h"]
    for who in ("bm_mgr", "bm_fin", "bm_rm", "bm_exec", "bm_admin"):
        assert api_client.get(f"{API}meta/", **h[who]).json()["can_class_visits"], who
    for who in ("bm_mkt", "bm_out", "bm_clerk"):
        assert not api_client.get(f"{API}meta/", **h[who]).json()["can_class_visits"], who
        assert api_client.get(CV, **h[who]).json() == {"branches": [], "page": None}
        assert _page(api_client, org, who).status_code == 403
        assert _add(api_client, org, who, "مدرب").status_code == 403
    # The manager and the training head keep the list; the regional manager only reads.
    assert _add(api_client, org, "bm_mgr", "أحمد المدرب").status_code == 201
    r = _add(api_client, org, "bm_fin", "سارة المدربة")
    assert r.status_code == 201 and r.json()["role"] == "head"
    assert _add(api_client, org, "bm_mgr", "أحمد  المدرب").status_code == 400  # the same name
    assert _add(api_client, org, "bm_rm", "مدرب ثالث").status_code == 403
    page = _page(api_client, org, "bm_rm").json()["page"]
    assert page["role"] == "regional" and not page["can_write"] and not page["can_edit_trainers"]
    assert {t["name"] for t in page["trainers"]} == {"أحمد المدرب", "سارة المدربة"}
    assert page["progress"] == {"pct": 0.0, "detail": "0 زيارة من 4 مطلوبة (2 مدرب × 2)"}
    assert page["suggestion"]["name"] in {"أحمد المدرب", "سارة المدربة"}
    # Names are sealed; the audit has no names.
    for t in Trainer.objects.all():
        assert "المدرب".encode() not in bytes(t.name_enc)
    assert AuditLog.objects.filter(action="branch_trainer_added").count() == 2
    assert all(not a.metadata for a in AuditLog.objects.filter(action="branch_trainer_added"))


def test_a_visit_its_score_and_wka(api_client, org, clock, monkeypatch):
    h = org["h"]
    _add(api_client, org, "bm_mgr", "أحمد المدرب")
    page = _add(api_client, org, "bm_mgr", "سارة المدربة").json()
    ahmed, sara = _trainer_id(page, "أحمد المدرب"), _trainer_id(page, "سارة المدربة")
    # Every item scored 1–5; today or earlier this month only.
    assert _visit(api_client, org, "bm_fin", ahmed, {**ALL4, "time": None}).status_code == 400
    assert _visit(api_client, org, "bm_fin", ahmed, {**ALL4, "time": 6}).status_code == 400
    assert _visit(api_client, org, "bm_fin", ahmed, day="2026-12-24").status_code == 400
    assert _visit(api_client, org, "bm_fin", ahmed, day="2026-11-30").status_code == 400
    assert _visit(api_client, org, "bm_rm", ahmed).status_code == 403
    r = _visit(api_client, org, "bm_fin", ahmed, course="دبلوم المحاسبة", present=12, notes="شرح ممتاز يحتاج أمثلة")
    assert r.status_code == 201, r.content
    page = r.json()
    v = page["visits"][0]
    assert v["score"] == 80.0 and v["trainer"]["name"] == "أحمد المدرب" and v["present"] == 12
    assert v["course"] == "دبلوم المحاسبة" and v["notes"] == "شرح ممتاز يحتاج أمثلة" and v["can_delete"]
    assert len(v["scores"]) == 5 and v["scores"][0]["label"] == "التحضير وخطة المحاضرة"
    assert page["progress"]["pct"] == 25.0 and page["suggestion"]["id"] == sara
    row = ClassVisit.objects.get()
    assert "ممتاز".encode() not in bytes(row.report_enc) and "المحاسبة".encode() not in bytes(row.report_enc)
    audit = AuditLog.objects.get(action="branch_class_visit")
    assert audit.metadata == {"items": 5, "notes": True}
    trainer_row = next(t for t in page["trainers"] if t["id"] == ahmed)
    assert trainer_row["visits"] == 1 and trainer_row["avg"] == 80.0 and trainer_row["last"] == "2026-12-23"
    # WKA's training section counts it: 1 visit of 2 trainers × 2.
    _open(api_client, org, "bm_exec")
    line = _find(wka.evaluate(WkaMonth.objects.get())["final"], "class_visits")
    assert line["pct"] == 25.0 and line["formula"] == "1 زيارة من 4 مطلوبة (2 مدرب × 2)"
    # A third visit to the same trainer counts up to the target only.
    _visit(api_client, org, "bm_mgr", ahmed)
    assert _visit(api_client, org, "bm_mgr", ahmed).json()["progress"]["pct"] == 50.0
    # Only its recorder deletes a visit.
    vid = str(row.id)
    assert api_client.delete(f"{CV}{vid}/", **h["bm_mgr"]).status_code == 403
    assert api_client.delete(f"{CV}{vid}/", **h["bm_rm"]).status_code == 403
    assert api_client.delete(f"{CV}{vid}/", **h["bm_fin"]).status_code == 200
    # A removed trainer stays for the month but is not suggested nor visited.
    r = api_client.delete(f"{CV}trainers/{sara}/", **h["bm_rm"])
    assert r.status_code == 403
    page = api_client.delete(f"{CV}trainers/{sara}/", **h["bm_mgr"]).json()
    assert next(t for t in page["trainers"] if t["id"] == sara)["removed"]
    assert page["suggestion"] is None  # Ahmed has his 2, Sara is off the list
    assert _visit(api_client, org, "bm_mgr", sara).status_code == 400
    # Once the month's WKA is signed nothing is written.
    monkeypatch.setattr(wka, "is_locked", lambda m: True)
    assert _visit(api_client, org, "bm_mgr", ahmed).status_code == 400
    assert not _page(api_client, org, "bm_mgr").json()["page"]["can_write"]


def test_the_executive_edits_the_form(api_client, org, clock, branch_a):
    h = org["h"]
    body = {"items": [{"label": "الشرح"}, {"label": "الالتزام"}], "target": 1}
    assert api_client.put(f"{CV}config/", body, format="json", **h["bm_mgr"]).status_code == 403
    assert api_client.put(f"{CV}config/", {"items": []}, format="json", **h["bm_exec"]).status_code == 400
    assert api_client.put(f"{CV}config/", {"target": 0}, format="json", **h["bm_exec"]).status_code == 400
    r = api_client.put(f"{CV}config/", body, format="json", **h["bm_exec"])
    assert r.status_code == 200 and r.json()["target"] == 1
    keys = [i["key"] for i in r.json()["rubric"]]
    assert len(keys) == 2 and len(set(keys)) == 2
    tid = _trainer_id(_add(api_client, org, "bm_mgr", "أحمد المدرب").json(), "أحمد المدرب")
    assert _visit(api_client, org, "bm_mgr", tid).status_code == 400  # the old items
    r = _visit(api_client, org, "bm_mgr", tid, {keys[0]: 5, keys[1]: 3})
    assert r.status_code == 201 and r.json()["visits"][0]["score"] == 80.0
    assert r.json()["progress"]["pct"] == 100.0
    # A branch with no trainers leaves the WKA line out.
    assert class_visits.month_progress(branch_a, clock["now"].date())[0] is None
