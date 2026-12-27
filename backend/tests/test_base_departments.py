"""The five departments of every branch in one press (التدريب، المالية، التسويق، الإداري،
الجودة), and one department for a group of employees, each in their own branch, then sent
to the tasks system. Both for the administrator only."""
import pytest

from apps.accounts import tasks_sync
from apps.audit.models import AuditLog
from apps.org.models import Branch, Department, EmployeeMembership

from .conftest import assign_role
from .messaging_utils import auth

pytestmark = pytest.mark.django_db

FIVE = {"التدريب", "المالية", "التسويق", "الإداري", "الجودة"}


@pytest.fixture
def admin(user_factory, branch_a):
    a = user_factory("sys.admin", membership_unit=branch_a)
    assign_role(a, "sys_admin")
    return a


def _names(branch):
    return {tasks_sync.department_name(n) for n in Department.objects.filter(branch=branch).values_list("name", flat=True)}


def test_the_five_in_every_branch_once(api_client, admin, institute_a, branch_a, branch_a2):
    Department.objects.create(institute=institute_a, branch=branch_a, name="الشؤون المالية", code="RYD-FIN")
    h = auth(api_client, "sys.admin")
    branches = Branch.objects.filter(is_active=True, institute__is_active=True).count()
    r = api_client.post("/api/v1/org/departments/base/", {}, format="json", **h)
    assert r.status_code == 200, r.content
    # «الشؤون المالية» counts as المالية: no double, and its code was taken, so none clashes.
    assert r.json() == {"created": 5 * branches - 1, "branches": branches}
    assert _names(branch_a) == FIVE and _names(branch_a2) == FIVE
    assert Department.objects.filter(branch=branch_a).count() == 5
    assert set(Department.objects.filter(branch=branch_a2).values_list("code", flat=True)) == {
        "JED-TRN", "JED-FIN", "JED-MKT", "JED-ADM", "JED-QA"}
    assert AuditLog.objects.filter(action="org_structure_changed", metadata__op="base_departments").count() == 1
    # Pressed again: nothing.
    r = api_client.post("/api/v1/org/departments/base/", {}, format="json", **h)
    assert r.json() == {"created": 0, "branches": 0}


def test_an_employee_cannot_add_them(api_client, user_factory, branch_a):
    user_factory("emp", membership_unit=branch_a)
    r = api_client.post("/api/v1/org/departments/base/", {}, format="json", **auth(api_client, "emp"))
    assert r.status_code == 403
    assert not Department.objects.filter(branch=branch_a).exists()


def test_one_department_for_a_group_each_in_their_branch(api_client, admin, user_factory, institute_a,
                                                         branch_a, branch_a2, settings, monkeypatch):
    settings.EXTERNAL_MAIL_DOMAIN = "mail.example"
    settings.TASKS_SYNC_URL, settings.TASKS_SYNC_TOKEN = "https://tasks.example/api/staff-sync/", "tok"
    sent = []

    class Resp:
        status_code = 200

        def json(self):
            return {}

    monkeypatch.setattr(tasks_sync.requests, "post", lambda url, json, timeout, headers: sent.append(json) or Resp())
    ryd = Department.objects.create(institute=institute_a, branch=branch_a, name="الشؤون المالية", code="RYD-F")
    jed = Department.objects.create(institute=institute_a, branch=branch_a2, name="المالية", code="JED-F")
    one = user_factory("one", membership_unit=branch_a)
    two = user_factory("two", membership_unit=branch_a2)
    three = user_factory("three", membership_unit=branch_a2)
    nobranch = user_factory("inst.only", membership_unit=institute_a)
    Department.objects.create(institute=institute_a, branch=branch_a2, name="التسويق", code="JED-M")
    h = auth(api_client, "sys.admin")
    ids = [str(u.id) for u in (one, two, nobranch)]
    r = api_client.post("/api/v1/users/managed/bulk-department/", {"ids": ids, "department": "المالية"},
                        format="json", **h)
    assert r.status_code == 200, r.content
    body = r.json()
    assert body["changed"] == 2 and body["no_department"] == 0 and body["no_branch"] == 1
    assert body["tasks_sync"] == "sent"
    primary = lambda u: EmployeeMembership.objects.get(user=u, is_primary=True)  # noqa: E731
    assert primary(one).department_id == ryd.id and primary(two).department_id == jed.id
    assert primary(three).department_id is None   # not chosen
    assert {e["username"]: e["department"] for e in sent[-1]["employees"]} == {"one": "المالية", "two": "المالية"}
    # A branch without that department: counted, nothing changed.
    r = api_client.post("/api/v1/users/managed/bulk-department/", {"ids": [str(one.id)], "department": "التسويق"},
                        format="json", **h)
    assert r.json()["changed"] == 0 and r.json()["no_department"] == 1
    assert primary(one).department_id == ryd.id
    # Same again: no change, nothing sent.
    before = len(sent)
    r = api_client.post("/api/v1/users/managed/bulk-department/", {"ids": ids, "department": "المالية"},
                        format="json", **h)
    assert r.json()["changed"] == 0 and r.json()["tasks_sync"] is None and len(sent) == before
    entry = AuditLog.objects.filter(action="users_department_bulk_set").first()
    assert set(entry.metadata) == {"count", "missing", "no_branch", "not_allowed", "all"}


def test_an_employee_cannot_set_departments(api_client, user_factory, institute_a, branch_a):
    Department.objects.create(institute=institute_a, branch=branch_a, name="المالية", code="RYD-F")
    emp = user_factory("emp", membership_unit=branch_a)
    r = api_client.post("/api/v1/users/managed/bulk-department/", {"ids": [str(emp.id)], "department": "المالية"},
                        format="json", **auth(api_client, "emp"))
    assert r.status_code == 403
    assert EmployeeMembership.objects.get(user=emp, is_primary=True).department_id is None
