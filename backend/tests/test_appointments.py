"""Appointments with a manager (user decision 2026-12-03): receiving hours,
free times only, held while waiting, confirm / decline / propose by the host or
the office manager, a meeting reminder on confirmation, expiry."""
from datetime import timedelta

import pytest
from django.utils import timezone

from apps.appointments import services
from apps.appointments.models import Appointment
from apps.notifications.models import Notification
from apps.reminders.models import Reminder, ReminderTarget

from .correspondence_utils import make_employee
from .messaging_utils import auth

pytestmark = pytest.mark.django_db
URL = "/api/v1/appointments/"
ALL_DAY = {str(d): [["00:00", "23:30"]] for d in range(7)}


@pytest.fixture
def people(api_client, user_factory, branch_a):
    names = ("ap_boss", "ap_office", "ap_a", "ap_b", "ap_out")
    users = {n: make_employee(user_factory, n, branch_a) for n in names}
    h = {n: auth(api_client, n) for n in names}
    r = api_client.put(f"{URL}settings/", {"enabled": True, "slot_minutes": 30, "hours": ALL_DAY,
                                           "kinds": ["meeting", "visit"], "delegate_id": str(users["ap_office"].id)},
                       format="json", **h["ap_boss"])
    assert r.status_code == 200, r.content
    return {"u": users, "h": h}


def _slots(api_client, people, who="ap_a", **params):
    boss = people["u"]["ap_boss"]
    r = api_client.get(f"{URL}hosts/{boss.id}/slots/", params, **people["h"][who])
    assert r.status_code == 200, r.content
    return [s for d in r.json()["days"] for s in d["slots"]]


def _ask(api_client, people, start, who="ap_a", kind="visit", subject="مناقشة خطة التدريب"):
    return api_client.post(URL, {"host_id": str(people["u"]["ap_boss"].id), "kind": kind, "subject": subject,
                                 "start_at": start}, format="json", **people["h"][who])


def test_request_holds_the_time_and_only_participants_read_it(api_client, people):
    h, u = people["h"], people["u"]
    hosts = api_client.get(f"{URL}hosts/", **h["ap_a"]).json()
    assert [x["user"]["id"] for x in hosts] == [str(u["ap_boss"].id)]
    slots = _slots(api_client, people)
    start = slots[3]
    r = _ask(api_client, people, start)
    assert r.status_code == 201, r.content
    appt = r.json()
    assert appt["status"] == "pending" and appt["role"] == "requester"
    row = Appointment.objects.get(id=appt["id"])
    assert "التدريب".encode() not in bytes(row.content_enc)
    # the time is taken for everyone else — and they never learn by whom
    assert start not in _slots(api_client, people, "ap_b")
    taken = _ask(api_client, people, start, who="ap_b")
    assert taken.status_code == 400 and "غير متاح" in str(taken.json())
    # host and office manager are told (fixed title, no subject); nobody else
    for n in ("ap_boss", "ap_office"):
        note = Notification.objects.get(user=u[n], kind="appointment_requested")
        assert "التدريب" not in note.title_generic
    assert not Notification.objects.filter(user=u["ap_out"]).exists()
    assert api_client.get(f"{URL}{appt['id']}/", **h["ap_out"]).status_code == 403
    assert api_client.get(f"{URL}{appt['id']}/", **h["ap_office"]).json()["subject"] == "مناقشة خطة التدريب"
    incoming = api_client.get(f"{URL}?box=incoming&state=open", **h["ap_office"]).json()
    assert [x["id"] for x in incoming] == [appt["id"]] and incoming[0]["can_confirm"]
    assert api_client.get(f"{URL}?box=incoming&state=open", **h["ap_out"]).json() == []
    # the requester cannot answer their own request
    assert api_client.post(f"{URL}{appt['id']}/confirm/", **h["ap_a"]).status_code == 403


def test_confirm_makes_a_meeting_reminder_for_both(api_client, people):
    h, u = people["h"], people["u"]
    start = _slots(api_client, people)[5]
    appt = _ask(api_client, people, start).json()
    r = api_client.post(f"{URL}{appt['id']}/confirm/", **h["ap_office"])
    assert r.status_code == 200 and r.json()["status"] == "confirmed"
    row = Appointment.objects.get(id=appt["id"])
    rem = row.reminder
    assert rem.kind == "meeting" and rem.at == row.start_at and rem.alerts == [1440, 60]
    assert set(ReminderTarget.objects.filter(reminder=rem).values_list("user_id", flat=True)) == {u["ap_boss"].id, u["ap_a"].id}
    assert Notification.objects.filter(user=u["ap_a"], kind="appointment_confirmed").exists()
    assert Notification.objects.filter(user=u["ap_boss"], kind="appointment_confirmed").exists()
    assert not Notification.objects.filter(kind="reminder_assigned").exists()
    # the requester cancels: the reminder goes too, and the host side is told
    assert api_client.post(f"{URL}{appt['id']}/cancel/", **h["ap_a"]).json()["status"] == "cancelled"
    assert Reminder.objects.get(id=rem.id).cancelled_at is not None
    assert Notification.objects.filter(user=u["ap_boss"], kind="appointment_cancelled").exists()
    assert start in _slots(api_client, people, "ap_b")


