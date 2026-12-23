"""«معيار WKA» (user decisions 2026-12-22): a branch's monthly evaluation from the
model «(WKA)–Evaluation For Institute». The branch manager enters the figures
and the proofs, the executive director sets the targets and what does not
apply; meetings, weekly reports and follow-ups come from the system; each
percentage is capped at 100 and an item without a target leaves the
calculation; no supervisory visit yet ⇒ final = departments. Read access by
membership (the branch's managers, regional managers, executives); figures
sealed, the audit log counts only."""
from datetime import date, timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.audit.models import AuditLog
from apps.branch_meetings import services
from apps.branch_meetings.models import BranchMeeting, MeetingAction, WeeklyReport, WkaMember, WkaMonth

from .correspondence_utils import _blob_root  # noqa: F401 — sealed files land in a temp dir
from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures

pytestmark = pytest.mark.django_db

WKA = f"{API}wka/"
MONTH = "2026-12"


def _open(api_client, o, who, month=MONTH):
    return api_client.get(WKA, {"branch": str(o["branch"].id), "month": month}, **o["h"][who])


def _find(node, key):
    if node.get("key") == key:
        return node
    for c in node.get("children", []):
        hit = _find(c, key)
        if hit:
            return hit
    return None


def _put(api_client, o, who, wid, action, data):
    return api_client.put(f"{WKA}{wid}/{action}/", {action: data}, format="json", **o["h"][who])


def test_who_opens_and_reads_it(api_client, org, clock):
    h = org["h"]
    assert api_client.get(f"{API}meta/", **h["bm_mgr"]).json()["can_wka"]
    assert not api_client.get(f"{API}meta/", **h["bm_fin"]).json()["can_wka"]
    for who in ("bm_fin", "bm_clerk", "bm_out"):
        assert _open(api_client, org, who).status_code == 403, who
    r = _open(api_client, org, "bm_mgr")
    assert r.status_code == 200, r.content
    body = r.json()
    assert body["trial"] and body["no_visit"] and body["can_edit"] and not body["can_target"]
    wid = body["id"]
    roles = dict(WkaMember.objects.filter(wka_id=wid).values_list("user__username", "role"))
    assert roles == {"bm_mgr": "manager", "bm_rm": "regional", "bm_exec": "executive", "bm_admin": "admin"}
    assert api_client.get(f"{WKA}{wid}/", **h["bm_rm"]).status_code == 200
    assert api_client.get(f"{WKA}{wid}/", **h["bm_fin"]).status_code == 403
    assert api_client.get(f"{WKA}{wid}/", **h["bm_out"]).status_code == 403
    ex = api_client.get(f"{WKA}{wid}/", **h["bm_exec"]).json()
    assert ex["can_target"] and not ex["can_edit"]
    # The overview: the branches one may open, scores only.
    rows = api_client.get(f"{WKA}overview/", {"month": MONTH}, **h["bm_exec"]).json()["rows"]
    assert [r["wka_id"] for r in rows] == [wid]
    assert api_client.get(f"{WKA}overview/", {"month": MONTH}, **h["bm_out"]).json()["rows"] == []
    # Not further than next month.
    assert _open(api_client, org, "bm_exec", month="2027-03").status_code == 400


