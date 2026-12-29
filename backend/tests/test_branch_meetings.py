"""«اجتماعات الفروع» (user decision 2026-12-22): the daily 09:00–10:00 branch
meeting, proven by the system — a rotating code typed by each head from their
own phone inside the branch (GPS, mocked refused), at least two in-branch
confirmations besides the manager; «لم يُعقد» at 10:00, the minutes lock at
10:30, a «إنذار» after repeated misses to the manager, the executives and the
regional managers; remote days with a reason up to a monthly limit; leave
excuses; read access by membership only; content sealed, no location stored."""
from datetime import date, datetime, time, timedelta

import pytest
from django.core.cache import cache
from django.core.management import call_command
from django.utils import timezone

from apps.accounts.models import User
from apps.audit.models import AuditLog
from apps.branch_meetings import services
from apps.branch_meetings.models import (
    BranchMeeting,
    MeetingAttendance,
    MeetingItem,
    MeetingMember,
    MeetingWarning,
    QualityFollower,
    ReportField,
)
from apps.notifications.models import Notification

from .conftest import assign_role
from .correspondence_utils import make_employee
from .messaging_utils import auth

pytestmark = pytest.mark.django_db

API = "/api/v1/branch-meetings/"
DAY = date(2026, 12, 23)  # a Wednesday (Friday is the default day off)
SITE = (24.7136, 46.6753)
INSIDE = {"latitude": SITE[0] + 0.0004, "longitude": SITE[1], "accuracy": 12, "mocked": False}
OUTSIDE = {"latitude": SITE[0] + 0.02, "longitude": SITE[1], "accuracy": 12, "mocked": False}
APP = {"HTTP_X_CORR_CLIENT": "app"}


def at(hour, minute=0, day=DAY):
    return timezone.make_aware(datetime.combine(day, time(hour, minute)), timezone.get_current_timezone())


@pytest.fixture
def clock(monkeypatch):
    state = {"now": at(9, 5)}
    monkeypatch.setattr(services, "_now", lambda: state["now"])
    cache.clear()
    return state


@pytest.fixture
def org(api_client, user_factory, branch_a, branch_a2, clock):
    admin = user_factory("bm_admin", membership_unit=branch_a)
    assign_role(admin, "sys_admin")
    mgr = make_employee(user_factory, "bm_mgr", branch_a2)
    assign_role(mgr, "branch_manager", institute=branch_a2.institute, branch=branch_a2)
    fin = make_employee(user_factory, "bm_fin", branch_a2)      # finance + training
    mkt = make_employee(user_factory, "bm_mkt", branch_a2)      # marketing
    adm = make_employee(user_factory, "bm_adm", branch_a2)      # administration
    clerk = make_employee(user_factory, "bm_clerk", branch_a2)  # named to attend (a witness)
    make_employee(user_factory, "bm_plain", branch_a2)          # a branch employee, not named
    outsider = make_employee(user_factory, "bm_out", branch_a)
    ex = make_employee(user_factory, "bm_exec", branch_a)
    assign_role(ex, "executive")
    rm = make_employee(user_factory, "bm_rm", branch_a)
    assign_role(rm, "regional_manager", institute=branch_a2.institute, branch=branch_a2)
    names = ("bm_admin", "bm_mgr", "bm_fin", "bm_mkt", "bm_adm", "bm_clerk", "bm_plain", "bm_out", "bm_exec", "bm_rm")
    h = {n: auth(api_client, n) for n in names}
    o = {"admin": admin, "mgr": mgr, "fin": fin, "mkt": mkt, "adm": adm, "clerk": clerk, "out": outsider,
         "ex": ex, "rm": rm, "h": h, "branch": branch_a2}
    r = api_client.put(f"{API}settings/", {
        "sites": {str(branch_a2.id): {"enabled": True, "latitude": SITE[0], "longitude": SITE[1]}},
        "heads": {str(branch_a2.id): {"finance": str(fin.id), "training": str(fin.id), "marketing": str(mkt.id),
                                      "admin": str(adm.id)}},
        "witnesses": {str(branch_a2.id): [str(clerk.id)]},
    }, format="json", **h["bm_admin"])
    assert r.status_code == 200, r.content
    return o


def _start(api_client, o, mode="in_branch", location=INSIDE, reason="", app=True):
    body = {"branch_id": str(o["branch"].id), "mode": mode, "reason": reason, "location": location}
    return api_client.post(f"{API}start/", body, format="json", **o["h"]["bm_mgr"], **(APP if app else {}))


def _field(dept, label):
    return str(ReportField.objects.get(department=dept, branch__isnull=True, active=True, label=label).id)


def _item(api_client, o, who, mid, dept, values):
    return api_client.post(f"{API}{mid}/item/", {"department": dept, "values": values}, format="json", **o["h"][who])


def _code(o, mid):
    return services.current_code(BranchMeeting.objects.get(id=mid))[0]


def _check_in(api_client, o, who, mid, *, mode="in_branch", location=INSIDE, reason="", code=None, app=True):
    return api_client.post(f"{API}{mid}/check-in/", {
        "code": code if code is not None else _code(o, mid), "mode": mode, "reason": reason, "location": location,
    }, format="json", **o["h"][who], **(APP if app else {}))


def test_settings_admin_or_executive_only(api_client, org, clock):
    h = org["h"]
    assert api_client.get(f"{API}settings/", **h["bm_mgr"]).status_code == 403
    assert api_client.put(f"{API}settings/", {"remote_days": 2}, format="json", **h["bm_mgr"]).status_code == 403
    out = api_client.get(f"{API}settings/", **h["bm_exec"]).json()
    row = next(b for b in out["branches"] if b["id"] == str(org["branch"].id))
    assert row["enabled"] and row["heads"]["training"]["id"] == str(org["fin"].id)
    assert [m["id"] for m in row["managers"]] == [str(org["mgr"].id)]
    # Switching on and assigning: the system admin only (2026-12-26); the executive keeps the rest.
    assert out["can_assign"] is False
    other = next(b for b in out["branches"] if b["id"] != str(org["branch"].id))
    r = api_client.put(f"{API}settings/", {"sites": {other["id"]: {"enabled": True, "latitude": SITE[0], "longitude": SITE[1]}}},
                       format="json", **h["bm_exec"])
    assert r.status_code == 403
    assert api_client.put(f"{API}settings/", {"heads": {other["id"]: {"finance": str(org["fin"].id)}}}, format="json",
                          **h["bm_exec"]).status_code == 403
    r = api_client.put(f"{API}settings/", {"remote_days": 2}, format="json", **h["bm_exec"])
    assert r.status_code == 200 and r.json()["remote_days"] == 2
    assert api_client.get(f"{API}settings/", **h["bm_admin"]).json()["can_assign"] is True
    # Enabling a branch needs its location.
    r = api_client.put(f"{API}settings/", {"sites": {other["id"]: {"enabled": True}}}, format="json", **h["bm_admin"])
    assert r.status_code == 400
    assert api_client.put(f"{API}settings/", {"window_end": 500}, format="json", **h["bm_admin"]).status_code == 400


