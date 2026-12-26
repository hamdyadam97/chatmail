"""«بعد التنفيذ يدققه» (user decision 2026-12-06): the administrator names an
auditor per request type; once executed, the request goes to them. «سليم»
closes it; «ملاحظة تدقيق» sends it back to the executor, who answers (a reply
or a new receipt) and sends it again — until «سليم»."""
import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.approvals.models import ApprovalRequest
from apps.audit.models import AuditLog
from apps.notifications.models import Notification

from .correspondence_utils import make_employee
from .messaging_utils import auth
from .test_signed_requests import API, _scan, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _no_friday(monkeypatch):
    """These count the deadline in plain hours whatever today is; Fridays and
    holidays have their own tests (test_audit_working_hours.py)."""
    from apps.approvals import worktime

    monkeypatch.setattr(worktime, "FRIDAY", -1)


@pytest.fixture
def setup(api_client, user_factory, org):  # noqa: F811
    h = org["h"]
    branch = org["emp"].memberships.first().branch
    acc = make_employee(user_factory, "au_acc", branch)
    aud = make_employee(user_factory, "au_aud", branch)
    h["au_acc"], h["au_aud"] = auth(api_client, "au_acc"), auth(api_client, "au_aud")
    wf_url = f"{API}workflows/{org['wf']['id']}/"
    return {**org, "acc": acc, "aud": aud, "wf_url": wf_url}


def _approved(api_client, s):
    """A presigned request: approved at once, waiting for the executor."""
    api_client.patch(s["wf_url"], {"allow_presigned": True}, format="json", **s["h"]["sr_admin"])
    r = api_client.post(f"{API}file-request/", {
        "workflow_id": s["wf"]["id"], "title": "صرف", "note": "", "presigned_by": str(s["ex"].id),
        "file": SimpleUploadedFile("a.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **s["h"]["sr_emp"])
    assert r.status_code == 201, r.content
    return r.json()["id"]


def test_admin_sets_the_auditor(api_client, setup):
    s, h = setup, setup["h"]
    # Needs an executor; not the executor; only the administrator.
    assert api_client.patch(s["wf_url"], {"auditor_id": str(s["aud"].id)}, format="json",
                            **h["sr_admin"]).status_code == 400
    assert api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["acc"].id)},
                            format="json", **h["sr_admin"]).status_code == 400
    assert api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                            format="json", **h["sr_emp"]).status_code == 403
    ok = api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                          format="json", **h["sr_admin"])
    assert ok.status_code == 200 and ok.json()["auditor"]["id"] == str(s["aud"].id)
    assert api_client.get(f"{API}audit-summary/", **h["au_aud"]).json() == {
        "is_auditor": True, "total": 0, "counts": {"waiting": 0, "flagged": 0, "passed": 0}}
    # Taking the executor away takes the audit away too.
    off = api_client.patch(s["wf_url"], {"executor_id": None}, format="json", **h["sr_admin"]).json()
    assert off["executor"] is None and off["auditor"] is None


