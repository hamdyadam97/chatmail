"""«تقرير الشهر المفصّل» and «التسويق حسب البرنامج» (user decision 2026-12-28):
the month of one branch — recommendations and how they went, the department
reports, decisions and directives — for the members of its meetings, a head
seeing their department only; per programme the inquiries and registrations
against the month's target."""
from datetime import date, timedelta

import pytest

from apps import vault
from apps.audit.models import AuditLog
from apps.branch_meetings.models import BranchMeeting, MeetingAction, MeetingItem, ProgramTarget, ReportField

from .test_branch_meetings import API, DAY, _check_in, _item, _start, at, clock, org  # noqa: F401 — the shared fixtures

pytestmark = pytest.mark.django_db

DETAIL = f"{API}month-detail/"


def _pf(program, metric):
    return str(ReportField.objects.get(program=program, metric=metric, active=True).id)


def _month(api_client, o, who, month="2026-12"):
    return api_client.get(DETAIL, {"branch": str(o["branch"].id), "month": month}, **o["h"][who])


def _program(rep, key):
    return next(p for p in rep["programs"] if p["key"] == key)


@pytest.fixture
def month(api_client, org, clock):
    """Two days of minutes (Wednesday 23 and Thursday 24 December) and one of
    last month's marketing reports."""
    h = org["h"]
    nov = BranchMeeting.objects.create(branch=org["branch"], date=date(2026, 11, 25), status="held", manager=org["mgr"])
    item = MeetingItem(meeting=nov, department="marketing", author=org["mkt"])
    item.body_enc = vault.seal_json({"values": [{"field_id": _pf("diplomas", "registered"), "label": "x", "kind": "number",
                                                 "value": "5"}]}, purpose="branch-meeting-item", owner=item.id)
    item.save()

    mid = _start(api_client, org).json()["id"]
    for who in ("bm_mkt", "bm_fin"):
        assert _check_in(api_client, org, who, mid).status_code == 200
    r = _item(api_client, org, "bm_mkt", mid, "marketing", {
        _pf("diplomas", "inquiries"): "10", _pf("diplomas", "registered"): "4", _pf("courses", "registered"): "2"})
    assert r.status_code == 200, r.content
    revenue = str(ReportField.objects.get(department="finance", branch__isnull=True, label="الإيرادات").id)
    _item(api_client, org, "bm_fin", mid, "finance", {revenue: "900"})
    api_client.post(f"{API}{mid}/approve/", {"department": "marketing", "note": "ركزوا على الدبلومات"}, format="json",
                    **h["bm_mgr"])
    for text, dept in (("حملة تسويق للدبلومات", "marketing"), ("تحصيل الدفعة المتأخرة", "finance"), ("صيانة المعمل", ""),
                       ("بند يُلغى", "")):
        assert api_client.post(f"{API}{mid}/add-action/", {"text": text, "department": dept}, format="json",
                               **h["bm_mgr"]).status_code == 200
    api_client.post(f"{API}{mid}/decisions/", {"text": "يوم مفتوح للتسجيل السبت"}, format="json", **h["bm_mgr"])
    dropped = MeetingAction.objects.filter(meeting_id=mid, department="").order_by("created_at").last()
    api_client.post(f"{API}actions/{dropped.id}/", {"status": "dropped"}, format="json", **h["bm_mgr"])
    api_client.post(f"{API}{mid}/close/", {}, format="json", **h["bm_mgr"])

    clock["now"] = at(9, 5, DAY + timedelta(days=1))
    mid2 = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_mkt", mid2)
    _item(api_client, org, "bm_mkt", mid2, "marketing", {_pf("diplomas", "inquiries"): "0", _pf("diplomas", "registered"): "3"})
    mk = MeetingAction.objects.get(department="marketing")
    assert api_client.post(f"{API}actions/{mk.id}/", {"status": "done"}, format="json", **h["bm_mkt"]).status_code == 200
    api_client.post(f"{API}{mid2}/close/", {}, format="json", **h["bm_mgr"])
    return {"mid": mid, "mid2": mid2}