def test_start_window_location_and_manager_only(api_client, org, clock):
    clock["now"] = at(8, 59)
    assert _start(api_client, org).status_code == 400  # before 09:00
    clock["now"] = at(9, 10)
    assert api_client.post(f"{API}start/", {"branch_id": str(org["branch"].id), "mode": "remote", "reason": "visit"},
                           format="json", **org["h"]["bm_fin"]).status_code == 403
    assert _start(api_client, org, app=False).status_code == 400            # in-branch needs the app
    r = _start(api_client, org, location=OUTSIDE)
    assert r.status_code == 400 and "خارج نطاق الفرع" in str(r.json())
    assert _start(api_client, org, location={**INSIDE, "mocked": True}).status_code == 400
    assert _start(api_client, org, location={**INSIDE, "accuracy": 900}).status_code == 400
    r = _start(api_client, org)
    assert r.status_code == 201, r.content
    m = r.json()
    assert m["status"] == "open" and m["mode"] == "in_branch" and m["is_manager"]
    assert _start(api_client, org).status_code == 409
    # Heads told it started; the executive and the regional manager are members from the start.
    assert Notification.objects.filter(user=org["mkt"], kind="branch_meeting_started").exists()
    assert not Notification.objects.filter(user=org["mgr"], kind="branch_meeting_started").exists()
    for who in ("bm_exec", "bm_rm", "bm_fin"):
        assert api_client.get(f"{API}{m['id']}/", **org["h"][who]).status_code == 200
    assert api_client.get(f"{API}{m['id']}/", **org["h"]["bm_out"]).status_code == 403
    # The code: for the manager only.
    code = api_client.get(f"{API}{m['id']}/code/", **org["h"]["bm_mgr"]).json()
    assert len(code["code"]) == 6 and 0 < code["seconds"] <= 60
    assert api_client.get(f"{API}{m['id']}/code/", **org["h"]["bm_fin"]).status_code == 403
    # No coordinates anywhere in the audit trail.
    meta = list(AuditLog.objects.filter(action="branch_meeting_started").values_list("metadata", flat=True))
    assert meta and all("latitude" not in str(x) and "24.71" not in str(x) for x in meta)
    clock["now"] = at(10, 0)
    BranchMeeting.objects.all().delete()
    assert _start(api_client, org).status_code == 400  # past 10:00


def test_full_meeting_is_held(api_client, org, clock):
    mid = _start(api_client, org).json()["id"]
    h = org["h"]
    # A wrong code, an outside phone, a browser: refused.
    assert _check_in(api_client, org, "bm_fin", mid, code="000000" if _code(org, mid) != "000000" else "111111").status_code == 400
    assert _check_in(api_client, org, "bm_fin", mid, location=OUTSIDE).status_code == 400
    assert _check_in(api_client, org, "bm_fin", mid, app=False).status_code == 400
    assert _check_in(api_client, org, "bm_out", mid).status_code == 403  # not of the branch
    # The code of the previous minute still works; older does not.
    m = BranchMeeting.objects.get(id=mid)
    old = services.code_at(m, clock["now"] - timedelta(seconds=60))
    assert _check_in(api_client, org, "bm_fin", mid, code=old).status_code == 200
    assert _check_in(api_client, org, "bm_fin", mid).status_code == 409
    assert _check_in(api_client, org, "bm_mkt", mid).status_code == 200
    assert _check_in(api_client, org, "bm_adm", mid, mode="remote", reason="visit").status_code == 200
    # Items: a head for their own departments, after checking in.
    results = _field("training", "نتائج الاختبارات")
    r = _item(api_client, org, "bm_fin", mid, "training", {results: "اختبار الدفعة", _field("training", "هل تمت الاختبارات؟"): "yes"})
    assert r.status_code == 200, r.content
    assert _item(api_client, org, "bm_mkt", mid, "finance", {_field("finance", "الإيرادات"): "5"}).status_code == 403
    assert api_client.post(f"{API}{mid}/decisions/", {"text": "متابعة التحصيل يوميًا"}, format="json",
                           **h["bm_mkt"]).status_code == 403
    assert api_client.post(f"{API}{mid}/decisions/", {"text": "متابعة التحصيل يوميًا"}, format="json",
                           **h["bm_mgr"]).status_code == 200
    item = MeetingItem.objects.get(meeting_id=mid, department="training")
    assert "اختبار".encode() not in bytes(item.body_enc)
    assert "التحصيل".encode() not in bytes(BranchMeeting.objects.get(id=mid).decisions_enc)
    for who in ("bm_fin", "bm_mkt", "bm_adm"):
        assert api_client.post(f"{API}{mid}/confirm/", {}, format="json", **h[who]).status_code == 200
    detail = api_client.get(f"{API}{mid}/", **h["bm_exec"]).json()
    assert detail["decisions"] == "متابعة التحصيل يوميًا"
    training = next(i for i in detail["items"] if i["department"] == "training")
    shown = {f["label"]: f["value"] for f in training["fields"]}
    assert shown["نتائج الاختبارات"] == "اختبار الدفعة" and shown["هل تمت الاختبارات؟"] == "yes"
    assert training["author"]["id"] == str(org["fin"].id)
    assert {a["kind"] for a in detail["attendance"]} == {"in_branch", "remote"}
    assert all(a["distance_m"] is None or a["distance_m"] < 150 for a in detail["attendance"])
    assert api_client.post(f"{API}{mid}/close/", {}, format="json", **h["bm_fin"]).status_code == 403
    r = api_client.post(f"{API}{mid}/close/", {}, format="json", **h["bm_mgr"])
    assert r.status_code == 200 and r.json()["status"] == "held" and r.json()["proofs"] == 2
    # A code poll racing the close: no code, no error.
    assert api_client.get(f"{API}{mid}/code/", **h["bm_mgr"]).json() == {"code": None, "seconds": 0}
    # Locked after close.
    assert _item(api_client, org, "bm_mkt", mid, "marketing", {_field("marketing", "عدد المسجلين"): "3"}).status_code == 409
    titles = Notification.objects.filter(ref_id=mid).values_list("title_generic", flat=True)
    assert all("التحصيل" not in t and "اختبار" not in t for t in titles)


def test_absent_head_partial_leave_excused_and_weak(api_client, org, clock):
    services.add_leave(org["admin"], user_id=str(org["adm"].id), start=DAY, end=DAY)
    mid = _start(api_client, org).json()["id"]
    assert _check_in(api_client, org, "bm_fin", mid).status_code == 200
    assert _check_in(api_client, org, "bm_clerk", mid).status_code == 200  # the witness
    assert _check_in(api_client, org, "bm_clerk", mid).status_code == 409
    assert api_client.post(f"{API}{mid}/check-in/", {"code": _code(org, mid), "mode": "remote", "reason": "visit"},
                           format="json", **org["h"]["bm_clerk"], **APP).status_code == 409
    for who in ("bm_fin", "bm_clerk"):
        api_client.post(f"{API}{mid}/confirm/", {}, format="json", **org["h"][who])
    m = api_client.post(f"{API}{mid}/close/", {}, format="json", **org["h"]["bm_mgr"]).json()
    # Marketing missing without leave ⇒ «ناقص»; administration on leave ⇒ excused.
    assert m["status"] == "partial" and [p["id"] for p in m["absent"]] == [str(org["mkt"].id)]
    assert [p["id"] for p in m["excused"]] == [str(org["adm"].id)]
    # Next day: only one proof ⇒ «إثبات ضعيف».
    clock["now"] = at(9, 5, DAY + timedelta(days=1))
    mid2 = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_fin", mid2)
    api_client.post(f"{API}{mid2}/confirm/", {"objection": "البند ناقص"}, format="json", **org["h"]["bm_fin"])
    m2 = api_client.post(f"{API}{mid2}/close/", {}, format="json", **org["h"]["bm_mgr"]).json()
    assert m2["status"] == "weak" and m2["attendance"][0]["objection"] == "البند ناقص"
    att = MeetingAttendance.objects.get(meeting_id=mid2)
    assert "ناقص".encode() not in bytes(att.objection_enc)