def test_executed_goes_to_the_auditor_and_back_until_passed(api_client, setup):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                     format="json", **h["sr_admin"])
    rid = _approved(api_client, s)
    # The auditor sees nothing before execution.
    assert api_client.get(f"{API}{rid}/", **h["au_aud"]).status_code == 403

    done = api_client.post(f"{API}{rid}/execute/", {"note": "حُوّل"}, format="json", **h["au_acc"]).json()
    assert done["status"] == "completed" and done["audit_state"] == "pending" and done["auditor"]["id"] == str(s["aud"].id)
    assert Notification.objects.filter(user=s["aud"], kind="approval_to_audit", ref_id=rid).count() == 1
    seen = api_client.get(f"{API}{rid}/", **h["au_aud"]).json()
    assert seen["can_audit"] and not seen["can_resend_audit"]
    assert [x["id"] for x in api_client.get(f"{API}?box=auditor&stage=waiting", **h["au_aud"]).json()] == [rid]
    assert api_client.get(f"{API}?box=auditor&stage=nope", **h["au_aud"]).status_code == 400

    # Only the auditor; a note is required for «ملاحظة تدقيق».
    url = f"{API}{rid}/audit/"
    assert api_client.post(url, {"result": "passed"}, format="json", **h["au_acc"]).status_code == 403
    assert api_client.post(url, {"result": "flagged"}, format="json", **h["au_aud"]).status_code == 400
    flagged = api_client.post(url, {"result": "flagged", "note": "الإيصال ناقص"}, format="json", **h["au_aud"]).json()
    assert flagged["audit_state"] == "flagged" and not flagged["can_audit"]
    assert Notification.objects.filter(user=s["acc"], kind="approval_audit_flagged", ref_id=rid).count() == 1
    # The requester is told too (2026-12-26), with a fixed title; the executor gets only their own.
    req = ApprovalRequest.objects.get(id=rid)
    noted = Notification.objects.get(user=req.requested_by, kind="approval_audit_noted", ref_id=rid)
    assert "ناقص" not in noted.title_generic
    assert not Notification.objects.filter(user=s["acc"], kind="approval_audit_noted").exists()
    # Back with the executor: in «للتنفيذ» again, not in «منفَّذ».
    assert rid in [x["id"] for x in api_client.get(f"{API}?box=to_execute", **h["au_acc"]).json()]
    assert rid not in [x["id"] for x in api_client.get(f"{API}?box=executed", **h["au_acc"]).json()]
    assert rid in [x["id"] for x in api_client.get(f"{API}?box=executor&stage=waiting", **h["au_acc"]).json()["results"]]
    assert api_client.get(f"{API}executor-summary/", **h["au_acc"]).json()["counts"]["waiting"] == 1

    # The executor answers with a new receipt and sends it back.
    resend = f"{API}{rid}/audit-resend/"
    assert api_client.post(resend, {}, format="json", **h["au_acc"]).status_code == 400
    assert api_client.post(resend, {"note": "x"}, format="json", **h["au_aud"]).status_code == 403
    old_file = ApprovalRequest.objects.get(id=rid).execution_file_id
    back = api_client.post(resend, {
        "note": "أرفقت الإيصال كاملًا",
        "file": SimpleUploadedFile("r.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["au_acc"])
    assert back.status_code == 200, back.content
    assert back.json()["audit_state"] == "pending" and back.json()["execution_file"]
    assert ApprovalRequest.objects.get(id=rid).execution_file_id != old_file
    assert Notification.objects.filter(user=s["aud"], kind="approval_to_audit", ref_id=rid).count() == 2

    passed = api_client.post(url, {"result": "passed"}, format="json", **h["au_aud"]).json()
    assert passed["audit_state"] == "passed" and passed["audited_at"]
    for u in (s["emp"], s["acc"]):
        assert Notification.objects.filter(user=u, kind="approval_audited", ref_id=rid).count() == 1
    kinds = [e["kind"] for e in passed["events"]]
    assert kinds[-4:] == ["executed", "audit_flagged", "audit_resent", "audit_passed"]
    assert [e["note"] for e in passed["events"] if e["kind"] == "audit_flagged"] == ["الإيصال ناقص"]
    assert api_client.post(url, {"result": "passed"}, format="json", **h["au_aud"]).status_code == 403
    assert api_client.get(f"{API}audit-summary/", **h["au_aud"]).json()["counts"]["passed"] == 1
    # Audit metadata holds flags only.
    assert AuditLog.objects.get(action="approval_audit_flagged").metadata == {"note": True}
    # Someone outside still cannot read it.
    assert api_client.get(f"{API}{rid}/", **h["sr_out"]).status_code == 403


def test_types_without_an_auditor_end_at_executed(api_client, setup):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id)}, format="json", **h["sr_admin"])
    rid = _approved(api_client, s)
    done = api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"]).json()
    assert done["audit_state"] == "" and done["auditor"] is None