def test_who_reads_the_month(api_client, org, clock, month):
    for who in ("bm_out", "bm_plain", "bm_admin"):
        assert _month(api_client, org, who).status_code == 403, who
    assert api_client.get(DETAIL, {"month": "2026-12"}, **org["h"]["bm_mgr"]).status_code == 400
    for who in ("bm_mgr", "bm_exec", "bm_rm"):
        rep = _month(api_client, org, who).json()
        assert rep["scope"] == "full" and len(rep["actions"]) == 4 and rep["decisions"], who
    # A head: their department only — its reports, recommendations and directives.
    fin = _month(api_client, org, "bm_fin").json()
    assert fin["scope"] == "department" and [d["key"] for d in fin["departments"]] == ["finance", "training"]
    assert [a["department"] for a in fin["actions"]] == ["finance"]
    assert [d["department"] for d in fin["reports"]] == ["finance"]
    assert fin["decisions"] == [] and fin["directives"] == [] and fin["programs"] is None
    mkt = _month(api_client, org, "bm_mkt").json()
    assert [a["department"] for a in mkt["actions"]] == ["marketing"]
    assert mkt["directives"][0]["text"] == "ركزوا على الدبلومات" and mkt["programs"] is not None
    assert not mkt["can_target"]
    # A month with no meetings of theirs.
    assert _month(api_client, org, "bm_fin", "2026-10").status_code == 403


def test_recommendations_and_how_they_went(api_client, org, clock, month):
    clock["now"] = at(12, 0, date(2026, 12, 31))
    rep = _month(api_client, org, "bm_mgr").json()
    by = {a["text"]: a for a in rep["actions"]}
    done = by["حملة تسويق للدبلومات"]
    assert done["status"] == "done" and done["done_days"] == 1 and done["done_in_month"] and done["done_by"]
    late = by["تحصيل الدفعة المتأخرة"]
    assert late["status"] == "open" and late["open_days"] == 8 and late["overdue"]
    assert by["بند يُلغى"]["status"] == "dropped"
    sm = rep["actions_summary"]
    assert (sm["total"], sm["done"], sm["open"], sm["dropped"], sm["overdue"], sm["rate"], sm["avg_days"]) == (3, 1, 2, 1, 2, 33, 1.0)
    assert [d["date"] for d in rep["days"]] == ["2026-12-23", "2026-12-24"] and all(d["meeting_id"] for d in rep["days"])
    mk = next(d for d in rep["reports"] if d["department"] == "marketing")
    assert mk["days"] == 2 and mk["approved"] == 1
    assert next(f for f in mk["fields"] if f["label"] == "الدبلومات — المسجلين")["sum"] == 7
    # Report coverage: the departments that wrote nothing come first, then each one's missed days.
    cov = {c["department"]: (c["expected"], c["written"], c["missing"]) for c in rep["coverage"]}
    assert [c["department"] for c in rep["coverage"]][:2] == ["training", "admin"]
    assert cov == {"training": (2, 0, ["2026-12-23", "2026-12-24"]), "admin": (2, 0, ["2026-12-23", "2026-12-24"]),
                   "finance": (2, 1, ["2026-12-24"]), "marketing": (2, 2, [])}
    # «القسم الإداري» joins once the branch has a head for it; a head sees their own department only.
    from apps.branch_meetings.models import DepartmentHead
    DepartmentHead.objects.create(branch=org["branch"], department="general", user=org["adm"])
    assert {c["department"] for c in _month(api_client, org, "bm_mgr").json()["coverage"]} >= {"general"}
    assert [c["department"] for c in _month(api_client, org, "bm_fin").json()["coverage"]] == ["training", "finance"]
    # December's open ones carry into January's report; the done one does not.
    clock["now"] = at(12, 0, date(2027, 1, 5))
    BranchMeeting.objects.create(branch=org["branch"], date=date(2027, 1, 4), status="missed", manager=org["mgr"])
    from apps.branch_meetings import services
    services._seed_members(BranchMeeting.objects.get(date=date(2027, 1, 4)))
    jan = _month(api_client, org, "bm_mgr", "2027-01").json()
    assert sorted(a["text"] for a in jan["actions"]) == ["تحصيل الدفعة المتأخرة", "صيانة المعمل"]
    assert all(a["carried"] for a in jan["actions"])


