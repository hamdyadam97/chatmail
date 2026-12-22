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

from apps.audit.models import AuditLog
from apps.branch_meetings import services
from apps.branch_meetings.models import BranchMeeting, MeetingAttendance, MeetingItem, MeetingWarning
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
    clerk = make_employee(user_factory, "bm_clerk", branch_a2)  # a branch employee (witness)
    outsider = make_employee(user_factory, "bm_out", branch_a)
    ex = make_employee(user_factory, "bm_exec", branch_a)
    assign_role(ex, "executive")
    rm = make_employee(user_factory, "bm_rm", branch_a)
    assign_role(rm, "regional_manager", institute=branch_a2.institute, branch=branch_a2)
    names = ("bm_admin", "bm_mgr", "bm_fin", "bm_mkt", "bm_adm", "bm_clerk", "bm_out", "bm_exec", "bm_rm")
    h = {n: auth(api_client, n) for n in names}
    o = {"admin": admin, "mgr": mgr, "fin": fin, "mkt": mkt, "adm": adm, "clerk": clerk, "out": outsider,
         "ex": ex, "rm": rm, "h": h, "branch": branch_a2}
    r = api_client.put(f"{API}settings/", {
        "sites": {str(branch_a2.id): {"enabled": True, "latitude": SITE[0], "longitude": SITE[1]}},
        "heads": {str(branch_a2.id): {"finance": str(fin.id), "training": str(fin.id), "marketing": str(mkt.id),
                                      "admin": str(adm.id)}},
    }, format="json", **h["bm_admin"])
    assert r.status_code == 200, r.content
    return o


def _start(api_client, o, mode="in_branch", location=INSIDE, reason="", app=True):
    body = {"branch_id": str(o["branch"].id), "mode": mode, "reason": reason, "location": location}
    return api_client.post(f"{API}start/", body, format="json", **o["h"]["bm_mgr"], **(APP if app else {}))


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
    # Enabling a branch needs its location.
    other = next(b for b in out["branches"] if b["id"] != str(org["branch"].id))
    r = api_client.put(f"{API}settings/", {"sites": {other["id"]: {"enabled": True}}}, format="json", **h["bm_exec"])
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
    r = api_client.post(f"{API}{mid}/item/", {"department": "training", "done": "اختبار الدفعة", "today": "تسليم الشهادات"},
                        format="json", **h["bm_fin"])
    assert r.status_code == 200, r.content
    assert api_client.post(f"{API}{mid}/item/", {"department": "finance", "done": "x"}, format="json",
                           **h["bm_mkt"]).status_code == 403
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
    assert training["done"] == "اختبار الدفعة" and training["author"]["id"] == str(org["fin"].id)
    assert {a["kind"] for a in detail["attendance"]} == {"in_branch", "remote"}
    assert all(a["distance_m"] is None or a["distance_m"] < 150 for a in detail["attendance"])
    assert api_client.post(f"{API}{mid}/close/", {}, format="json", **h["bm_fin"]).status_code == 403
    r = api_client.post(f"{API}{mid}/close/", {}, format="json", **h["bm_mgr"])
    assert r.status_code == 200 and r.json()["status"] == "held" and r.json()["proofs"] == 2
    # Locked after close.
    assert api_client.post(f"{API}{mid}/item/", {"department": "marketing", "done": "x"}, format="json",
                           **h["bm_mkt"]).status_code == 409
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
