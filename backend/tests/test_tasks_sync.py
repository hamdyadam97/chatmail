"""The staff sent to «صرخة – المهام»: the mailbox address as the e-mail, the branch
and department (the four of every branch, and the others where people are), the
role and the branches a manager oversees; off until configured; counts only."""
from io import StringIO

import pytest
from django.core.management import call_command

from apps.accounts import tasks_sync
from apps.branch_meetings.models import DepartmentHead
from apps.org.models import Branch, Department

from .conftest import assign_role

pytestmark = pytest.mark.django_db


@pytest.fixture
def staff(settings, user_factory, institute_a, institute_b, branch_a, branch_a2):
    settings.EXTERNAL_MAIL_DOMAIN = "mail.example"
    twin = Branch.objects.create(institute=institute_b, name="فرع الرياض", code="RYD-B", city="الرياض")
    quality = Department.objects.create(institute=institute_a, branch=branch_a, name="قسم الجودة", code="Q")
    finance = Department.objects.create(institute=institute_a, branch=branch_a, name="الشؤون المالية", code="F")
    sara = user_factory("sara", membership_unit=quality)
    fin = user_factory("fin", membership_unit=finance)
    mgr = user_factory("khaled", membership_unit=branch_a)
    assign_role(mgr, "branch_manager", institute=institute_a, branch=branch_a)
    rm = user_factory("nasser", membership_unit=institute_a)
    assign_role(rm, "regional_manager", institute=institute_a)
    boss = user_factory("boss", membership_unit=institute_a)
    assign_role(boss, "executive")
    gone = user_factory("gone", membership_unit=branch_a2, is_active=False)
    user_factory("عربي", membership_unit=branch_a2)   # no valid mailbox address
    DepartmentHead.objects.create(branch=branch_a, department="hr", user=fin)
    return {"sara": sara, "fin": fin, "mgr": mgr, "rm": rm, "boss": boss, "gone": gone, "twin": twin,
            "a": branch_a, "a2": branch_a2}


def test_payload(staff):
    payload, skipped = tasks_sync.build_payload()
    assert skipped == 1
    people = {p["username"]: p for p in payload["employees"]}
    branches = {b["key"]: b for b in payload["branches"]}
    a, a2 = str(staff["a"].id), str(staff["a2"].id)
    assert people["sara"]["email"] == "sara@mail.example" and people["sara"]["branch"] == a
    assert people["sara"]["department"] == "الجودة" and people["fin"]["department"] == "المالية"
    assert people["khaled"]["role"] == "branch_manager" and people["khaled"]["scope"] == [a]
    assert people["nasser"]["role"] == "regional_manager" and set(people["nasser"]["scope"]) == {a, a2}
    assert people["nasser"]["branch"] is None and people["boss"]["role"] == "executive"
    assert people["gone"]["is_active"] is False and people["sara"]["role"] == "employee"
    # The five of every branch, and الموارد البشرية only where someone is (or heads it).
    assert branches[a]["departments"] == ["التدريب", "المالية", "التسويق", "الإداري", "الجودة", "الموارد البشرية"]
    assert branches[a2]["departments"] == ["التدريب", "المالية", "التسويق", "الإداري", "الجودة"]
    assert branches[a]["manager"] == str(staff["mgr"].id) and branches[a]["heads"] == {"الموارد البشرية": str(staff["fin"].id)}
    # A name in two institutes gets its institute after it.
    assert branches[a]["name"] != branches[str(staff["twin"].id)]["name"]
    assert branches[a2]["name"] == "فرع جدة"


def test_command_off_dry_run_and_push(staff, settings, monkeypatch):
    out = StringIO()
    call_command("sync_tasks_staff", stdout=out)
    assert "off" in out.getvalue()
    out = StringIO()
    call_command("sync_tasks_staff", "--dry-run", stdout=out)
    assert "would send 6 employees" in out.getvalue() and "1 without" in out.getvalue()
    settings.TASKS_SYNC_URL, settings.TASKS_SYNC_TOKEN = "https://tasks.example/api/staff-sync/", "tok"
    sent = {}

    class Resp:
        status_code = 200

        def json(self):
            return {"created": 6, "updated": 0}

    def post(url, json, timeout, headers):
        sent.update(url=url, json=json, headers=headers)
        return Resp()

    monkeypatch.setattr(tasks_sync.requests, "post", post)
    out = StringIO()
    call_command("sync_tasks_staff", stdout=out)
    assert sent["headers"] == {"Authorization": "Bearer tok"} and len(sent["json"]["employees"]) == 6
    assert "created=6" in out.getvalue() and "sent=6" in out.getvalue() and "sara" not in out.getvalue()
    Resp.status_code = 403
    with pytest.raises(Exception, match="403"):
        call_command("sync_tasks_staff", stdout=StringIO())


def test_department_names():
    assert tasks_sync.department_name("قسم التدريب والتطوير") == "التدريب"
    assert tasks_sync.department_name("الشئون الإدارية") == "الإداري"
    assert tasks_sync.department_name("إدارة الموارد البشرية") == "الموارد البشرية"
    assert tasks_sync.department_name("المحاسبة") == "المالية"
    assert tasks_sync.department_name("خدمة العملاء") == "خدمة العملاء"


@pytest.fixture
def wire(settings, monkeypatch):
    """The tasks system, faked: records what is sent; `fail` makes it refuse."""
    settings.EXTERNAL_MAIL_DOMAIN = "mail.example"
    settings.TASKS_SYNC_URL, settings.TASKS_SYNC_TOKEN = "https://tasks.example/api/staff-sync/", "tok"
    state = {"sent": [], "fail": False}

    class Resp:
        def __init__(self, code):
            self.status_code = code

        def json(self):
            return {"created": 1}

    def post(url, json, timeout, headers):
        state["sent"].append(json)
        return Resp(503 if state["fail"] else 200)

    monkeypatch.setattr(tasks_sync.requests, "post", post)
    return state