def test_changing_the_auditor_moves_open_audits(api_client, setup, user_factory):
    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                     format="json", **h["sr_admin"])
    rid = _approved(api_client, s)
    api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"])
    other = make_employee(user_factory, "au_aud2", s["emp"].memberships.first().branch)
    api_client.patch(s["wf_url"], {"auditor_id": str(other.id)}, format="json", **h["sr_admin"])
    req = ApprovalRequest.objects.get(id=rid)
    assert req.auditor_id == other.id
    assert api_client.get(f"{API}{rid}/", **auth(api_client, "au_aud2")).json()["can_audit"]


# --- «مهلة التدقيق» (user decision 2026-12-11) -------------------------------------------------

def _with_deadline(api_client, s, hours=24):
    r = api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id),
                                       "audit_hours": hours}, format="json", **s["h"]["sr_admin"])
    assert r.status_code == 200, r.content
    return r.json()


def test_admin_sets_the_audit_deadline(api_client, setup):
    s, h = setup, setup["h"]
    assert _with_deadline(api_client, s)["audit_hours"] == 24
    for bad in (0, 721):
        assert api_client.patch(s["wf_url"], {"audit_hours": bad}, format="json", **h["sr_admin"]).status_code == 400
    assert api_client.patch(s["wf_url"], {"audit_hours": None}, format="json", **h["sr_admin"]).json()["audit_hours"] is None
    _with_deadline(api_client, s, 48)
    # No auditor, no deadline.
    assert api_client.patch(s["wf_url"], {"auditor_id": None}, format="json", **h["sr_admin"]).json()["audit_hours"] is None
    assert AuditLog.objects.filter(action="approval_workflow_updated").last().metadata["audit_hours"] is None


def test_waiting_audits_recomputed_in_working_hours_once(api_client, setup, monkeypatch):
    """«أعد حسابات الطلبات القديمة» (2026-12-26): migration 0024 moves a waiting
    audit's plain-clock deadline to working hours; audited ones stay as they are."""
    import importlib
    from datetime import datetime, timedelta

    from django.apps import apps as django_apps
    from django.utils import timezone

    from apps.approvals import worktime

    monkeypatch.setattr(worktime, "FRIDAY", 4)
    s, h = setup, setup["h"]
    _with_deadline(api_client, s, 48)
    waiting = _approved(api_client, s)
    api_client.post(f"{API}{waiting}/execute/", {}, format="json", **h["au_acc"])
    done = _approved(api_client, s)
    api_client.post(f"{API}{done}/execute/", {}, format="json", **h["au_acc"])
    old = timezone.make_aware(datetime(2026, 12, 24, 14)) + timedelta(hours=48)  # Thu 14:00 + 48h = Sat 14:00
    ApprovalRequest.objects.filter(id=waiting).update(audit_due_at=old)
    ApprovalRequest.objects.filter(id=done).update(audit_due_at=old, audit_state="passed")
    importlib.import_module("apps.approvals.migrations.0024_audit_deadline_working_hours").recompute(django_apps, None)
    assert ApprovalRequest.objects.get(id=waiting).audit_due_at == timezone.make_aware(datetime(2026, 12, 27, 14))
    assert ApprovalRequest.objects.get(id=done).audit_due_at == old


