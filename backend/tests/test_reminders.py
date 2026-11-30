"""Reminders (user decision 2026-11-30): meetings, tasks and plain reminders,
for oneself or anyone; sealed content; fixed-title notifications only."""
from datetime import timedelta

import pytest
from django.core.management import call_command
from django.utils import timezone

from apps.notifications.models import Notification
from apps.reminders import services
from apps.reminders.models import Reminder, ReminderTarget

from .correspondence_utils import make_employee
from .messaging_utils import auth

pytestmark = pytest.mark.django_db
URL = "/api/v1/reminders/"


@pytest.fixture
def people(api_client, user_factory, branch_a):
    boss = make_employee(user_factory, "rm_boss", branch_a)
    a = make_employee(user_factory, "rm_a", branch_a)
    b = make_employee(user_factory, "rm_b", branch_a)
    out = make_employee(user_factory, "rm_out", branch_a)
    return {"boss": boss, "a": a, "b": b, "out": out,
            "h": {n: auth(api_client, n) for n in ("rm_boss", "rm_a", "rm_b", "rm_out")}}


def _create(api_client, h, **body):
    r = api_client.post(URL, body, format="json", **h)
    assert r.status_code == 201, r.content
    return r.json()


def test_meeting_reaches_attendees_before_it_and_content_stays_sealed(api_client, people):
    h = people["h"]
    start = timezone.now() + timedelta(days=2)
    m = _create(api_client, h["rm_boss"], kind="meeting", title="اجتماع الميزانية", details="القاعة 3",
                at=start.isoformat(), alerts=[1440, 60], user_ids=[str(people["a"].id), str(people["b"].id)],
                include_me=True)
    assert {p["user"]["id"] for p in m["people"]} == {str(people[k].id) for k in ("boss", "a", "b")}
    row = Reminder.objects.get(id=m["id"])
    assert "الميزانية".encode() not in bytes(row.content_enc)
    # the attendees are told it was set (fixed title, no content); the creator is not
    for k in ("a", "b"):
        n = Notification.objects.get(user=people[k], kind="reminder_assigned")
        assert "الميزانية" not in n.title_generic
    assert not Notification.objects.filter(user=people["boss"], kind="reminder_assigned").exists()
    # only participants read it
    assert api_client.get(f"{URL}{m['id']}/", **h["rm_a"]).json()["details"] == "القاعة 3"
    assert api_client.get(f"{URL}{m['id']}/", **h["rm_out"]).status_code == 403
    assert m["id"] in [x["id"] for x in api_client.get(f"{URL}?box=upcoming", **h["rm_b"]).json()]
    assert api_client.get(f"{URL}?box=upcoming", **h["rm_out"]).json() == []

    # the job: a day before, an hour before, then nothing more
    t1 = start - timedelta(days=1)
    assert services.send_due(now=t1 - timedelta(minutes=1)) == 0
    assert services.send_due(now=t1) == 3
    assert services.send_due(now=t1 + timedelta(minutes=1)) == 0
    assert services.send_due(now=start - timedelta(minutes=60)) == 3
    assert services.send_due(now=start + timedelta(hours=5)) == 0
    assert Notification.objects.filter(kind="reminder_meeting").count() == 6
    assert set(ReminderTarget.objects.filter(reminder_id=m["id"]).values_list("next_at", flat=True)) == {None}


def test_task_asks_again_after_its_due_time_until_done(api_client, people):
    h = people["h"]
    due = timezone.now() + timedelta(hours=3)
    t = _create(api_client, h["rm_boss"], kind="task", title="تقرير الربع", at=due.isoformat(),
                alerts=[120], repeat_minutes=60, user_ids=[str(people["a"].id)], include_me=False)
    assert [p["user"]["id"] for p in t["people"]] == [str(people["a"].id)]  # not for the creator
    services.send_due(now=due - timedelta(minutes=120))
    assert Notification.objects.filter(user=people["a"], kind="reminder_task").count() == 1
    services.send_due(now=due)  # due: «هل أنجزتها؟»
    services.send_due(now=due + timedelta(hours=1))
    services.send_due(now=due + timedelta(hours=1, minutes=30))  # between repeats: nothing
    assert Notification.objects.filter(user=people["a"], kind="reminder_task_overdue").count() == 2
    # «تمّت»: stops, and the one who set it is told
    done = api_client.post(f"{URL}{t['id']}/done/", {"done": True}, format="json", **h["rm_a"])
    assert done.status_code == 200 and done.json()["mine"]["done_at"]
    assert Notification.objects.filter(user=people["boss"], kind="reminder_done").count() == 1
    services.send_due(now=due + timedelta(hours=5))
    assert Notification.objects.filter(user=people["a"], kind="reminder_task_overdue").count() == 2
    status = api_client.get(f"{URL}{t['id']}/", **h["rm_boss"]).json()
    assert status["people"][0]["done_at"] and status["mine"] is None
    # someone else cannot tick it for them
    assert api_client.post(f"{URL}{t['id']}/done/", {"done": True}, format="json", **h["rm_out"]).status_code == 403


def test_plain_reminder_for_oneself_repeats_daily_and_cancel_stops_it(api_client, people):
    h = people["h"]
    at = timezone.now() + timedelta(minutes=30)
    n = _create(api_client, h["rm_a"], kind="note", title="دواء", at=at.isoformat(), recurrence="daily")
    assert [p["user"]["id"] for p in n["people"]] == [str(people["a"].id)]
    assert services.send_due(now=at) == 1
    assert services.send_due(now=at + timedelta(days=1)) == 1
    # only who set it cancels it
    assert api_client.post(f"{URL}{n['id']}/cancel/", **h["rm_b"]).status_code == 403
    assert api_client.post(f"{URL}{n['id']}/cancel/", **h["rm_a"]).json()["cancelled_at"]
    assert services.send_due(now=at + timedelta(days=2)) == 0
    assert n["id"] not in [x["id"] for x in api_client.get(f"{URL}?box=upcoming", **h["rm_a"]).json()]


def test_validation_and_the_every_minute_command(api_client, people):
    h = people["h"]
    soon = (timezone.now() + timedelta(hours=1)).isoformat()
    bad = lambda **b: api_client.post(URL, {"kind": "task", "title": "x", "at": soon, **b}, format="json", **h["rm_a"])
    assert bad(title="").status_code == 400
    assert bad(repeat_minutes=7).status_code == 400
    assert bad(alerts=[99999]).status_code == 400
    assert bad(include_me=False).status_code == 400  # for nobody
    assert bad(user_ids=["00000000-0000-0000-0000-000000000000"]).status_code == 400
    _create(api_client, h["rm_a"], kind="note", title="الآن", at=(timezone.now() - timedelta(seconds=5)).isoformat())
    # created after its time: nothing pending (the time has passed)
    call_command("send_user_reminders")
    assert Notification.objects.filter(kind="reminder_note").count() == 0
