"""«إنذار وخصم» على التعميم (user decision 2026-12-31): the publisher marks an
announcement «عدم الإقرار في المهلة يترتب عليه إنذار/خصم»; past the deadline
whoever did not acknowledge (not read, or read and not acknowledged) is marked
and warned, and the executive director decides for each: excused, notice,
warning or a deduction in days."""
from datetime import timedelta

import pytest
from django.utils import timezone

from apps.announcements import services
from apps.announcements.models import AnnouncementRecipient
from apps.audit.models import AuditLog
from apps.notifications.models import Notification

from .conftest import assign_role
from .correspondence_utils import make_employee
from .messaging_utils import auth
from .test_announcements import ANN_URL, ack, org, prepare, published  # noqa: F401  (org is a fixture)

pytestmark = pytest.mark.django_db


@pytest.fixture
def exe(user_factory, org):  # noqa: F811
    u = make_employee(user_factory, "a_exe", org["branch_a2"])
    assign_role(u, "executive")
    return u


def _rows(rep):
    return {r["user"]["username"]: r for r in rep["rows"]}


def test_penalty_marks_late_ones_and_the_executive_decides(api_client, org, exe):  # noqa: F811
    due = timezone.now() + timedelta(hours=1)
    # A penalty needs a deadline.
    assert prepare(api_client, org["h_pub"], "branch", org["branch_a"].id, ack_penalty=True).status_code == 400
    ann = published(api_client, org, ack_due_at=due.isoformat(), ack_penalty=True)
    assert ann["ack_penalty"] is True
    plain = published(api_client, org, ack_due_at=due.isoformat())
    # Before the deadline: e1 acknowledges, e2 only reads, e3 does nothing.
    assert ack(api_client, org["h_e1"], ann).status_code == 200
    assert api_client.post(f"{ANN_URL}{ann['id']}/read/", **org["h_e2"]).status_code == 204
    assert services.mark_overdue(now=due - timedelta(minutes=1)) == 0

    # Past it: e2 and e3 are marked and warned; the executives are told; once only.
    assert services.mark_overdue(now=due + timedelta(minutes=5)) == 2
    assert services.mark_overdue(now=due + timedelta(hours=2)) == 0
    for name in ("a_e2", "a_e3"):
        assert Notification.objects.filter(kind="announcement_ack_overdue", user__username=name, ref_id=ann["id"]).count() == 1
    assert not Notification.objects.filter(kind="announcement_ack_overdue", user__username="a_e1").exists()
    assert Notification.objects.filter(kind="announcement_ack_violations", user=exe, ref_id=ann["id"]).count() == 1
    # The announcement without the penalty marks nobody.
    assert not AnnouncementRecipient.objects.filter(announcement_id=plain["id"], overdue_at__isnull=False).exists()

    # A late acknowledgement keeps the mark.
    assert ack(api_client, org["h_e2"], ann).status_code == 200
    h_exe = auth(api_client, "a_exe")
    rep = api_client.get(f"{ANN_URL}{ann['id']}/compliance/", **h_exe).json()
    assert rep["penalty"] and rep["can_decide"] and rep["violations"] == 2 and rep["undecided"] == 2
    rows = _rows(rep)
    assert rows["a_e1"]["violation"] is None
    assert rows["a_e2"]["violation"]["state"] == "late_ack" and rows["a_e2"]["violation"]["state_label"] == "أقرّ متأخرًا"
    assert rows["a_e3"]["violation"]["state"] == "unread" and rows["a_e3"]["violation"]["state_label"] == "لم يطّلع"
    # The publisher tracks but does not decide.
    assert api_client.get(f"{ANN_URL}{ann['id']}/compliance/", **org["h_pub"]).json()["can_decide"] is False

    url = f"{ANN_URL}{ann['id']}/violations/"
    e2, e3, e1 = (str(org[k].id) for k in ("e2", "e3", "e1"))
    assert api_client.post(url, {"user_ids": [e3], "decision": "deduction", "days": 1}, format="json",
                           **org["h_pub"]).status_code == 403
    assert api_client.post(url, {"user_ids": [e3], "decision": "deduction", "days": 0}, format="json", **h_exe).status_code == 400
    assert api_client.post(url, {"user_ids": [e3], "decision": "fire"}, format="json", **h_exe).status_code == 400
    assert api_client.post(url, {"user_ids": [e1], "decision": "warning"}, format="json", **h_exe).status_code == 400
    r = api_client.post(url, {"user_ids": [e3], "decision": "deduction", "days": 2}, format="json", **h_exe)
    assert r.status_code == 200, r.content
    v = _rows(r.json())["a_e3"]["violation"]
    assert v["decision"] == "deduction" and v["decision_days"] == 2 and v["decision_label"] == "خصم"
    assert Notification.objects.filter(kind="announcement_ack_decision", user=org["e3"]).count() == 1
    # Several at once; «معذور» tells nobody.
    r = api_client.post(url, {"user_ids": [e2, e3], "decision": "excused"}, format="json", **h_exe).json()
    assert r["undecided"] == 0 and _rows(r)["a_e3"]["violation"]["decision_days"] is None
    assert not Notification.objects.filter(kind="announcement_ack_decision", user=org["e2"]).exists()
    # The executive cannot decide on an announcement without the penalty.
    assert api_client.post(f"{ANN_URL}{plain['id']}/violations/", {"user_ids": [e3], "decision": "warning"},
                           format="json", **h_exe).status_code == 403
    for a in AuditLog.objects.filter(action__startswith="announcement_ack"):
        assert set(a.metadata) <= {"count", "decision", "days"}