def test_overdue_audit_closes_by_itself(api_client, setup):
    from datetime import timedelta

    from django.utils import timezone

    from apps.approvals.services import expire_audits

    s, h = setup, setup["h"]
    _with_deadline(api_client, s, 24)
    rid = _approved(api_client, s)
    start = timezone.now()
    done = api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"]).json()
    due = ApprovalRequest.objects.get(id=rid).audit_due_at
    assert done["audit_due_at"] and timedelta(hours=23, minutes=59) < due - start < timedelta(hours=24, minutes=1)

    # Not yet: nothing; 4 hours before: one reminder to the auditor (once).
    assert expire_audits(start + timedelta(hours=10)) == {"started": 0, "dropped": 0, "reminded": 0, "closed": 0}
    assert expire_audits(start + timedelta(hours=21))["reminded"] == 1
    assert expire_audits(start + timedelta(hours=22))["reminded"] == 0
    assert Notification.objects.filter(user=s["aud"], kind="approval_audit_due", ref_id=rid).count() == 1

    # Past the deadline the auditor can no longer audit, even before the hourly run.
    ApprovalRequest.objects.filter(id=rid).update(audit_due_at=timezone.now() - timedelta(minutes=1))
    assert not api_client.get(f"{API}{rid}/", **h["au_aud"]).json()["can_audit"]
    assert api_client.post(f"{API}{rid}/audit/", {"result": "passed"}, format="json", **h["au_aud"]).status_code == 403

    assert expire_audits()["closed"] == 1
    assert expire_audits()["closed"] == 0
    got = api_client.get(f"{API}{rid}/", **h["au_aud"]).json()
    assert got["audit_state"] == "passed" and got["audit_auto"] and got["audited_at"] and got["audit_due_at"] is None
    assert got["events"][-1]["kind"] == "audit_auto_passed" and got["events"][-1]["actor"]["id"] == str(s["aud"].id)
    for u in (s["aud"], s["emp"], s["acc"]):
        assert Notification.objects.filter(user=u, kind="approval_audit_auto", ref_id=rid).count() == 1
    assert AuditLog.objects.get(action="approval_audit_auto_passed").metadata == {"hours": 24}
    assert api_client.get(f"{API}audit-summary/", **h["au_aud"]).json()["counts"]["passed"] == 1


def test_audit_note_stops_the_clock_and_resend_restarts_it(api_client, setup):
    from datetime import timedelta

    from django.utils import timezone

    from apps.approvals.services import expire_audits

    s, h = setup, setup["h"]
    _with_deadline(api_client, s, 24)
    rid = _approved(api_client, s)
    api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"])
    api_client.post(f"{API}{rid}/audit/", {"result": "flagged", "note": "ناقص"}, format="json", **h["au_aud"])
    assert ApprovalRequest.objects.get(id=rid).audit_due_at is None
    assert expire_audits(timezone.now() + timedelta(days=5))["closed"] == 0
    assert ApprovalRequest.objects.get(id=rid).audit_state == "flagged"
    before = timezone.now()
    api_client.post(f"{API}{rid}/audit-resend/", {"note": "تم"}, format="json", **h["au_acc"])
    due = ApprovalRequest.objects.get(id=rid).audit_due_at
    assert due - before >= timedelta(hours=23, minutes=59)


def test_waiting_audits_start_their_clock_when_the_deadline_is_set(api_client, setup):
    """Audits already waiting when the type gets a deadline: it starts then, never closing them at once."""
    from datetime import timedelta

    from django.utils import timezone

    from apps.approvals.services import expire_audits

    s, h = setup, setup["h"]
    api_client.patch(s["wf_url"], {"executor_id": str(s["acc"].id), "auditor_id": str(s["aud"].id)},
                     format="json", **h["sr_admin"])
    rid = _approved(api_client, s)
    api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"])
    ApprovalRequest.objects.filter(id=rid).update(completed_at=timezone.now() - timedelta(days=10))
    assert ApprovalRequest.objects.get(id=rid).audit_due_at is None
    api_client.patch(s["wf_url"], {"audit_hours": 24}, format="json", **h["sr_admin"])
    now = timezone.now()
    assert expire_audits(now) == {"started": 1, "dropped": 0, "reminded": 0, "closed": 0}
    assert ApprovalRequest.objects.get(id=rid).audit_due_at == now + timedelta(hours=24)
    # The deadline removed: waiting audits drop it.
    api_client.patch(s["wf_url"], {"audit_hours": None}, format="json", **h["sr_admin"])
    assert expire_audits(now)["dropped"] == 1
    assert expire_audits(now + timedelta(days=3))["closed"] == 0