def test_figures_targets_and_the_formulas(api_client, org, clock):
    h = org["h"]
    wid = _open(api_client, org, "bm_exec").json()["id"]
    # Only the executive sets targets; only the manager enters figures.
    assert _put(api_client, org, "bm_mgr", wid, "targets", {"rev_total": 100000}).status_code == 403
    assert _put(api_client, org, "bm_rm", wid, "targets", {"rev_total": 100000}).status_code == 403
    assert _put(api_client, org, "bm_exec", wid, "values", {"rev_total": 1}).status_code == 403
    assert _put(api_client, org, "bm_exec", wid, "targets", {"vis_school": 3}).status_code == 400  # not a target
    r = _put(api_client, org, "bm_exec", wid, "targets", {"rev_total": "١٠٠٬٠٠٠", "expenses": 50000})
    assert r.status_code == 200, r.content
    assert _put(api_client, org, "bm_mgr", wid, "values", {"trn_comments": 16}).status_code == 400  # of 15
    assert _put(api_client, org, "bm_mgr", wid, "values", {"nope": 1}).status_code == 400
    assert _put(api_client, org, "bm_mgr", wid, "values", {"rev_total": -5}).status_code == 400
    r = _put(api_client, org, "bm_mgr", wid, "values", {
        "rev_total": 80000, "rev_internal": 70000, "expenses": 60000, "vis_school": 30, "vis_gov": 5,
        "staff_total": 10, "staff_contract": 8, "staff_gosi": 10, "staff_tvtc": 0,
        "trn_comments": 12, "close_late": 2, "mgr_tvtc_total": 0, "emp_total": 14,
    })
    assert r.status_code == 200, r.content
    t = r.json()["tree"]
    line = lambda k: _find(t, k)  # noqa: E731
    assert line("rev_total")["pct"] == 80.0 and "المتوقع 100,000" in line("rev_total")["formula"]
    assert line("rev_internal")["status"] == "no_target" and line("rev_internal")["pct"] is None
    assert _find(t, "fin_rev")["pct"] == 80.0  # the lines without a target leave the calculation
    assert line("expenses")["pct"] == 83.3     # lower is better: 50,000 ÷ 60,000
    assert line("salaries")["status"] == "no_target"
    assert line("vis_school")["pct"] == 100.0 and line("vis_gov")["pct"] == 50.0  # capped at 100
    assert line("vis_corp")["pct"] == 0.0 and line("vis_corp")["status"] == "blank"  # not entered = 0
    assert _find(t, "adm_staff")["pct"] == 60.0  # (80 + 100 + 0) ÷ 3
    assert line("trn_comments")["pct"] == 80.0 and line("close_late")["pct"] == 80.0
    assert line("mgr_tvtc_done")["status"] == "none"  # no transactions this month ⇒ not counted
    assert _find(t, "mkt_ext")["weight"] == 0
    body = r.json()
    assert body["final"] == body["departments"] and body["visit"] is None
    assert body["filled"] > 0 and body["expected"] > body["filled"]
    # «لا ينطبق»: the executive only.
    assert _put(api_client, org, "bm_mgr", wid, "off", ["adm_proj"]).status_code == 403
    assert _put(api_client, org, "bm_exec", wid, "off", ["depts"]).status_code == 400
    r = _put(api_client, org, "bm_exec", wid, "off", ["adm_proj", "vis_gov"])
    assert r.status_code == 200
    t = r.json()["tree"]
    assert _find(t, "adm_proj")["status"] == "off" and _find(t, "adm_proj")["pct"] is None
    assert _find(t, "vis_gov")["status"] == "off"
    # Sealed; the audit log holds counts only.
    row = WkaMonth.objects.get(id=wid)
    assert b"80000" not in bytes(row.values_enc) and b"100000" not in bytes(row.targets_enc)
    for a in AuditLog.objects.filter(action__startswith="branch_wka"):
        assert "80000" not in str(a.metadata) and "rev_total" not in str(a.metadata)


def test_meetings_weekly_and_follow_ups_from_the_system(api_client, org, clock):
    b = org["branch"]
    day = lambda d: date(2026, 12, d)  # noqa: E731
    clock["now"] = at(11, 0, day=day(27))  # a Sunday; enabled on the 23rd, Friday off
    meetings = {d: BranchMeeting.objects.create(branch=b, date=day(d), status=st, manager=org["mgr"])
                for d, st in ((23, "held"), (24, "missed"), (26, "held"), (27, "partial"))}
    m23 = meetings[23]
    MeetingAction.objects.create(meeting=m23, branch=b, body_enc=b"x", created_by=org["mgr"], status="done",
                                 done_at=at(10, 0, day=day(24)), done_by=org["mgr"])
    MeetingAction.objects.create(meeting=m23, branch=b, body_enc=b"x", created_by=org["mgr"])
    MeetingAction.objects.create(meeting=m23, branch=b, body_enc=b"x", created_by=org["mgr"], status="dropped")
    t = _open(api_client, org, "bm_mgr").json()["tree"]
    assert _find(t, "mgr_meetings")["pct"] == 75.0 and "3 اجتماع من 4" in _find(t, "mgr_meetings")["formula"]
    assert _find(t, "mgr_minutes")["pct"] == 50.0
    # The week of the 19th (enabled in it) was due on the 26th and is missing; the 26th's is not due yet.
    assert _find(t, "mgr_reports")["pct"] == 0.0 and "1 لم يُسلَّم" in _find(t, "mgr_reports")["formula"]
    WeeklyReport.objects.create(branch=b, week_start=day(19), submitted_at=at(9, 0, day=day(27)),
                                submitted_by=org["mgr"], late=True)
    t = _open(api_client, org, "bm_mgr").json()["tree"]
    assert _find(t, "mgr_reports")["pct"] == 50.0
    # The manager cannot overwrite what the system computes.
    wid = _open(api_client, org, "bm_mgr").json()["id"]
    assert _put(api_client, org, "bm_mgr", wid, "values", {"mgr_meetings": 100}).status_code == 400