def test_programmes_targets_and_rates(api_client, org, clock, month):
    h = org["h"]
    body = {"branch_id": str(org["branch"].id), "month": "2026-12", "targets": {"diplomas": 20, "courses": ""}}
    assert api_client.put(f"{API}programs/targets/", body, format="json", **h["bm_mkt"]).status_code == 403
    assert api_client.put(f"{API}programs/targets/", {**body, "month": "2026-11"}, format="json", **h["bm_mgr"]).status_code == 400
    assert api_client.put(f"{API}programs/targets/", {**body, "targets": {"nope": 3}}, format="json", **h["bm_mgr"]).status_code == 400
    r = api_client.put(f"{API}programs/targets/", body, format="json", **h["bm_mgr"])
    assert r.status_code == 200, r.content
    row = ProgramTarget.objects.get(branch=org["branch"])
    assert b"diplomas" not in bytes(row.targets_enc)
    rep = _month(api_client, org, "bm_mgr").json()
    assert rep["can_target"]
    d = _program(rep, "diplomas")
    assert (d["inquiries"], d["registered"], d["target"], d["achievement"], d["conversion"]) == (10, 7, 20, 35, 70)
    assert (d["last_registered"], d["change"]) == (5, 2)
    assert d["projection"] is not None and d["projection"] > 7          # the month is still running
    c = _program(rep, "courses")
    assert (c["registered"], c["target"], c["achievement"], c["conversion"]) == (2, None, None, None)
    # The executive too; past months stay as they were.
    assert api_client.put(f"{API}programs/targets/", {**body, "targets": {"diplomas": 25}}, format="json",
                          **h["bm_exec"]).status_code == 200
    assert _program(_month(api_client, org, "bm_rm").json(), "diplomas")["achievement"] == 28
    # Side by side: the branches whose whole month the viewer reads.
    ov = api_client.get(f"{API}programs/", {"month": "2026-12"}, **h["bm_exec"]).json()
    assert [r["branch"]["id"] for r in ov["rows"]] == [str(org["branch"].id)] and len(ov["programs"]) == 5
    for who in ("bm_fin", "bm_mkt", "bm_out"):
        assert api_client.get(f"{API}programs/", {"month": "2026-12"}, **h[who]).json()["rows"] == [], who
    meta = str(list(AuditLog.objects.filter(action__startswith="branch_").values_list("metadata", flat=True)))
    assert "ركزوا" not in meta and "تحصيل" not in meta
    assert list(AuditLog.objects.filter(action="branch_program_targets").values_list("metadata", flat=True)) == [
        {"programs": 1}, {"programs": 1}]


def test_the_programme_list(api_client, org, clock):
    h = org["h"]
    out = api_client.get(f"{API}settings/", **h["bm_admin"]).json()
    assert [p["label"] for p in out["programs"]] == ["الدبلومات", "الدورات الاحترافية", "مهاراتي", "اللغة", "القدرات"]
    mine = [f for f in out["fields"] if f["program"]]
    assert len(mine) == 10 and all(f["department"] == "marketing" for f in mine)
    progs = out["programs"]
    assert api_client.put(f"{API}programs/", {"programs": progs}, format="json", **h["bm_mgr"]).status_code == 403
    assert api_client.put(f"{API}programs/", {"programs": progs + [{"label": "الدبلومات"}]}, format="json",
                          **h["bm_admin"]).status_code == 400
    # Rename one, drop «اللغة», add «الإنجليزي للأطفال».
    new = [{**p, "label": "دورات IC3"} if p["key"] == "courses" else p for p in progs if p["key"] != "language"]
    r = api_client.put(f"{API}programs/", {"programs": new + [{"label": "الإنجليزي للأطفال"}]}, format="json",
                       **h["bm_exec"])
    assert r.status_code == 200, r.content
    keys = [p["key"] for p in r.json()["programs"]]
    assert "language" not in keys and len(keys) == 5 and keys[:2] == ["diplomas", "courses"]
    assert ReportField.objects.get(program="courses", metric="registered", active=True).label == "دورات IC3 — المسجلين"
    assert not ReportField.objects.filter(program="language", active=True).exists()
    assert ReportField.objects.filter(program=keys[-1], active=True).count() == 2
    # A programme's field is not removed by hand.
    fid = ReportField.objects.get(program="diplomas", metric="inquiries").id
    assert api_client.delete(f"{API}fields/{fid}/", **h["bm_admin"]).status_code == 400
    # Saving the same list again changes nothing.
    again = api_client.put(f"{API}programs/", {"programs": r.json()["programs"]}, format="json", **h["bm_admin"]).json()
    assert again["programs"] == r.json()["programs"] and ReportField.objects.filter(active=True).exclude(program="").count() == 10