def test_sweep_due_remind_missed_and_exempt(api_client, org, clock):
    clock["now"] = at(9, 1)
    call_command("branch_meeting_sweep")
    services.sweep(now=at(9, 2))
    due = Notification.objects.filter(kind="branch_meeting_due")
    assert set(due.values_list("user__username", flat=True)) == {"bm_mgr", "bm_fin", "bm_mkt", "bm_adm"}
    assert due.count() == 4  # once
    services.sweep(now=at(9, 46))
    services.sweep(now=at(9, 47))
    assert list(Notification.objects.filter(kind="branch_meeting_remind").values_list("user__username", flat=True)) == ["bm_mgr"]
    services.sweep(now=at(10, 1))
    services.sweep(now=at(10, 2))
    m = BranchMeeting.objects.get(branch=org["branch"], date=DAY)
    assert m.status == "missed"
    missed = set(Notification.objects.filter(kind="branch_meeting_missed").values_list("user__username", flat=True))
    assert missed == {"bm_mgr", "bm_exec", "bm_rm"}
    assert api_client.get(f"{API}{m.id}/", **org["h"]["bm_rm"]).status_code == 200
    # Too late to start now.
    clock["now"] = at(10, 3)
    assert _start(api_client, org, mode="remote", reason="visit").status_code == 400
    # The manager on leave: an exempt day, no notices.
    nxt = DAY + timedelta(days=1)
    services.add_leave(org["admin"], user_id=str(org["mgr"].id), start=nxt, end=nxt)
    services.sweep(now=at(9, 1, nxt))
    services.sweep(now=at(10, 1, nxt))
    assert BranchMeeting.objects.get(branch=org["branch"], date=nxt).status == "exempt"
    assert not Notification.objects.filter(kind="branch_meeting_due", created_at__gte=at(0, 0, nxt)).exclude(
        user__username__in=[]).filter(user=org["mgr"]).count() > 1
    # Friday (off) and a holiday: nothing.
    services.sweep(now=at(10, 5, date(2026, 12, 25)))
    assert not BranchMeeting.objects.filter(date=date(2026, 12, 25)).exists()
    services.add_holiday(org["admin"], day=date(2026, 12, 26), label="إجازة رسمية")
    services.sweep(now=at(10, 5, date(2026, 12, 26)))
    assert not BranchMeeting.objects.filter(date=date(2026, 12, 26)).exists()


def test_open_minutes_lock_at_1030_as_partial(api_client, org, clock):
    mid = _start(api_client, org).json()["id"]
    for who in ("bm_fin", "bm_mkt", "bm_adm"):
        _check_in(api_client, org, who, mid)
        api_client.post(f"{API}{mid}/confirm/", {}, format="json", **org["h"][who])
    services.sweep(now=at(10, 29))
    assert BranchMeeting.objects.get(id=mid).status == "open"
    services.sweep(now=at(10, 30))
    m = BranchMeeting.objects.get(id=mid)
    assert m.status == "partial" and m.closed_by_system and m.proofs == 3


def test_three_misses_raise_a_warning_once(api_client, org, clock):
    days = [DAY, DAY + timedelta(days=1), DAY + timedelta(days=3)]  # Wed, Thu, (Fri off) Sat
    for d in days:
        services.sweep(now=at(10, 1, d))
    assert BranchMeeting.objects.filter(status="missed").count() == 3
    w = MeetingWarning.objects.get()
    assert w.kind == "manager" and w.user == org["mgr"] and w.level == 1 and w.count == 3
    warned = set(Notification.objects.filter(kind="branch_meeting_warning").values_list("user__username", flat=True))
    assert warned == {"bm_mgr", "bm_exec", "bm_rm"}
    services.sweep(now=at(10, 2, days[-1]))
    assert MeetingWarning.objects.count() == 1


def test_head_absent_three_times_is_warned(api_client, org, clock):
    for i, d in enumerate([DAY, DAY + timedelta(days=1), DAY + timedelta(days=3)]):
        clock["now"] = at(9, 5, d)
        mid = _start(api_client, org, mode="remote", reason="work_task").json()["id"]
        for who in ("bm_fin", "bm_adm"):
            _check_in(api_client, org, who, mid)
            api_client.post(f"{API}{mid}/confirm/", {}, format="json", **org["h"][who])
        api_client.post(f"{API}{mid}/close/", {}, format="json", **org["h"]["bm_mgr"])
    w = MeetingWarning.objects.get(kind="head")
    assert w.user == org["mkt"] and w.count == 3
    to = set(Notification.objects.filter(kind="branch_meeting_head_warning").values_list("user__username", flat=True))
    assert to == {"bm_mkt", "bm_mgr", "bm_exec", "bm_rm"}


def test_remote_days_beyond_the_limit_count(api_client, org, clock):
    api_client.put(f"{API}settings/", {"remote_days": 1}, format="json", **org["h"]["bm_admin"])
    clock["now"] = at(9, 5)
    first = _start(api_client, org, mode="remote", reason="visit", app=False)
    assert first.status_code == 201 and not first.json()["over_remote_limit"]  # remote from the web is fine
    clock["now"] = at(9, 5, DAY + timedelta(days=1))
    second = _start(api_client, org, mode="remote", reason="visit", app=False).json()
    assert second["over_remote_limit"]
    assert _start(api_client, org, mode="remote", reason="", app=False).status_code in (400, 409)
    for who in ("bm_fin", "bm_mkt", "bm_adm"):
        _check_in(api_client, org, who, second["id"])
        api_client.post(f"{API}{second['id']}/confirm/", {}, format="json", **org["h"][who])
    closed = api_client.post(f"{API}{second['id']}/close/", {}, format="json", **org["h"]["bm_mgr"]).json()
    assert closed["status"] == "partial"
    assert services.manager_misses(org["branch"], DAY) == 1