def test_proofs_follow_membership(api_client, org, clock):
    h = org["h"]
    wid = _open(api_client, org, "bm_mgr").json()["id"]
    pdf = lambda: SimpleUploadedFile("كشف التأمينات.pdf", b"%PDF-1.4 x", content_type="application/pdf")  # noqa: E731
    url = f"{WKA}{wid}/proofs/"
    assert api_client.post(url, {"section": "fin", "files": [pdf()]}, format="multipart", **h["bm_exec"]).status_code == 403
    assert api_client.post(url, {"section": "zzz", "files": [pdf()]}, format="multipart", **h["bm_mgr"]).status_code == 400
    r = api_client.post(url, {"section": "adm", "files": [pdf()]}, format="multipart", **h["bm_mgr"])
    assert r.status_code == 201, r.content
    proof = r.json()["proofs"]["adm"][0]
    assert proof["name"] == "كشف التأمينات.pdf"
    for who, code in (("bm_exec", 200), ("bm_rm", 200), ("bm_fin", 403), ("bm_out", 403)):
        assert api_client.get(f"/api/v1/attachments/{proof['id']}/", **h[who]).status_code == code, who
    r = api_client.delete(f"{url}{proof['proof_id']}/", **h["bm_mgr"])
    assert r.status_code == 200 and r.json()["proofs"]["adm"] == []


def test_targets_carry_over_and_the_edit_window(api_client, org, clock):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    assert _put(api_client, org, "bm_exec", wid, "targets", {"reg_dip": 20}).status_code == 200
    nxt = _open(api_client, org, "bm_exec", month="2027-01").json()
    assert _find(nxt["tree"], "reg_dip")["target"] == 20
    clock["now"] = at(10, 0, day=date(2027, 1, 31))
    assert _put(api_client, org, "bm_mgr", wid, "values", {"reg_dip": 5}).status_code == 200  # closing month
    clock["now"] = at(10, 0, day=date(2027, 2, 1))
    assert _put(api_client, org, "bm_mgr", wid, "values", {"reg_dip": 6}).status_code == 409
    body = api_client.get(f"{WKA}{wid}/", **org["h"]["bm_mgr"]).json()
    assert not body["can_edit"] and _find(body["tree"], "reg_dip")["value"] == 5
    # Past its window, someone who was never a member does not join it.
    WkaMember.objects.filter(wka_id=wid, user=org["rm"]).delete()
    assert _open(api_client, org, "bm_rm").status_code == 403


def test_standards_weights_and_programmes(api_client, org, clock):
    h = org["h"]
    assert api_client.get(f"{WKA}config/", **h["bm_mgr"]).status_code == 403
    cfg = api_client.get(f"{WKA}config/", **h["bm_exec"]).json()
    assert cfg["trial"] and any(t["key"] == "vis_school" and t["value"] == 15 for t in cfg["tunable"])
    assert not any(t["key"] == "mgr_comment" for t in cfg["tunable"])
    assert api_client.put(f"{WKA}config/", {"overrides": {"rev_total": 5}}, format="json", **h["bm_exec"]).status_code == 400
    assert api_client.put(f"{WKA}config/", {"programs": []}, format="json", **h["bm_exec"]).status_code == 400
    office = next(p for p in cfg["programs"] if p["label"] == "دبلوم الإدارة المكتبية")
    r = api_client.put(f"{WKA}config/", {"overrides": {"vis_school": 30}, "trial": False,
                                         "programs": [office, {"label": "دبلوم التسويق الرقمي"}]},
                       format="json", **h["bm_exec"])
    assert r.status_code == 200, r.content
    cfg = r.json()
    assert not cfg["trial"] and [p["label"] for p in cfg["programs"]] == ["دبلوم الإدارة المكتبية", "دبلوم التسويق الرقمي"]
    assert cfg["programs"][0]["key"] == office["key"] and cfg["defaults"]["vis_school"] == 15
    wid = _open(api_client, org, "bm_mgr").json()["id"]
    body = _put(api_client, org, "bm_mgr", wid, "values", {"vis_school": 15}).json()
    assert _find(body["tree"], "vis_school")["pct"] == 50.0 and not body["trial"]
    assert [c["label"] for c in _find(body["tree"], "adm_div")["children"]] == ["دبلوم الإدارة المكتبية", "دبلوم التسويق الرقمي"]
    # The administrators of «أنواع الطلبات» may change it too, the regional manager may not.
    assert api_client.put(f"{WKA}config/", {"trial": True}, format="json", **h["bm_admin"]).status_code == 200
    assert api_client.put(f"{WKA}config/", {"trial": True}, format="json", **h["bm_rm"]).status_code == 403
    assert services.can_manage(org["admin"])
