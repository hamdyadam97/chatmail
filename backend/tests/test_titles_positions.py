"""Titles (أ. · د. …) before names and positions (المدير التنفيذي …) after them:
the administrator's lists, the employee screen, the import, and the names
everyone sees. Display only — neither grants anything."""
import io

import openpyxl
import pytest

from apps.accounts.models import Honorific, Position, User
from apps.audit.models import AuditLog

from .conftest import assign_role
from .correspondence_utils import make_employee
from .messaging_utils import auth

pytestmark = pytest.mark.django_db

USERS = "/api/v1/users/"


@pytest.fixture
def people(api_client, user_factory, branch_a):
    central = user_factory("tt_admin", membership_unit=branch_a)
    assign_role(central, "sys_admin")
    scoped = user_factory("tt_scoped", membership_unit=branch_a)
    assign_role(scoped, "sys_admin", institute=branch_a.institute, branch=branch_a)
    emp = make_employee(user_factory, "tt_emp", branch_a)
    other = make_employee(user_factory, "tt_other", branch_a)
    return {
        "central": central, "emp": emp, "other": other,
        "h_admin": auth(api_client, "tt_admin"), "h_scoped": auth(api_client, "tt_scoped"),
        "h_emp": auth(api_client, "tt_emp"),
    }


def test_seeded_lists_and_who_edits_them(api_client, people):
    lst = api_client.get(f"{USERS}titles/honorifics/", **people["h_admin"]).json()
    assert [i["name"] for i in lst["items"]][:4] == ["أ.", "د.", "أ.د.", "م."] and lst["can_edit"]
    pos = api_client.get(f"{USERS}titles/positions/", **people["h_admin"]).json()["items"]
    assert pos[0]["name"] == "الوكيل العام" and pos[-1]["name"] == "موظف"
    # A branch-scoped account manager picks from the lists but does not change them.
    scoped = api_client.get(f"{USERS}titles/positions/", **people["h_scoped"])
    assert scoped.status_code == 200 and not scoped.json()["can_edit"]
    assert api_client.post(f"{USERS}titles/positions/", {"name": "مستشار"}, format="json",
                           **people["h_scoped"]).status_code == 403
    assert api_client.get(f"{USERS}titles/positions/", **people["h_emp"]).status_code == 403
    assert api_client.get(f"{USERS}titles/nope/", **people["h_admin"]).status_code == 400

    added = api_client.post(f"{USERS}titles/positions/", {"name": "  مستشار   قانوني "}, format="json",
                            **people["h_admin"])
    assert added.status_code == 201 and added.json()["items"][-1]["name"] == "مستشار قانوني"
    assert api_client.post(f"{USERS}titles/positions/", {"name": "مستشار قانوني"}, format="json",
                           **people["h_admin"]).status_code == 400
    ids = [i["id"] for i in added.json()["items"]]
    reordered = api_client.put(f"{USERS}titles/positions/", {"ids": [ids[-1], *ids[:-1]]}, format="json",
                               **people["h_admin"]).json()["items"]
    assert reordered[0]["name"] == "مستشار قانوني"
    assert AuditLog.objects.filter(action="positions_added").exists()


def test_title_and_position_show_everywhere_but_name_stays_bare(api_client, people):
    dr = Honorific.objects.get(name="د.")
    ceo = Position.objects.get(name="المدير التنفيذي")
    emp = people["emp"]
    resp = api_client.patch(f"{USERS}{emp.id}/", {"honorific_id": str(dr.id), "position_id": str(ceo.id)},
                            format="json", **people["h_admin"])
    assert resp.status_code == 200
    emp.refresh_from_db()
    bare = emp.full_name
    assert emp.display_name == f"د. {bare}" and emp.shown_name == f"د. {bare}"
    assert AuditLog.objects.filter(action="user_honorific_set", target_id=emp.id).exists()

    # The directory: «د. …» with the position, and senior positions first.
    directory = api_client.get(USERS, **people["h_emp"]).json()
    me = next(u for u in directory if u["id"] == str(emp.id))
    assert me["full_name"] == f"د. {bare}" and me["position"] == "المدير التنفيذي"
    assert directory[0]["id"] == str(emp.id)
    # Login / me shows it too.
    assert api_client.get(f"{USERS}me/", **people["h_emp"]).json()["full_name"] == f"د. {bare}"
    # The admin screen still edits the bare name.
    managed = api_client.get(f"{USERS}managed/?q=tt_emp", **people["h_admin"]).json()["results"][0]
    assert managed["full_name"] == bare and managed["display_name"] == f"د. {bare}"
    assert managed["honorific"]["name"] == "د." and managed["position"]["name"] == "المدير التنفيذي"

    # Renaming the first name keeps the title.
    api_client.patch(f"{USERS}{emp.id}/", {"first_name": "خالد"}, format="json", **people["h_admin"])
    emp.refresh_from_db()
    assert emp.display_name.startswith("د. خالد")

    # Renaming the title rewrites names; deleting it drops it.
    api_client.patch(f"{USERS}titles/honorifics/{dr.id}/", {"name": "الدكتور"}, format="json", **people["h_admin"])
    emp.refresh_from_db()
    assert emp.display_name.startswith("الدكتور خالد")
    api_client.delete(f"{USERS}titles/honorifics/{dr.id}/", **people["h_admin"])
    emp.refresh_from_db()
    assert emp.honorific_id is None and emp.display_name == emp.full_name

    # Clearing the position; an unknown id is refused. Neither grants anything.
    assert api_client.patch(f"{USERS}{emp.id}/", {"position_id": None}, format="json",
                            **people["h_admin"]).status_code == 200
    assert api_client.patch(f"{USERS}{emp.id}/", {"position_id": "00000000-0000-0000-0000-000000000000"},
                            format="json", **people["h_admin"]).status_code == 400
    assert api_client.patch(f"{USERS}{people['other'].id}/", {"honorific_id": None}, format="json",
                            **people["h_emp"]).status_code == 403