def test_auto_closed_audit_can_be_reopened_for_a_real_chance(api_client, setup):
    """«إعادة فتح التدقيق» (user decision 2026-12-20): «تدقيق تلقائي» يعود «لم يدقق»
    بمهلة جديدة كاملة — للمركزيين فقط، ولا يُعاد فتحه بعد تدقيق حقيقي."""
    from datetime import timedelta

    from django.utils import timezone

    from apps.approvals.services import expire_audits

    s, h = setup, setup["h"]
    _with_deadline(api_client, s, 24)
    rid = _approved(api_client, s)
    api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"])
    ApprovalRequest.objects.filter(id=rid).update(audit_due_at=timezone.now() - timedelta(minutes=1))
    assert expire_audits()["closed"] == 1
    # بعد الإغلاق التلقائي: لا أحد يستطيع التدقيق (المدقق نفسه أيضًا)
    assert api_client.post(f"{API}{rid}/audit/", {"result": "passed"}, format="json", **h["au_aud"]).status_code == 403
    # المسؤول قارئ للطلب (في الإنتاج «المطّلعون على كل الطلبات» يضافون تلقائيًا)
    from apps.accounts.models import User
    from apps.correspondence.services import add_cc_reader
    add_cc_reader(ApprovalRequest.objects.get(id=rid).correspondence, User.objects.get(username="sr_admin"),
                  added_by_id=User.objects.get(username="sr_admin").id)

    # غير المركزي ممنوع: المقدّم، المنفّذ، مدير الفرع
    for who in ("sr_emp", "au_acc", "sr_bm"):
        assert api_client.post(f"{API}{rid}/audit-reopen/", {}, format="json", **h[who]).status_code == 403
    # المركزي (المسؤول) يعيد فتحه: «لم يدقق» بمهلة جديدة كاملة
    start = timezone.now()
    r = api_client.post(f"{API}{rid}/audit-reopen/", {}, format="json", **h["sr_admin"])
    assert r.status_code == 200, r.content
    assert r.json()["audit_state"] == "pending" and r.json()["audit_auto"] is False
    got = api_client.get(f"{API}{rid}/", **h["sr_admin"]).json()
    assert got["audit_state"] == "pending" and not got["audit_auto"] and got["audited_at"] is None
    due = ApprovalRequest.objects.get(id=rid).audit_due_at
    assert timedelta(hours=23, minutes=59) < due - start < timedelta(hours=24, minutes=1)
    assert not got["can_reopen_audit"]  # لا يُعاد فتحه مرتين
    # المدقق يجده في «للتدقيق» ويستطيع التدقيق فعلًا هذه المرة
    assert rid in [x["id"] for x in api_client.get(f"{API}?box=auditor&stage=waiting", **h["au_aud"]).json()]
    seen = api_client.get(f"{API}{rid}/", **h["au_aud"]).json()
    assert seen["can_audit"] and seen["audit_due_at"]
    done = api_client.post(f"{API}{rid}/audit/", {"result": "passed"}, format="json", **h["au_aud"])
    assert done.status_code == 200 and done.json()["audit_state"] == "passed"
    # السجل والتدقيق والإشعار
    events = [e["kind"] for e in api_client.get(f"{API}{rid}/", **h["sr_admin"]).json()["events"]]
    assert "audit_reopened" in events and events[-1] == "audit_passed"
    assert AuditLog.objects.get(action="approval_audit_reopened").metadata["hours"] == 24
    assert Notification.objects.filter(user=s["aud"], kind="approval_to_audit", ref_id=rid).count() == 2
    # بعد تدقيق حقيقي لا إعادة فتح (الإغلاق التلقائي وحده ما يُعاد فتحه)
    assert api_client.post(f"{API}{rid}/audit-reopen/", {}, format="json", **h["sr_admin"]).status_code == 403