def test_today_cards_and_report(api_client, org, clock):
    cards = api_client.get(f"{API}today/", **org["h"]["bm_mgr"]).json()["cards"]
    c = next(c for c in cards if c["branch"]["id"] == str(org["branch"].id))
    assert c["role"] == "manager" and c["can_start"] and c["status"] == "not_started"
    mid = _start(api_client, org).json()["id"]
    fin = next(c for c in api_client.get(f"{API}today/", **org["h"]["bm_fin"]).json()["cards"])
    assert fin["role"] == "head" and fin["departments"] == ["finance", "training"] and fin["can_check_in"]
    assert fin["meeting_id"] == mid
    clerk = api_client.get(f"{API}today/", **org["h"]["bm_clerk"]).json()["cards"]
    assert clerk[0]["role"] == "witness" and clerk[0]["meeting_id"] is None and clerk[0]["can_check_in"] and clerk[0]["check_in_id"] == mid
    assert api_client.get(f"{API}meta/", **org["h"]["bm_out"]).json()["has_any"] is False
    ex = api_client.get(f"{API}today/", **org["h"]["bm_exec"]).json()["cards"]
    assert ex[0]["role"] == "executive" and ex[0]["status"] == "open"
    clock["now"] = at(12, 0)
    services.sweep(now=clock["now"])
    rows = api_client.get(f"{API}report/?month=2026-12", **org["h"]["bm_rm"]).json()["rows"]
    # Working days count from the day the branch was switched on (not the 1st of the month).
    assert len(rows) == 1 and rows[0]["partial"] + rows[0]["weak"] == 1
    assert rows[0]["working_days"] == 1 and rows[0]["rate"] == 100
    assert api_client.get(f"{API}report/?month=2026-12", **org["h"]["bm_fin"]).status_code == 403
    hist = api_client.get(f"{API}history/?month=2026-12", **org["h"]["bm_exec"]).json()
    assert [x["id"] for x in hist] == [mid]


def test_report_fields_values_and_manager_approval(api_client, org, clock):
    """The department's report is its fields (user decision 2026-12-22): numbers are
    numbers, a required field must be filled, the manager approves with a sealed
    note, an edit afterwards clears the approval, a field removed later keeps its
    value in the reports already written."""
    mid = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_fin", mid)
    revenue, expenses, notes = _field("finance", "الإيرادات"), _field("finance", "المصروفات"), _field("finance", "ملاحظات مالية")
    r = _item(api_client, org, "bm_fin", mid, "finance", {revenue: "عشرة"})
    assert r.status_code == 400 and "رقم" in str(r.json())
    assert _item(api_client, org, "bm_fin", mid, "finance", {revenue: ""}).status_code == 400  # empty report
    ReportField.objects.filter(id=expenses).update(required=True)
    r = _item(api_client, org, "bm_fin", mid, "finance", {revenue: "١٬٢٥٠"})
    assert r.status_code == 400 and "المصروفات" in str(r.json())
    r = _item(api_client, org, "bm_fin", mid, "finance", {revenue: "١٬٢٥٠", expenses: "300.50", notes: "تحصيل دفعة يناير"})
    assert r.status_code == 200, r.content
    fin = next(i for i in r.json()["items"] if i["department"] == "finance")
    shown = {f["label"]: f["value"] for f in fin["fields"]}
    assert shown["الإيرادات"] == "1250" and shown["المصروفات"] == "300.5" and fin["approved_at"] is None
    assert not fin["can_approve"]  # a head does not approve
    # The manager approves with a directive — sealed.
    h = org["h"]
    assert api_client.post(f"{API}{mid}/approve/", {"department": "finance", "note": "x"}, format="json",
                           **h["bm_fin"]).status_code == 403
    assert api_client.post(f"{API}{mid}/approve/", {"department": "marketing"}, format="json",
                           **h["bm_mgr"]).status_code == 400  # nothing written yet
    r = api_client.post(f"{API}{mid}/approve/", {"department": "finance", "note": "راجعوا مصروفات الصيانة"},
                        format="json", **h["bm_mgr"])
    fin = next(i for i in r.json()["items"] if i["department"] == "finance")
    assert fin["approved_at"] and fin["approved_by"]["id"] == str(org["mgr"].id) and fin["review"] == "راجعوا مصروفات الصيانة"
    item = MeetingItem.objects.get(meeting_id=mid, department="finance")
    assert "الصيانة".encode() not in bytes(item.review_enc) and "يناير".encode() not in bytes(item.body_enc)
    assert AuditLog.objects.filter(action="branch_meeting_item_approved").exists()
    assert "الصيانة" not in str(list(AuditLog.objects.values_list("metadata", flat=True)))
    # Saving the same values keeps the approval; a change clears it.
    _item(api_client, org, "bm_fin", mid, "finance", {revenue: "1250", expenses: "300.5", notes: "تحصيل دفعة يناير"})
    assert MeetingItem.objects.get(id=item.id).approved_at is not None
    _item(api_client, org, "bm_fin", mid, "finance", {revenue: "1300", expenses: "300.5", notes: "تحصيل دفعة يناير"})
    assert MeetingItem.objects.get(id=item.id).approved_at is None
    # The administrator removes «ملاحظات مالية»: the item still shows its value.
    assert api_client.delete(f"{API}fields/{notes}/", **h["bm_admin"]).status_code == 200
    fin = next(i for i in api_client.get(f"{API}{mid}/", **h["bm_fin"]).json()["items"] if i["department"] == "finance")
    removed = next(f for f in fin["fields"] if f["label"] == "ملاحظات مالية")
    assert removed["scope"] == "removed" and removed["value"] == "تحصيل دفعة يناير"
    api_client.post(f"{API}{mid}/close/", {}, format="json", **h["bm_mgr"])
    closed = next(i for i in api_client.get(f"{API}{mid}/", **h["bm_exec"]).json()["items"] if i["department"] == "finance")
    assert {f["label"] for f in closed["fields"]} >= {"الإيرادات", "المصروفات", "ملاحظات مالية"}
    assert all(f["scope"] == "saved" for f in closed["fields"])


def test_fields_added_and_removed_by_who_may(api_client, org, clock):
    h, branch = org["h"], str(org["branch"].id)
    body = {"department": "marketing", "label": "زيارات الشركات", "kind": "number", "branch_id": branch}
    # Shared fields: the administrators only; a branch's own: its manager or that head.
    assert api_client.post(f"{API}fields/", {**body, "branch_id": None}, format="json", **h["bm_mkt"]).status_code == 403
    assert api_client.post(f"{API}fields/", body, format="json", **h["bm_fin"]).status_code == 403   # not marketing's head
    assert api_client.post(f"{API}fields/", body, format="json", **h["bm_out"]).status_code == 403
    r = api_client.post(f"{API}fields/", body, format="json", **h["bm_mkt"])
    assert r.status_code == 201 and r.json()["scope"] == "branch"
    assert api_client.post(f"{API}fields/", body, format="json", **h["bm_mkt"]).status_code == 409  # twice
    own = r.json()["id"]
    r = api_client.post(f"{API}fields/", {"department": "hr", "label": "التأمينات", "kind": "text"}, format="json", **h["bm_exec"])
    assert r.status_code == 201 and r.json()["scope"] == "shared"
    assert any(f["label"] == "التأمينات" for f in api_client.get(f"{API}settings/", **h["bm_admin"]).json()["fields"])
    # The branch's field shows on its marketing report, after the shared ones.
    mid = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_mkt", mid)
    mkt = next(i for i in api_client.get(f"{API}{mid}/", **h["bm_mkt"]).json()["items"] if i["department"] == "marketing")
    assert mkt["fields"][-1]["id"] == own and mkt["can_add_field"]
    assert mkt["fields"][-1]["can_remove"] and not mkt["fields"][0]["can_remove"]  # a shared one: not theirs
    assert api_client.delete(f"{API}fields/{mkt['fields'][0]['id']}/", **h["bm_mkt"]).status_code == 403
    assert api_client.delete(f"{API}fields/{own}/", **h["bm_mkt"]).status_code == 200
    f = ReportField.objects.get(id=own)
    assert not f.active and f.removed_by == org["mkt"] and f.removed_at is not None and f.created_by == org["mkt"]
    assert AuditLog.objects.filter(action="branch_meeting_field_removed", target_id=own).exists()
    assert api_client.delete(f"{API}fields/{own}/", **h["bm_mkt"]).status_code == 400  # already removed