def test_monthly_violations_report(api_client, org, exe):  # noqa: F811
    """«تقرير مخالفات التعاميم» (2027-01-02): the month of the deadline; who, what was
    decided, how many days; the executive only; audited with counts."""
    from io import BytesIO

    from openpyxl import load_workbook

    due = timezone.now() + timedelta(hours=1)
    ann = published(api_client, org, ack_due_at=due.isoformat(), ack_penalty=True)
    assert ack(api_client, org["h_e1"], ann).status_code == 200
    services.mark_overdue(now=due + timedelta(minutes=5))
    h_exe = auth(api_client, "a_exe")
    api_client.post(f"{ANN_URL}{ann['id']}/violations/", {"user_ids": [str(org["e3"].id)], "decision": "deduction",
                                                          "days": 3}, format="json", **h_exe)
    month = timezone.localtime(due).strftime("%Y-%m")
    url = f"{ANN_URL}violations-report/?month={month}"

    assert api_client.get(f"{ANN_URL}targets/", **h_exe).json()["can_report_violations"] is True
    assert api_client.get(f"{ANN_URL}targets/", **org["h_pub"]).json()["can_report_violations"] is False
    assert api_client.get(url, **org["h_pub"]).status_code == 403
    assert api_client.get(f"{ANN_URL}violations-report/?month=2027-13", **h_exe).status_code == 400

    r = api_client.get(url, **h_exe)
    assert r.status_code == 200 and r["Content-Type"].startswith("application/vnd.openxmlformats")
    wb = load_workbook(BytesIO(r.content))
    summary = {row[1]: row for row in wb["ملخص الموظفين"].iter_rows(min_row=4, values_only=True)}
    assert set(summary) == {"a_e2", "a_e3"}  # e1 acknowledged in time
    assert summary["a_e3"][4] == 1 and summary["a_e3"][9] == 1 and summary["a_e3"][10] == 3
    assert summary["a_e2"][5] == 1  # not decided yet
    details = list(wb["التفاصيل"].iter_rows(min_row=4, values_only=True))
    e3 = next(d for d in details if d[5] == "a_e3")
    assert e3[0] == ann["reference_number"] and e3[8] == "لم يطّلع" and e3[9] == "خصم" and e3[10] == 3
    log = AuditLog.objects.get(action="announcement_violations_exported")
    assert log.metadata == {"month": month, "rows": 2}

    # Another month: nothing.
    other = api_client.get(f"{ANN_URL}violations-report/?month=2020-01", **h_exe)
    assert list(load_workbook(BytesIO(other.content))["ملخص الموظفين"].iter_rows(min_row=4, values_only=True)) == []