def test_import_reads_title_and_position(api_client, people, tmp_path, branch_a, settings):
    settings.NEW_ACCOUNT_TEMP_PASSWORD = ""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["الاسم", "اسم المستخدم", "اللقب", "المنصب", "الفرع"])
    ws.append(["سارة علي", "sara.ali", "د.", "مدير فرع", branch_a.name])
    ws.append(["مازن عمر", "mazen.omar", "بروف", "", branch_a.name])
    ws.append(["هند سعد", "hind.saad", "", "", branch_a.name])
    path = tmp_path / "t.xlsx"
    wb.save(path)
    with open(path, "rb") as fh:
        body = api_client.post(f"{USERS}import/", {"file": fh, "apply": "1"}, format="multipart",
                               **people["h_admin"]).json()
    rows = {r["username"]: r for r in body["rows"]}
    assert rows["mazen.omar"]["status"] == "اللقب غير موجود في القائمة"
    sara = User.objects.get(username="sara.ali")
    assert sara.display_name == "د. سارة علي" and sara.full_name == "سارة علي"
    assert sara.position.name == "مدير فرع"
    assert User.objects.get(username="hind.saad").display_name == "هند سعد"

    template = api_client.get(f"{USERS}import/template/", **people["h_admin"])
    header = next(openpyxl.load_workbook(io.BytesIO(template.content)).active.iter_rows(values_only=True))
    assert "اللقب" in header and "المنصب" in header


def test_one_click_for_everyone_without_and_bulk_by_filter(api_client, people, user_factory, branch_a, branch_b):
    dr, ustaz = Honorific.objects.get(name="د."), Honorific.objects.get(name="أ.")
    branch_mgr = Position.objects.get(name="مدير فرع")
    emp, other = people["emp"], people["other"]
    faw = make_employee(user_factory, "tt_faw", branch_b)
    api_client.patch(f"{USERS}{emp.id}/", {"honorific_id": str(dr.id)}, format="json", **people["h_admin"])

    listing = api_client.get(f"{USERS}titles/honorifics/", **people["h_admin"]).json()
    without = listing["unset"]
    assert without >= 3
    # Only the central manager fills everyone.
    assert api_client.post(f"{USERS}titles/honorifics/{ustaz.id}/fill-unset/",
                           **people["h_scoped"]).status_code == 403
    filled = api_client.post(f"{USERS}titles/honorifics/{ustaz.id}/fill-unset/", **people["h_admin"]).json()
    assert filled["count"] == without and filled["unset"] == 0
    emp.refresh_from_db(); other.refresh_from_db()
    assert emp.honorific_id == dr.id  # kept his own
    assert other.display_name == f"أ. {other.full_name}"
    assert AuditLog.objects.get(action="honorifics_filled").metadata == {"count": without}

    # Bulk by the list filter: a branch-scoped manager reaches only his branch.
    r = api_client.post(f"{USERS}managed/bulk-titles/?status=all", {"all": True, "position_id": str(branch_mgr.id)},
                        format="json", **people["h_scoped"])
    assert r.status_code == 200
    faw.refresh_from_db(); other.refresh_from_db()
    assert faw.position_id is None and other.position_id == branch_mgr.id
    # By ticked ids; null clears.
    r = api_client.post(f"{USERS}managed/bulk-titles/", {"ids": [str(other.id)], "honorific_id": None},
                        format="json", **people["h_admin"])
    assert r.json()["changed"] == {"honorifics": 1}
    other.refresh_from_db()
    assert other.honorific_id is None and other.display_name == other.full_name
    assert api_client.post(f"{USERS}managed/bulk-titles/", {"ids": ["x"], "honorific_id": None}, format="json",
                           **people["h_admin"]).status_code == 400
    assert api_client.post(f"{USERS}managed/bulk-titles/", {"ids": [str(other.id)]}, format="json",
                           **people["h_admin"]).status_code == 400
    assert api_client.post(f"{USERS}managed/bulk-titles/", {"all": True, "honorific_id": None}, format="json",
                           **people["h_emp"]).status_code == 403