def test_hr_department_and_quality_follower(api_client, org, clock):
    h, branch = org["h"], org["branch"]
    mid = _start(api_client, org).json()["id"]
    depts = [i["department"] for i in api_client.get(f"{API}{mid}/", **h["bm_mgr"]).json()["items"]]
    assert "hr" not in depts and depts == ["finance", "training", "marketing", "admin", "general"]
    # «القبول والتسجيل» keeps the registration fields; «القسم الإداري» (2026-12-28) is the ordinary administration.
    items = {i["department"]: i for i in api_client.get(f"{API}{mid}/", **h["bm_mgr"]).json()["items"]}
    assert items["admin"]["label"] == "القبول والتسجيل" and items["general"]["label"] == "القسم الإداري"
    assert "أعداد المسجلين من المعهد" in [f["label"] for f in items["admin"]["fields"]]
    assert [f["label"] for f in items["general"]["fields"]] == ["الصيانة والمرافق", "المشتريات والعهد", "المراسلات والخطابات",
                                                               "ملاحظات إدارية"]
    # «متابعة الجودة»: set in the settings; reads today's meeting from then on.
    assert api_client.get(f"{API}{mid}/", **h["bm_out"]).status_code == 403
    r = api_client.put(f"{API}settings/", {
        "heads": {str(branch.id): {"hr": str(org["adm"].id)}},
        "quality": {str(branch.id): [str(org["out"].id)]},
    }, format="json", **h["bm_admin"])
    assert r.status_code == 200, r.content
    row = next(b for b in r.json()["branches"] if b["id"] == str(branch.id))
    assert [q["id"] for q in row["quality"]] == [str(org["out"].id)]
    assert QualityFollower.objects.filter(branch=branch, user=org["out"]).exists()
    assert MeetingMember.objects.get(meeting_id=mid, user=org["out"]).role == "quality"
    detail = api_client.get(f"{API}{mid}/", **h["bm_out"])
    assert detail.status_code == 200 and "hr" in [i["department"] for i in detail.json()["items"]]
    assert all(not i["can_edit"] and not i["can_approve"] for i in detail.json()["items"])
    card = next(c for c in api_client.get(f"{API}today/", **h["bm_out"]).json()["cards"] if c["branch"]["id"] == str(branch.id))
    assert card["role"] == "quality" and card["meeting_id"] == mid
    assert api_client.get(f"{API}report/?month=2026-12", **h["bm_out"]).status_code == 200
    # The HR head reports on the HR fields.
    _check_in(api_client, org, "bm_adm", mid)
    assert _item(api_client, org, "bm_adm", mid, "hr", {_field("hr", "طلبات الاستقدام"): "طلبان"}).status_code == 200
    # Removed from the follow-up: next meetings no longer include them.
    api_client.put(f"{API}settings/", {"quality": {str(branch.id): []}}, format="json", **h["bm_admin"])
    assert not QualityFollower.objects.exists()


def test_only_named_people_of_the_branch_see_it(api_client, org, clock):
    """User decision 2026-12-22: working in the branch shows nothing — only its
    manager, heads, quality follow-up and the employees named for its meeting
    (plus the executive and regional managers by role)."""
    h, branch = org["h"], org["branch"]
    mid = _start(api_client, org).json()["id"]
    plain = api_client.get(f"{API}meta/", **h["bm_plain"]).json()
    assert plain["has_any"] is False
    assert api_client.get(f"{API}today/", **h["bm_plain"]).json()["cards"] == []
    assert api_client.get(f"{API}{mid}/", **h["bm_plain"]).status_code == 403
    assert _check_in(api_client, org, "bm_plain", mid).status_code == 403
    assert api_client.get(f"{API}meta/", **h["bm_clerk"]).json()["has_any"] is True
    row = next(b for b in api_client.get(f"{API}settings/", **h["bm_admin"]).json()["branches"] if b["id"] == str(branch.id))
    assert [w["id"] for w in row["witnesses"]] == [str(org["clerk"].id)]
    # Named later: sees today's meeting card and may check in as a witness.
    plain_user = User.objects.get(username="bm_plain")
    r = api_client.put(f"{API}settings/", {"witnesses": {str(branch.id): [str(org["clerk"].id), str(plain_user.id)]}},
                       format="json", **h["bm_admin"])
    assert r.status_code == 200
    card = api_client.get(f"{API}today/", **h["bm_plain"]).json()["cards"][0]
    assert card["role"] == "witness" and card["can_check_in"] and card["meeting_id"] is None
    assert _check_in(api_client, org, "bm_plain", mid).status_code == 200
    assert api_client.get(f"{API}{mid}/", **h["bm_plain"]).status_code == 200  # a member once attended
    # Taken off the list: no card any more.
    api_client.put(f"{API}settings/", {"witnesses": {str(branch.id): []}}, format="json", **h["bm_admin"])
    assert api_client.get(f"{API}today/", **h["bm_clerk"]).json()["cards"] == []