def test_reopen_friday_auto_audits(api_client, setup, monkeypatch):
    """«اللي قفل قبل كده» (2026-12-26): reopen_friday_auto_audits lists the audits
    closed «تدقيق تلقائي» only because a Friday was counted, and with --apply
    reopens just those (as the button does); a second run finds nothing."""
    import io
    from datetime import datetime

    import pytest as _pytest
    from django.core.management import call_command
    from django.core.management.base import CommandError
    from django.utils import timezone

    from apps.approvals import worktime
    from apps.approvals.models import ApprovalEvent

    monkeypatch.setattr(worktime, "FRIDAY", 4)
    s, h = setup, setup["h"]
    _with_deadline(api_client, s, 48)
    at = lambda *a: timezone.make_aware(datetime(*a))  # noqa: E731
    rids = []
    # Thu 14:00 + 48 plain hours closed it Sat 14:30 (a Friday counted); Sun 10:00 → Tue 10:30 (fair).
    for executed, closed in ((at(2026, 12, 24, 14), at(2026, 12, 26, 14, 30)), (at(2026, 12, 20, 10), at(2026, 12, 22, 10, 30))):
        rid = _approved(api_client, s)
        api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"])
        ApprovalEvent.objects.filter(request_id=rid, kind="executed").update(created_at=executed)
        ApprovalRequest.objects.filter(id=rid).update(audit_state="passed", audit_auto=True, audited_at=closed, audit_due_at=None)
        rids.append(rid)
    friday, fair = rids

    out = io.StringIO()
    call_command("reopen_friday_auto_audits", stdout=out)
    assert "1 request(s)" in out.getvalue() and "Nothing changed" in out.getvalue()
    assert ApprovalRequest.objects.get(id=friday).audit_auto
    with _pytest.raises(CommandError):
        call_command("reopen_friday_auto_audits", "--apply", stdout=io.StringIO())
    with _pytest.raises(CommandError):
        call_command("reopen_friday_auto_audits", "--apply", "--by", "au_acc", stdout=io.StringIO())

    call_command("reopen_friday_auto_audits", "--apply", "--by", "sr_admin", stdout=io.StringIO())
    got = ApprovalRequest.objects.get(id=friday)
    assert got.audit_state == "pending" and not got.audit_auto and got.audit_due_at
    assert ApprovalRequest.objects.get(id=fair).audit_auto  # closed fairly: untouched
    assert AuditLog.objects.filter(action="approval_audit_reopened", target_id=friday).exists()
    assert Notification.objects.filter(user=s["aud"], kind="approval_to_audit", ref_id=friday).exists()
    again = io.StringIO()
    call_command("reopen_friday_auto_audits", stdout=again)
    assert "No request" in again.getvalue()


def test_notify_audit_notes_tells_requesters_of_old_notes_once(api_client, setup):
    """«أي ملاحظة على طلب عندهم توصله» (2026-12-26): notes written before the
    requester was told get one notification each; a second run does nothing."""
    import io

    from django.core.management import call_command

    s, h = setup, setup["h"]
    _with_deadline(api_client, s, 24)
    rid = _approved(api_client, s)
    api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["au_acc"])
    api_client.post(f"{API}{rid}/audit/", {"result": "flagged", "note": "ناقص كشف الأسماء"}, format="json", **h["au_aud"])
    owner = ApprovalRequest.objects.get(id=rid).requested_by
    Notification.objects.filter(user=owner, kind="approval_audit_noted").delete()  # as before 2026-12-26

    out = io.StringIO()
    call_command("notify_audit_notes", stdout=out)
    assert "told=1" in out.getvalue()
    n = Notification.objects.get(user=owner, kind="approval_audit_noted", ref_id=rid)
    assert "كشف" not in n.title_generic
    again = io.StringIO()
    call_command("notify_audit_notes", stdout=again)
    assert "told=0" in again.getvalue()
    assert Notification.objects.filter(user=owner, kind="approval_audit_noted").count() == 1
    assert not Notification.objects.filter(user=s["acc"], kind="approval_audit_noted").exists()