def test_sent_the_moment_the_admin_changes_someone(api_client, user_factory, branch_a, branch_a2, wire):
    from .messaging_utils import auth

    admin = user_factory("sys.admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    h = auth(api_client, "sys.admin")
    # Created: sent at once, alone (no switching anyone else off there).
    r = api_client.post("/api/v1/users/", {"username": "new.one", "first_name": "جديد", "last_name": "موظف",
                                           "membership": {"institute_id": str(branch_a.institute_id),
                                                          "branch_id": str(branch_a.id)}},
                        format="json", **h)
    assert r.status_code == 201, r.content
    assert r.json()["tasks_sync"] == "sent"
    body = wire["sent"][-1]
    assert body["full"] is False and [e["username"] for e in body["employees"]] == ["new.one"]
    assert body["employees"][0]["email"] == "new.one@mail.example" and body["employees"][0]["branch"] == str(branch_a.id)
    assert body["branches"]   # with the branches, so a new branch is made there too
    uid = r.json()["id"]
    # Switched off: sent switched off.
    r = api_client.patch(f"/api/v1/users/{uid}/", {"is_active": False}, format="json", **h)
    assert r.json()["tasks_sync"] == "sent" and wire["sent"][-1]["employees"][0]["is_active"] is False
    api_client.patch(f"/api/v1/users/{uid}/", {"is_active": True}, format="json", **h)
    # Moved to another branch: sent.
    n = len(wire["sent"])
    r = api_client.post(f"/api/v1/users/{uid}/transfer/", {"institute": str(branch_a2.institute_id),
                                                            "branch": str(branch_a2.id)}, format="json", **h)
    assert r.status_code == 201, r.content
    assert len(wire["sent"]) == n + 1 and wire["sent"][-1]["employees"][0]["branch"] == str(branch_a2.id)
    # A role: sent with it.
    r = api_client.post("/api/v1/roles/assignments/", {"user_id": uid, "role_code": "branch_manager",
                                                        "institute_id": str(branch_a2.institute_id),
                                                        "branch_id": str(branch_a2.id)}, format="json", **h)
    assert r.status_code == 201, r.content
    assert wire["sent"][-1]["employees"][0]["role"] == "branch_manager"
    # The tasks system down: the change here is saved, and the screen is told.
    wire["fail"] = True
    r = api_client.patch(f"/api/v1/users/{uid}/", {"first_name": "اسم"}, format="json", **h)
    assert r.status_code == 200 and r.json()["tasks_sync"] == "failed"
    wire["fail"] = False


def test_own_profile_changes_are_not_sent(api_client, user_factory, branch_a, wire):
    from .conftest import DEFAULT_PASSWORD
    from .messaging_utils import auth

    user_factory("emp.one", membership_unit=branch_a)
    h = auth(api_client, "emp.one")
    r = api_client.patch("/api/v1/users/me/profile/", {"phone": "0511111111", "current_password": DEFAULT_PASSWORD},
                         format="json", **h)
    assert r.status_code == 200, r.content
    assert wire["sent"] == []


def test_the_admin_corrects_the_phone_and_it_reaches_tasks(api_client, user_factory, branch_a, wire):
    from apps.audit.models import AuditLog

    from .messaging_utils import auth

    admin = user_factory("sys.admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    emp = user_factory("emp.two", membership_unit=branch_a)
    h = auth(api_client, "sys.admin")
    r = api_client.patch(f"/api/v1/users/{emp.id}/", {"phone": " 0522  222222 "}, format="json", **h)
    assert r.status_code == 200, r.content
    assert r.json()["tasks_sync"] == "sent"
    emp.refresh_from_db()
    assert emp.phone == "0522 222222"
    assert [e["mobile"] for e in wire["sent"][-1]["employees"]] == ["0522 222222"]
    entry = AuditLog.objects.get(action="user_phone_set", target_id=emp.id)
    assert entry.metadata == {"set": True} and "0522" not in str(entry.metadata)
    # Only the administrator: an employee can't set someone else's number.
    user_factory("emp.three", membership_unit=branch_a)
    r = api_client.patch(f"/api/v1/users/{emp.id}/", {"phone": "1"}, format="json", **auth(api_client, "emp.three"))
    emp.refresh_from_db()
    assert r.status_code == 403 and emp.phone == "0522 222222"


def test_a_deleted_account_is_switched_off_there(api_client, user_factory, branch_a, wire):
    from .messaging_utils import auth

    admin = user_factory("sys.admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    unused = user_factory("never.used", membership_unit=branch_a)
    h = auth(api_client, "sys.admin")
    r = api_client.delete(f"/api/v1/users/{unused.id}/", **h)
    assert r.status_code == 204, r.content
    sent = wire["sent"][-1]["employees"]
    assert [(e["key"], e["is_active"]) for e in sent] == [(str(unused.id), False)]


def test_off_sends_nothing(api_client, user_factory, branch_a, settings, monkeypatch):
    from .messaging_utils import auth

    monkeypatch.setattr(tasks_sync.requests, "post", lambda *a, **k: pytest.fail("sent while off"))
    admin = user_factory("sys.admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    r = api_client.post("/api/v1/users/", {"username": "x.y", "first_name": "س"}, format="json",
                        **auth(api_client, "sys.admin"))
    assert r.status_code == 201 and r.json()["tasks_sync"] == "off"