def test_follow_ups_carry_over_and_the_weekly_report(api_client, org, clock):
    """«التقرير الشامل الأسبوعي» (user decision 2026-12-22): the week's totals from
    the department reports, decisions and directives, follow-ups carried until
    done, «نسبة الإنجاز», the manager's notes and submission."""
    from apps.branch_meetings.models import MeetingAction, WeeklyReport
    h = org["h"]
    revenue, yes = _field("finance", "الإيرادات"), _field("training", "هل تمت الاختبارات؟")
    # Wednesday: finance reports, the manager writes two follow-ups and a directive.
    clock["now"] = at(9, 5)
    mid = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_fin", mid)
    _item(api_client, org, "bm_fin", mid, "finance", {revenue: "1000"})
    _item(api_client, org, "bm_fin", mid, "training", {yes: "yes"})
    api_client.post(f"{API}{mid}/approve/", {"department": "finance", "note": "خفضوا المصروفات"}, format="json", **h["bm_mgr"])
    assert api_client.post(f"{API}{mid}/add-action/", {"text": "x"}, format="json", **h["bm_fin"]).status_code == 403
    r = api_client.post(f"{API}{mid}/add-action/", {"text": "تحصيل متأخرات الدفعة", "department": "finance"},
                        format="json", **h["bm_mgr"])
    assert r.status_code == 200 and r.json()["can_add_action"]
    api_client.post(f"{API}{mid}/add-action/", {"text": "صيانة القاعة الثانية"}, format="json", **h["bm_mgr"])
    api_client.post(f"{API}{mid}/decisions/", {"text": "اجتماع أولياء الأمور الخميس"}, format="json", **h["bm_mgr"])
    a1 = MeetingAction.objects.get(department="finance")
    assert "متأخرات".encode() not in bytes(a1.body_enc)
    api_client.post(f"{API}{mid}/close/", {}, format="json", **h["bm_mgr"])
    # Thursday: the open follow-ups are carried into the new minutes.
    clock["now"] = at(9, 5, DAY + timedelta(days=1))
    mid2 = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_fin", mid2)
    d2 = api_client.get(f"{API}{mid2}/", **h["bm_fin"]).json()
    assert [a["carried"] for a in d2["actions"]] == [True, True]
    fin_action = next(a for a in d2["actions"] if a["department"] == "finance")
    general = next(a for a in d2["actions"] if not a["department"])
    assert fin_action["can_done"] and not general["can_done"]  # the finance head settles finance only
    assert api_client.post(f"{API}actions/{general['id']}/", {"status": "done"}, format="json", **h["bm_fin"]).status_code == 403
    assert api_client.post(f"{API}actions/{fin_action['id']}/", {"status": "dropped"}, format="json", **h["bm_fin"]).status_code == 403
    assert api_client.post(f"{API}actions/{fin_action['id']}/", {"status": "done"}, format="json", **h["bm_fin"]).status_code == 200
    assert api_client.post(f"{API}actions/{general['id']}/", {"status": "done"}, format="json", **h["bm_out"]).status_code == 403
    _item(api_client, org, "bm_fin", mid2, "finance", {revenue: "500"})
    api_client.post(f"{API}{mid2}/add-action/", {"text": "بند يُلغى"}, format="json", **h["bm_mgr"])
    dropped = MeetingAction.objects.get(meeting_id=mid2)
    assert api_client.post(f"{API}actions/{dropped.id}/", {"status": "dropped"}, format="json", **h["bm_mgr"]).status_code == 200
    api_client.post(f"{API}{mid2}/close/", {}, format="json", **h["bm_mgr"])
    # The weekly report (Saturday 19 → Friday 25).
    week = f"{API}weekly/?branch={org['branch'].id}&week={DAY.isoformat()}"
    assert api_client.get(week, **h["bm_out"]).status_code == 403
    assert api_client.get(week, **h["bm_plain"]).status_code == 403
    rep = api_client.get(week, **h["bm_exec"]).json()
    assert rep["week_start"] == "2026-12-19" and rep["deadline"] == "2026-12-26"
    fin = next(d for d in rep["departments"] if d["department"] == "finance")
    assert fin["days"] == 2 and fin["approved"] == 1
    assert next(f for f in fin["fields"] if f["label"] == "الإيرادات")["sum"] == 1500
    tr = next(d for d in rep["departments"] if d["department"] == "training")
    assert next(f for f in tr["fields"] if f["label"] == "هل تمت الاختبارات؟")["yes"] == 1
    assert rep["decisions"] == [{"date": "2026-12-23", "text": "اجتماع أولياء الأمور الخميس"}]
    assert rep["directives"][0]["text"] == "خفضوا المصروفات"
    assert (rep["actions_done"], rep["actions_total"], rep["achievement"]) == (1, 2, 50)
    assert [d["status"] for d in rep["days"]][:4] == ["off", "off", "off", "off"]  # before the branch was enabled
    assert rep["counts"]["working_days"] == 2 and rep["meetings_rate"] == 100
    assert not rep["can_edit"] and not rep["can_submit"]
    # The manager: notes, then submits (Thursday = the week's last working day).
    mine = api_client.get(week, **h["bm_mgr"]).json()
    assert mine["can_edit"] and mine["can_submit"]
    rid = mine["id"]
    assert api_client.put(f"{API}weekly/{rid}/", {"notes": "x"}, format="json", **h["bm_fin"]).status_code == 403
    api_client.put(f"{API}weekly/{rid}/", {"notes": "أسبوع جيد والتحصيل تحسن"}, format="json", **h["bm_mgr"])
    assert "التحصيل".encode() not in bytes(WeeklyReport.objects.get(id=rid).notes_enc)
    r = api_client.post(f"{API}weekly/{rid}/submit/", {}, format="json", **h["bm_mgr"])
    assert r.status_code == 200 and r.json()["submitted_at"] and not r.json()["late"] and r.json()["notes"].startswith("أسبوع")
    assert api_client.post(f"{API}weekly/{rid}/submit/", {}, format="json", **h["bm_mgr"]).status_code == 409
    told = set(Notification.objects.filter(kind="branch_weekly_submitted").values_list("user__username", flat=True))
    assert told == {"bm_exec", "bm_rm"}
    # Frozen: settling a follow-up afterwards does not move the submitted rate.
    api_client.post(f"{API}actions/{general['id']}/", {"status": "done"}, format="json", **h["bm_mgr"])
    assert api_client.get(f"{API}weekly/{rid}/", **h["bm_rm"]).json()["achievement"] == 50
    rows = api_client.get(f"{API}weekly/overview/?week=2026-12-23", **h["bm_rm"]).json()["rows"]
    assert len(rows) == 1 and rows[0]["achievement"] == 50 and rows[0]["submitted_at"] and rows[0]["report_id"] == rid
    assert api_client.get(f"{API}weekly/overview/?week=2026-12-23", **h["bm_fin"]).status_code == 403
    meta = str(list(AuditLog.objects.filter(action__startswith="branch_").values_list("metadata", flat=True)))
    assert "متأخرات" not in meta and "التحصيل تحسن" not in meta


def test_weekly_reminder_on_saturday_and_late(api_client, org, clock):
    services.sweep(now=at(10, 1))  # Wednesday missed
    from apps.branch_meetings import weekly
    sat = date(2026, 12, 26)
    assert weekly.sweep(now=at(8, 0, sat)) == 0  # before the window
    assert weekly.sweep(now=at(9, 1, sat)) == 1
    assert weekly.sweep(now=at(9, 2, sat)) == 0  # once
    assert list(Notification.objects.filter(kind="branch_weekly_due").values_list("user__username", flat=True)) == ["bm_mgr"]
    clock["now"] = at(9, 0, sat + timedelta(days=1))
    rep = api_client.get(f"{API}weekly/?branch={org['branch'].id}&week=2026-12-19", **org["h"]["bm_mgr"]).json()
    assert rep["late"] and rep["counts"]["missed"] == 1 and rep["achievement"] is None
    r = api_client.post(f"{API}weekly/{rep['id']}/submit/", {}, format="json", **org["h"]["bm_mgr"])
    assert r.status_code == 200 and r.json()["late"]


