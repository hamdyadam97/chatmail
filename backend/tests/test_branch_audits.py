"""«طلبات التدقيق» للفروع (user decision 2026-12-12): an employee the
administrator names sends one branch an audit request — to its manager and
its accountant in one request. Either answers; the sender closes or returns
it. At the deadline a «إنذار» is recorded and the executive director joins
and decides; the request stays open until the branch answers."""
from datetime import timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.utils import timezone

from apps.audit.models import AuditLog
from apps.branch_audits import services
from apps.branch_audits.models import BranchAuditRequest
from apps.notifications.models import Notification

from .conftest import assign_role
from .correspondence_utils import _blob_root, make_employee  # noqa: F401  (autouse blob dir)
from .messaging_utils import auth

pytestmark = pytest.mark.django_db

API = "/api/v1/branch-audits/"


@pytest.fixture
def org(api_client, user_factory, branch_a, branch_a2):
    admin = user_factory("ba_admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    saeed = make_employee(user_factory, "ba_saeed", branch_a)
    other = make_employee(user_factory, "ba_other", branch_a)
    bm = make_employee(user_factory, "ba_bm", branch_a2)
    assign_role(bm, "branch_manager", institute=branch_a2.institute, branch=branch_a2)
    acc = make_employee(user_factory, "ba_acc", branch_a2)
    clerk = make_employee(user_factory, "ba_clerk", branch_a2)
    ex = make_employee(user_factory, "ba_exec", branch_a)
    assign_role(ex, "executive")
    names = ("ba_admin", "ba_saeed", "ba_other", "ba_bm", "ba_acc", "ba_clerk", "ba_exec")
    h = {n: auth(api_client, n) for n in names}
    return {"admin": admin, "saeed": saeed, "bm": bm, "acc": acc, "clerk": clerk, "ex": ex, "h": h,
            "branch": branch_a2}


def _setup(api_client, o, hours=48):
    r = api_client.put(f"{API}settings/", {
        "hours": hours, "filer_ids": [str(o["saeed"].id)],
        "accountants": {str(o["branch"].id): str(o["acc"].id)},
    }, format="json", **o["h"]["ba_admin"])
    assert r.status_code == 200, r.content
    return r.json()


def _file(api_client, o, **extra):
    return api_client.post(API, {
        "branch_id": str(o["branch"].id), "title": "إيراد يوم الخميس", "note": "راجعوا الإيراد وأرسلوا الكشف",
        **extra,
    }, format="multipart", **o["h"]["ba_saeed"])


def test_settings_admin_only(api_client, org):
    h = org["h"]
    assert api_client.get(f"{API}settings/", **h["ba_saeed"]).status_code == 403
    assert api_client.put(f"{API}settings/", {"hours": 24}, format="json", **h["ba_saeed"]).status_code == 403
    out = _setup(api_client, org)
    assert out["hours"] == 48 and [f["id"] for f in out["filers"]] == [str(org["saeed"].id)]
    row = next(b for b in out["branches"] if b["id"] == str(org["branch"].id))
    assert row["accountant"]["id"] == str(org["acc"].id) and [m["id"] for m in row["managers"]] == [str(org["bm"].id)]
    assert api_client.put(f"{API}settings/", {"hours": 0}, format="json", **h["ba_admin"]).status_code == 400
    meta = api_client.get(f"{API}meta/", **h["ba_saeed"]).json()
    assert meta["can_file"] and not meta["can_manage"]
    b = next(b for b in meta["branches"] if b["id"] == str(org["branch"].id))
    assert b["has_manager"] and b["has_accountant"]
    assert api_client.get(f"{API}meta/", **h["ba_other"]).json()["can_file"] is False


def test_file_answer_and_close(api_client, org):
    h = org["h"]
    _setup(api_client, org)
    # Only the named employee.
    assert api_client.post(API, {"branch_id": str(org["branch"].id), "title": "x"}, format="multipart",
                           **h["ba_other"]).status_code == 403
    assert api_client.post(API, {"branch_id": str(org["branch"].id), "title": " "}, format="multipart",
                           **h["ba_saeed"]).status_code == 400

    r = _file(api_client, org, files=[SimpleUploadedFile("كشف.xlsx", b"PK\x03\x04data", content_type="application/vnd.ms-excel")])
    assert r.status_code == 201, r.content
    req = r.json()
    rid = req["id"]
    assert req["title"] == "طلب تدقيق: إيراد يوم الخميس" and req["status"] == "open" and req["warnings"] == 0
    assert {p["id"] for p in req["recipients"]} == {str(org["bm"].id), str(org["acc"].id)}
    assert req["attachments"][0]["name"] == "كشف.xlsx"
    assert not req["can_answer"] and req["can_close"] and not req["can_return"]
    for u in (org["bm"], org["acc"]):
        assert Notification.objects.filter(user=u, kind="branch_audit_new", ref_id=rid).count() == 1

    # Who sees it: the sender, the manager, the accountant, and the executive
    # director from the start (a reader: not asked to answer), notified like a «نسخة للعلم».
    for who in ("ba_bm", "ba_acc", "ba_saeed", "ba_exec"):
        assert api_client.get(f"{API}{rid}/", **h[who]).status_code == 200
    for who in ("ba_clerk", "ba_other", "ba_admin"):
        assert api_client.get(f"{API}{rid}/", **h[who]).status_code == 403
    seen = api_client.get(f"{API}{rid}/", **h["ba_exec"]).json()
    assert not seen["can_answer"] and not seen["can_decide"] and not seen["can_close"]
    assert [x["id"] for x in api_client.get(API, **h["ba_exec"]).json()] == [rid]
    assert api_client.get(f"{API}meta/", **h["ba_exec"]).json()["has_any"]
    assert list(Notification.objects.filter(user=org["ex"], ref_id=rid).values_list("kind", flat=True)) == ["branch_audit_watch_filed"]
    assert [x["id"] for x in api_client.get(API, **h["ba_acc"]).json()] == [rid]
    assert api_client.get(API, **h["ba_clerk"]).json() == []

    # Either one answers (here the accountant), with a file the sender can download.
    url = f"{API}{rid}/answer/"
    assert api_client.post(url, {"note": ""}, format="multipart", **h["ba_acc"]).status_code == 400
    assert api_client.post(url, {"note": "x"}, format="multipart", **h["ba_saeed"]).status_code == 403
    ans = api_client.post(url, {"note": "تمت المراجعة", "files": [SimpleUploadedFile("رد.pdf", b"%PDF-1.4 x", content_type="application/pdf")]},
                          format="multipart", **h["ba_acc"])
    assert ans.status_code == 200, ans.content
    body = ans.json()
    assert body["status"] == "answered" and not body["can_answer"]
    answered = next(e for e in body["events"] if e["kind"] == "answered")
    assert answered["note"] == "تمت المراجعة" and answered["files"][0]["name"] == "رد.pdf"
    fid = answered["files"][0]["id"]
    assert api_client.get(f"/api/v1/attachments/{fid}/", **h["ba_saeed"]).status_code == 200
    assert api_client.get(f"/api/v1/attachments/{fid}/", **h["ba_clerk"]).status_code == 403
    assert api_client.post(url, {"note": "تاني"}, format="multipart", **h["ba_bm"]).status_code == 403
    assert Notification.objects.filter(user=org["saeed"], kind="branch_audit_answered", ref_id=rid).count() == 1
    assert Notification.objects.filter(user=org["ex"], kind="branch_audit_answered", ref_id=rid).count() == 1

    # Return needs a note and restarts the deadline; then the manager answers and Saeed closes.
    assert api_client.post(f"{API}{rid}/return/", {"note": ""}, format="json", **h["ba_saeed"]).status_code == 400
    back = api_client.post(f"{API}{rid}/return/", {"note": "الكشف ناقص"}, format="json", **h["ba_saeed"]).json()
    assert back["status"] == "open" and back["can_close"]
    assert api_client.post(url, {"note": "أرفقنا الباقي"}, format="multipart", **h["ba_bm"]).status_code == 200
    assert api_client.post(f"{API}{rid}/close/", {}, format="json", **h["ba_bm"]).status_code == 403
    done = api_client.post(f"{API}{rid}/close/", {"note": "تمام"}, format="json", **h["ba_saeed"]).json()
    assert done["status"] == "closed" and not done["can_close"] and not done["can_return"]
    assert [e["kind"] for e in done["events"]] == ["filed", "answered", "returned", "answered", "closed"]
    assert Notification.objects.filter(user=org["acc"], kind="branch_audit_closed", ref_id=rid).count() == 1
    # The executive was told of every step: filed, two answers, the return, the close.
    assert sorted(Notification.objects.filter(user=org["ex"], ref_id=rid).values_list("kind", flat=True)) == sorted([
        "branch_audit_watch_filed", "branch_audit_answered", "branch_audit_answered", "branch_audit_returned", "branch_audit_closed",
    ])
    # Nothing readable in the audit log.
    for row in AuditLog.objects.filter(target_type="branch_audit"):
        assert "تمت المراجعة" not in str(row.metadata) and "إيراد" not in str(row.metadata)


def test_branch_without_people_refused(api_client, org, branch_b):
    _setup(api_client, org)
    r = api_client.post(API, {"branch_id": str(branch_b.id), "title": "x"}, format="multipart", **org["h"]["ba_saeed"])
    assert r.status_code == 400 and "لا مدير ولا محاسب" in str(r.json())


def test_deadline_warning_executive_decides(api_client, org):
    h = org["h"]
    _setup(api_client, org, hours=48)
    rid = _file(api_client, org).json()["id"]
    req = BranchAuditRequest.objects.get(id=rid)
    start = req.due_at - timedelta(hours=48)

    # 12 hours before: one reminder to the branch.
    assert services.sweep(start + timedelta(hours=30)) == {"reminded": 0, "overdue": 0, "followed_up": 0, "executives_added": 0}
    assert services.sweep(start + timedelta(hours=37))["reminded"] == 1
    assert services.sweep(start + timedelta(hours=38))["reminded"] == 0
    assert Notification.objects.filter(user=org["acc"], kind="branch_audit_due", ref_id=rid).count() == 1

    # The deadline passes: a «إنذار», the executive joins and is asked to decide.
    at = start + timedelta(hours=49)
    assert services.sweep(at)["overdue"] == 1
    assert services.sweep(at)["overdue"] == 0
    req.refresh_from_db()
    assert req.warnings == 1 and req.status == "open"
    assert Notification.objects.filter(user=org["ex"], kind="branch_audit_escalated", ref_id=rid).count() == 1
    assert Notification.objects.filter(user=org["bm"], kind="branch_audit_overdue", ref_id=rid).count() == 1
    assert Notification.objects.filter(user=org["saeed"], kind="branch_audit_overdue", ref_id=rid).count() == 1
    seen = api_client.get(f"{API}{rid}/", **h["ba_exec"]).json()
    assert seen["can_decide"] and seen["overdue"] and seen["events"][-1]["kind"] == "overdue"
    assert seen["events"][-1]["actor"] is None
    assert not api_client.get(f"{API}{rid}/", **h["ba_saeed"]).json()["can_decide"]
    assert [x["id"] for x in api_client.get(f"{API}?status=overdue", **h["ba_exec"]).json()] == [rid]

    # A day later, still unanswered: «ما زال دون رد» to the executive and the branch.
    assert services.sweep(at + timedelta(hours=23))["followed_up"] == 0
    assert services.sweep(at + timedelta(hours=24))["followed_up"] == 1
    assert Notification.objects.filter(user=org["ex"], kind="branch_audit_still_open", ref_id=rid).count() == 1

    # Decisions: a deduction needs days; more time restarts the deadline.
    url = f"{API}{rid}/decide/"
    assert api_client.post(url, {"decision": "deduction"}, format="json", **h["ba_exec"]).status_code == 400
    assert api_client.post(url, {"decision": "attention"}, format="json", **h["ba_saeed"]).status_code == 403
    d = api_client.post(url, {"decision": "deduction", "amount": 1, "note": "خصم يوم"}, format="json", **h["ba_exec"])
    assert d.status_code == 200, d.content
    ext = api_client.post(url, {"decision": "extension", "amount": 24}, format="json", **h["ba_exec"]).json()
    assert ext["overdue"] is False and ext["warnings"] == 1
    assert Notification.objects.filter(user=org["acc"], kind="branch_audit_decision", ref_id=rid).count() == 2
    assert AuditLog.objects.filter(action="branch_audit_decision").first().metadata["decision"] in ("deduction", "extension")

    # The branch answers late: the executive is told; the warning stays on the record.
    assert api_client.post(f"{API}{rid}/answer/", {"note": "آسفين"}, format="multipart", **h["ba_bm"]).status_code == 200
    assert Notification.objects.filter(user=org["ex"], kind="branch_audit_answered", ref_id=rid).count() == 1
    # More time once answered makes no sense.
    assert api_client.post(url, {"decision": "extension", "amount": 5}, format="json", **h["ba_exec"]).status_code == 409

    # The report: counts per branch, no content.
    rep = api_client.get(f"{API}report/", **h["ba_exec"]).json()
    row = next(r for r in rep["rows"] if r["branch"]["id"] == str(org["branch"].id))
    assert row["sent"] == 1 and row["warnings"] == 1 and row["answered"] == 1
    assert row["decisions"]["deduction"] == 1 and row["decisions"]["extension"] == 1 and row["deduction_days"] == 1
    assert api_client.get(f"{API}report/", **h["ba_clerk"]).status_code == 403


def test_answer_files_survive_the_uploaders_purge(api_client, org):
    from apps.accounts.deletion import purge
    from apps.correspondence.models import StoredFile

    _setup(api_client, org)
    rid = _file(api_client, org).json()["id"]
    body = api_client.post(f"{API}{rid}/answer/", {"note": "x", "files": [SimpleUploadedFile("رد.pdf", b"%PDF-1.4 x", content_type="application/pdf")]},
                           format="multipart", **org["h"]["ba_acc"]).json()
    fid = body["events"][-1]["files"][0]["id"]
    purge(org["acc"])
    assert StoredFile.objects.get(id=fid).deleted_at is None


def test_executives_join_earlier_requests(api_client, org, user_factory, branch_a):
    """Requests filed before the rule (or before someone became executive)
    get the executive as a reader at the next sweep — once."""
    from apps.correspondence.models import CorrespondenceParticipant

    _setup(api_client, org)
    rid = _file(api_client, org).json()["id"]
    req = BranchAuditRequest.objects.get(id=rid)
    CorrespondenceParticipant.objects.filter(correspondence=req.correspondence, user=org["ex"]).delete()
    new_ex = make_employee(user_factory, "ba_exec2", branch_a)
    assign_role(new_ex, "executive")
    assert api_client.get(f"{API}{rid}/", **org["h"]["ba_exec"]).status_code == 403
    assert services.sweep()["executives_added"] == 2
    assert services.sweep()["executives_added"] == 0
    assert api_client.get(f"{API}{rid}/", **org["h"]["ba_exec"]).status_code == 200
    assert api_client.get(f"{API}{rid}/", **auth(api_client, "ba_exec2")).status_code == 200


def test_command_runs(org):
    call_command("branch_audit_deadlines")
    assert timezone.now()
