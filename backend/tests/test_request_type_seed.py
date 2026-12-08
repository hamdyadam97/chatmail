"""The institutes' request types (user decision 2026-12-08): seeded with role
paths, and «من يقدّمه» limits who sees and files each type."""
import pytest
from django.core.management import call_command
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.approvals.management.commands.seed_request_types import TYPES
from apps.approvals.models import ApprovalWorkflow

from .conftest import assign_role
from .correspondence_utils import _blob_root, make_employee  # noqa: F401  (autouse blob dir)
from .messaging_utils import auth
from .test_signed_requests import API, _scan

pytestmark = pytest.mark.django_db


@pytest.fixture
def people(api_client, user_factory, branch_a):
    admin = user_factory("ts_admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    emp = make_employee(user_factory, "ts_emp", branch_a)
    bm = make_employee(user_factory, "ts_bm", branch_a)
    assign_role(bm, "branch_manager", institute=branch_a.institute, branch=branch_a)
    rm = make_employee(user_factory, "ts_rm", branch_a)
    assign_role(rm, "regional_manager", institute=branch_a.institute, branch=branch_a)
    ex = make_employee(user_factory, "ts_ex", branch_a)
    assign_role(ex, "executive")
    h = {n: auth(api_client, n) for n in ("ts_admin", "ts_emp", "ts_bm", "ts_rm")}
    return {"bm": bm, "rm": rm, "ex": ex, "h": h}


def _names(api_client, headers):
    return [t["name"] for t in api_client.get(f"{API}request-types/", **headers).json()]


def test_seed_is_idempotent_and_types_follow_the_filer(api_client, people):
    call_command("seed_request_types")
    assert ApprovalWorkflow.objects.filter(signable=True).count() == len(TYPES) == 47
    call_command("seed_request_types")
    assert ApprovalWorkflow.objects.filter(signable=True).count() == 47

    h = people["h"]
    emp, bm, rm = _names(api_client, h["ts_emp"]), _names(api_client, h["ts_bm"]), _names(api_client, h["ts_rm"])
    assert len(emp) == 16 and "طلب إجازة" in emp and "طلب تعيين موظف" not in emp and "طلب افتتاح فرع" not in emp
    assert len(bm) == 16 + 18 and "طلب تعيين موظف" in bm and "طلب افتتاح فرع" not in bm
    assert len(rm) == 16 + 13 and "طلب افتتاح فرع" in rm and "طلب تعيين موظف" not in rm
    assert rm.count("طلب زيادة ميزانية") == 1 and bm.count("طلب زيادة ميزانية") == 1

    # the chain by name: the branch manager's «طلب تعيين موظف» goes to the regional manager, then the executive
    t = next(x for x in api_client.get(f"{API}request-types/", **h["ts_bm"]).json() if x["name"] == "طلب تعيين موظف")
    assert [[p["id"] for p in s["people"]] for s in t["chain"]] == [[str(people["rm"].id)], [str(people["ex"].id)]]
    # an employee cannot file a type that is not theirs, even by id
    r = api_client.post(f"{API}file-request/", {
        "workflow_id": t["id"], "title": "تعيين", "file": SimpleUploadedFile("a.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["ts_emp"])
    assert r.status_code == 400


def test_admin_sets_who_files_a_type(api_client, people):
    h = people["h"]
    wf = api_client.post(f"{API}workflows/", {
        "name": "طلب خاص", "signable": True, "filer_roles": ["regional_manager"],
        "steps": [{"type": "any", "approver_selectors": [{"role": "executive", "scope": "central"}]}],
    }, format="json", **h["ts_admin"])
    assert wf.status_code == 201 and wf.json()["filer_roles"] == ["regional_manager"]
    assert "طلب خاص" not in _names(api_client, h["ts_emp"]) and "طلب خاص" in _names(api_client, h["ts_rm"])
    url = f"{API}workflows/{wf.json()['id']}/"
    assert api_client.patch(url, {"filer_roles": ["nobody"]}, format="json", **h["ts_admin"]).status_code == 400
    assert api_client.patch(url, {"filer_roles": []}, format="json", **h["ts_admin"]).json()["filer_roles"] == []
    assert "طلب خاص" in _names(api_client, h["ts_emp"])