def test_task_order_from_a_follow_up(api_client, org, clock):
    """«إنشاء مهمة» from a follow-up item (user decision 2026-12-22, the minutes'
    «بعد الاعتماد يطلب المدير إنشاء مهمة للقسم المعني»): a regular order of
    «إنشاء مهمة» to the department head, with the item's text in its mail."""
    from apps.branch_meetings.models import MeetingAction
    from apps.task_orders.models import TaskOrder
    h = org["h"]
    mid = _start(api_client, org).json()["id"]
    api_client.post(f"{API}{mid}/add-action/", {"text": "تجهيز معمل الحاسب", "department": "training"},
                    format="json", **h["bm_mgr"])
    action = MeetingAction.objects.get()
    url = f"{API}actions/{action.id}/task-order/"
    body = {"assignee_id": str(org["fin"].id), "note": "قبل الخميس"}
    assert api_client.post(url, body, format="json", **h["bm_fin"]).status_code == 403
    assert api_client.post(url, body, format="json", **h["bm_exec"]).status_code == 403  # the branch manager only
    r = api_client.post(url, body, format="json", **h["bm_mgr"])
    assert r.status_code == 201, r.content
    assert api_client.post(url, body, format="json", **h["bm_mgr"]).status_code == 409
    order = TaskOrder.objects.get(id=r.json()["id"])
    assert order.source_id is None and order.meeting_action_id == action.id and order.assignee == org["fin"]
    assert Notification.objects.filter(user=org["fin"], kind="task_order_new", ref_id=order.id).exists()
    # The assignee reads it (title from the item), confirms it from «إنشاء مهمة».
    got = api_client.get(f"/api/v1/task-orders/{order.id}/", **h["bm_fin"]).json()
    assert "تجهيز معمل الحاسب" in got["title"] and got["meeting_id"] == mid and got["source_id"] is None
    assert api_client.get(f"/api/v1/task-orders/{order.id}/", **h["bm_mkt"]).status_code == 403
    a = next(x for x in api_client.get(f"{API}{mid}/", **h["bm_mkt"]).json()["actions"] if x["id"] == str(action.id))
    assert a["orders"][0]["assignee"]["id"] == str(org["fin"].id) and a["orders"][0]["status"] == "open"
    assert not a["can_order"]
    assert api_client.post(f"/api/v1/task-orders/{order.id}/created/", {}, format="json", **h["bm_fin"]).status_code == 200
    # Reassigning keeps it on the item.
    api_client.post(url, {"assignee_id": str(org["mkt"].id)}, format="json", **h["bm_mgr"])
    second = TaskOrder.objects.get(assignee=org["mkt"])
    r = api_client.post(f"/api/v1/task-orders/{second.id}/reassign/", {"assignee_id": str(org["adm"].id)},
                        format="json", **h["bm_mgr"])
    assert r.status_code in (200, 201), r.content
    assert TaskOrder.objects.get(assignee=org["adm"]).meeting_action_id == action.id
    # A settled item takes no new orders.
    api_client.post(f"{API}actions/{action.id}/", {"status": "done"}, format="json", **h["bm_mgr"])
    assert api_client.post(url, {"assignee_id": str(org["clerk"].id)}, format="json", **h["bm_mgr"]).status_code == 400


def test_switched_on_after_the_window_starts_next_day(api_client, org, clock, user_factory):
    """Switching a branch on at noon must not record today as «لم يُعقد»; the
    clean-up command undoes rows written that way before the fix."""
    from apps.branch_meetings.models import BranchSite

    other = org["branch"].institute.branches.exclude(id=org["branch"].id).first()
    clock["now"] = at(12, 0)
    r = api_client.put(f"{API}settings/", {"sites": {str(other.id): {"enabled": True, "latitude": SITE[0], "longitude": SITE[1]}}},
                       format="json", **org["h"]["bm_admin"])
    assert r.status_code == 200, r.content
    assert BranchSite.objects.get(branch=other).enabled_since == DAY + timedelta(days=1)
    mgr2 = make_employee(user_factory, "bm_mgr2", other)
    assign_role(mgr2, "branch_manager", institute=other.institute, branch=other)
    services.sweep(now=at(12, 1))
    assert not BranchMeeting.objects.filter(branch=other, date=DAY).exists()
    card = next(c for c in api_client.get(f"{API}today/", **org["h"]["bm_admin"]).json()["cards"] if c["branch"]["id"] == str(other.id))
    assert card["status"] == "not_started" and card["starts_on"] == (DAY + timedelta(days=1)).isoformat()


def test_fix_late_enable_misses(api_client, org, clock, user_factory):
    from apps.branch_meetings.models import BranchSite

    # The old behaviour: switched on today at noon, the next sweep wrote «لم يُعقد».
    site = BranchSite.objects.get(branch=org["branch"])
    services.sweep(now=at(9, 1))
    m = BranchMeeting.objects.create(branch=org["branch"], date=DAY, status="missed", closed_at=at(12, 1), closed_by_system=True)
    services.notify([org["mgr"].id], "branch_meeting_missed", ref_type=services.REF, ref_id=m.id)
    site.enabled_since = DAY
    site.save()
    call_command("fix_late_enable_misses")  # list only
    assert BranchMeeting.objects.filter(id=m.id).exists()
    call_command("fix_late_enable_misses", "--apply")
    assert not BranchMeeting.objects.filter(id=m.id).exists()
    assert not Notification.objects.filter(kind="branch_meeting_missed", ref_id=m.id).exists()
    site.refresh_from_db()
    assert site.enabled_since == DAY + timedelta(days=1)
    call_command("fix_late_enable_misses", "--apply")  # idempotent
    # A miss written on time (10:01) is a real one: untouched.
    nxt = DAY + timedelta(days=1)
    services.sweep(now=at(10, 1, nxt))
    real = BranchMeeting.objects.get(branch=org["branch"], date=nxt)
    call_command("fix_late_enable_misses", "--apply")
    assert BranchMeeting.objects.filter(id=real.id, status="missed").exists()


def _upload(api_client, h, name="كشف.txt", data=b"proof-bytes"):
    from django.core.files.uploadedfile import SimpleUploadedFile

    r = api_client.post("/api/v1/attachments/", {"file": SimpleUploadedFile(name, data, content_type="text/plain")},
                        format="multipart", **h)
    assert r.status_code == 201, r.content
    return r.json()["id"]