def test_propose_then_accept_moves_it(api_client, people):
    h = people["h"]
    slots = _slots(api_client, people)
    appt = _ask(api_client, people, slots[2]).json()
    other = slots[8]
    r = api_client.post(f"{URL}{appt['id']}/propose/", {"start_at": other}, format="json", **h["ap_boss"])
    assert r.status_code == 200 and r.json()["status"] == "proposed"
    assert r.json()["proposed_start_at"] == other
    # both the original and the proposed time are held while it waits
    left = _slots(api_client, people, "ap_b")
    assert slots[2] not in left and other not in left
    mine = api_client.get(f"{URL}{appt['id']}/", **h["ap_a"]).json()
    assert mine["can_respond_proposal"]
    done = api_client.post(f"{URL}{appt['id']}/accept/", **h["ap_a"]).json()
    assert done["status"] == "confirmed" and done["start_at"] == other
    left = _slots(api_client, people, "ap_b")
    assert slots[2] in left and other not in left


def test_decline_and_refused_proposal(api_client, people):
    h, u = people["h"], people["u"]
    slots = _slots(api_client, people)
    a1 = _ask(api_client, people, slots[1]).json()
    assert api_client.post(f"{URL}{a1['id']}/decline/", **h["ap_boss"]).json()["status"] == "declined"
    assert Notification.objects.filter(user=u["ap_a"], kind="appointment_declined").exists()
    assert slots[1] in _slots(api_client, people, "ap_b")
    a2 = _ask(api_client, people, slots[4]).json()
    api_client.post(f"{URL}{a2['id']}/propose/", {"start_at": slots[6]}, format="json", **h["ap_office"])
    assert api_client.post(f"{URL}{a2['id']}/reject/", **h["ap_a"]).json()["status"] == "cancelled"
    assert Notification.objects.filter(user=u["ap_office"], kind="appointment_proposal_rejected").exists()


def test_hours_blocks_meetings_and_kinds_limit_what_is_free(api_client, people):
    h, u = people["h"], people["u"]
    # enabling needs hours and kinds
    r = api_client.put(f"{URL}settings/", {"enabled": True, "hours": {}, "kinds": []}, format="json", **h["ap_a"])
    assert r.status_code == 400
    # a kind the host does not accept
    assert _ask(api_client, people, _slots(api_client, people)[0], kind="interview").status_code == 400
    # the host's own meeting (from reminders) takes its time — shown to nobody
    target = _slots(api_client, people)[10]
    from django.utils.dateparse import parse_datetime
    from apps.reminders import services as reminders
    reminders.create(u["ap_boss"], {"kind": "meeting", "title": "مجلس الإدارة", "at": parse_datetime(target)},
                     user_ids=[], include_me=True)
    assert target not in _slots(api_client, people)
    # a closed day has no times at all
    day = timezone.localdate() + timedelta(days=3)
    api_client.post(f"{URL}settings/blocks/", {"start_date": day.isoformat(), "end_date": day.isoformat(),
                                                "note": "سفر"}, format="json", **h["ap_boss"])
    r = api_client.get(f"{URL}hosts/{u['ap_boss'].id}/slots/", {"from": day.isoformat(), "days": 1}, **h["ap_a"])
    assert r.json()["days"] == []
    # turned off: nobody can ask
    api_client.put(f"{URL}settings/", {"enabled": False}, format="json", **h["ap_boss"])
    assert api_client.get(f"{URL}hosts/", **h["ap_a"]).json() == []


def test_unanswered_request_expires(api_client, people):
    u = people["u"]
    start = _slots(api_client, people)[0]
    appt = _ask(api_client, people, start).json()
    row = Appointment.objects.get(id=appt["id"])
    assert services.expire_due(now=row.start_at - timedelta(minutes=1)) == 0
    assert services.expire_due(now=row.start_at) == 1
    assert Appointment.objects.get(id=appt["id"]).status == "expired"
    assert Notification.objects.filter(user=u["ap_a"], kind="appointment_expired").exists()