def test_files_on_a_report_box(api_client, org, clock):
    """«إرفاق ملف» beside any kind of box (user decision 2026-12-29): none /
    optional / required; up to five files a box, the writer's own uploads, sealed,
    and downloadable by the meeting's members only."""
    from apps.branch_meetings.models import MeetingItemFile
    from apps.branch_meetings.weekly import _totals
    from apps.correspondence.models import StoredFile

    h = org["h"]
    revenue, expenses, notes = _field("finance", "الإيرادات"), _field("finance", "المصروفات"), _field("finance", "ملاحظات مالية")
    # Shared boxes: the administrators only.
    assert api_client.patch(f"{API}fields/{revenue}/", {"attach": "required"}, format="json", **h["bm_fin"]).status_code == 403
    assert api_client.patch(f"{API}fields/{revenue}/", {"attach": "maybe"}, format="json", **h["bm_admin"]).status_code == 400
    r = api_client.patch(f"{API}fields/{revenue}/", {"attach": "required"}, format="json", **h["bm_admin"])
    assert r.status_code == 200 and r.json()["attach"] == "required"
    api_client.patch(f"{API}fields/{notes}/", {"attach": "optional"}, format="json", **h["bm_admin"])
    assert AuditLog.objects.filter(action="branch_meeting_field_changed", metadata__attach="required").exists()
    # A branch's own box with a file, by its manager.
    r = api_client.post(f"{API}fields/", {"department": "finance", "label": "صورة الإيصال", "kind": "text",
                                          "attach": "optional", "branch_id": str(org["branch"].id)},
                        format="json", **h["bm_mgr"])
    assert r.status_code == 201 and r.json()["attach"] == "optional"

    mid = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_fin", mid)

    def write(values, files=None):
        body = {"department": "finance", "values": values}
        if files is not None:
            body["files"] = files
        return api_client.post(f"{API}{mid}/item/", body, format="json", **h["bm_fin"])

    r = write({revenue: "1250"}, {})
    assert r.status_code == 400 and "ارفع ملف" in str(r.json()) and "الإيرادات" in str(r.json())
    f1, f2 = _upload(api_client, h["bm_fin"], "كشف الإيرادات.txt"), _upload(api_client, h["bm_fin"], "ملاحظة.txt")
    assert write({revenue: "1250"}, {expenses: [f1]}).status_code == 400  # «بدون ملف»
    other = _upload(api_client, h["bm_mkt"])
    assert write({revenue: "1250"}, {revenue: [other]}).status_code == 400  # someone else's upload
    assert write({revenue: "1250"}, {revenue: [f1], notes: [f1]}).status_code == 400  # one file in two boxes
    many = [_upload(api_client, h["bm_fin"]) for _ in range(6)]
    assert write({revenue: "1250"}, {revenue: many}).status_code == 400
    r = write({revenue: "1250"}, {revenue: [f1], notes: [f2]})
    assert r.status_code == 200, r.content
    fin = next(i for i in r.json()["items"] if i["department"] == "finance")
    box = {f["label"]: f for f in fin["fields"]}
    assert [x["name"] for x in box["الإيرادات"]["files"]] == ["كشف الإيرادات.txt"]
    assert box["الإيرادات"]["attach"] == "required" and box["المصروفات"]["files"] == []
    item = MeetingItem.objects.get(meeting_id=mid, department="finance")
    assert MeetingItemFile.objects.filter(item=item).count() == 2
    assert "الإيرادات".encode() not in bytes(StoredFile.objects.get(id=f1).meta_enc)
    assert AuditLog.objects.filter(action="branch_meeting_item", metadata__files=2).exists()
    # Members download it; others do not.
    for who, code in (("bm_mgr", 200), ("bm_exec", 200), ("bm_rm", 200), ("bm_out", 403), ("bm_plain", 403)):
        hh = h.get(who) or auth(api_client, who)
        assert api_client.get(f"/api/v1/attachments/{f1}/", **hh).status_code == code, who
    # An older app sends no `files`: the saved ones stay. Dropping one removes its row.
    assert write({revenue: "1300"}).status_code == 200
    assert MeetingItemFile.objects.filter(item=item).count() == 2
    assert write({revenue: "1300"}, {revenue: [f1]}).status_code == 200
    assert list(MeetingItemFile.objects.filter(item=item).values_list("file_id", flat=True)) == [item.files.get().file_id]
    assert api_client.get(f"/api/v1/attachments/{f2}/", **h["bm_mgr"]).status_code == 403
    # The month/weekly totals list the files by day.
    rows = _totals([(DAY, MeetingItem.objects.get(id=item.id))])
    rev = next(f for f in rows[0]["fields"] if f["label"] == "الإيرادات")
    assert [x["name"] for x in rev["files"]] == ["كشف الإيرادات.txt"] and rev["files"][0]["date"] == DAY.isoformat()


def test_nothing_new_on_a_report_box(api_client, org, clock):
    """«مفيش جديد» on a box (user decision 2026-12-29): a reason instead of a value
    (also for a required value or file), locked by the administrators on a box
    that must be written; counted apart from the written and the empty days."""
    from apps.branch_meetings.weekly import _totals

    h = org["h"]
    revenue, expenses, notes = _field("finance", "الإيرادات"), _field("finance", "المصروفات"), _field("finance", "ملاحظات مالية")
    ReportField.objects.filter(id=expenses).update(required=True, attach="required")
    assert api_client.patch(f"{API}fields/{revenue}/", {"allow_none": False}, format="json", **h["bm_fin"]).status_code == 403
    r = api_client.patch(f"{API}fields/{revenue}/", {"allow_none": False}, format="json", **h["bm_admin"])
    assert r.status_code == 200 and r.json()["allow_none"] is False
    assert AuditLog.objects.filter(action="branch_meeting_field_changed", metadata__allow_none=False).exists()
    mid = _start(api_client, org).json()["id"]
    _check_in(api_client, org, "bm_fin", mid)

    def write(values, none, files=None):
        return api_client.post(f"{API}{mid}/item/", {"department": "finance", "values": values, "none": none,
                                                      "files": files or {}}, format="json", **h["bm_fin"])

    r = write({}, {revenue: {"reason": "nothing"}})
    assert r.status_code == 400 and "مقفول" in str(r.json())
    assert write({revenue: "100"}, {expenses: {"reason": "whatever"}}).status_code == 400
    assert write({revenue: "100", expenses: "5"}, {expenses: {"reason": "nothing"}}).status_code == 400  # both
    # A required value and a required file: «مفيش جديد» with a reason is enough.
    r = write({revenue: "100"}, {expenses: {"reason": "postponed", "note": "اتأجل للأحد"},
                                 notes: {"reason": "nothing"}})
    assert r.status_code == 200, r.content
    fin = next(i for i in r.json()["items"] if i["department"] == "finance")
    box = {f["label"]: f for f in fin["fields"]}
    assert box["المصروفات"]["none"] == {"reason": "postponed", "note": "اتأجل للأحد"}
    assert box["الإيرادات"]["none"] is None and box["الإيرادات"]["allow_none"] is False
    item = MeetingItem.objects.get(meeting_id=mid, department="finance")
    assert "الأحد".encode() not in bytes(item.body_enc)
    assert AuditLog.objects.filter(action="branch_meeting_item", metadata__none=2).exists()
    # The whole report as «مفيش جديد» (every box that allows it) is a report.
    ReportField.objects.filter(id=revenue).update(allow_none=True)
    r = write({}, {revenue: {"reason": "nothing"}, expenses: {"reason": "nothing"}, notes: {"reason": "not_needed"}})
    assert r.status_code == 200, r.content
    # Totals: «مفيش جديد» days apart (by reason), empty days, and a run of five flagged.
    item = MeetingItem.objects.get(id=item.id)
    days = [(DAY + timedelta(days=i), item) for i in range(5)]
    rows = _totals(days)
    rev = next(f for f in rows[0]["fields"] if f["label"] == "الإيرادات")
    assert rev["none"] == 5 and rev["none_reasons"] == {"nothing": 5} and rev["count"] == 0 and rev["sum"] == 0
    assert rev["none_run"] == 5 and rev["none_flag"] is True
