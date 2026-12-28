"""«إنشاء مهمة» من محادثة أو طلب (user decision 2026-12-15): a manager orders
an employee to create a task in the separate tasks program. The employee
joins the conversation, confirms when done; 4 working hours later they are
reminded, after 8 the manager is told and decides."""
from datetime import datetime, timedelta

import pytest
from django.core.management import call_command
from django.utils import timezone

from apps.audit.models import AuditLog
from apps.correspondence.models import Correspondence
from apps.notifications.models import Notification
from apps.task_orders import services
from apps.task_orders.models import TaskOrder
from apps.task_orders.worktime import add_work_hours

from .conftest import assign_role
from .correspondence_utils import CORR_URL, _blob_root, make_employee, prepare_and_send, reply, upload  # noqa: F401
from .messaging_utils import auth

pytestmark = pytest.mark.django_db

API = "/api/v1/task-orders/"


@pytest.fixture
def org(api_client, user_factory, branch_a):
    """`to_ex` (executive) and `to_emp` write to each other; `to_creator` and
    `to_worker` are outside the conversation, `to_new` too."""
    users = {n: make_employee(user_factory, n, branch_a)
             for n in ("to_ex", "to_emp", "to_creator", "to_worker", "to_new")}
    assign_role(users["to_ex"], "executive")
    return {**users, "h": {n: auth(api_client, n) for n in users}}


def _mail(api_client, o, **kw):
    return prepare_and_send(api_client, o["h"]["to_emp"], [o["to_ex"]], subject="عطل التكييف", body="التكييف عطلان", **kw)


def _order(api_client, o, source_id, who="to_ex", assignee="to_creator", **extra):
    return api_client.post(API, {"source_id": source_id, "assignee_id": str(o[assignee].id), **extra},
                           format="json", **o["h"][who])


def _kinds(user):
    return list(Notification.objects.filter(user=user, kind__startswith="task_order").values_list("kind", flat=True))


def _at(day, hour, minute=0):  # 2026-12-14 is a Monday
    return timezone.make_aware(datetime(2026, 12, day, hour, minute))


@pytest.mark.parametrize("start,hours,end", [
    (_at(14, 10), 4, _at(14, 14)),
    (_at(14, 17), 4, _at(14, 21)),   # ends exactly at closing time
    (_at(14, 17), 8, _at(15, 13)),
    (_at(17, 18), 4, _at(19, 10)),   # Thursday evening → Saturday (Friday off)
    (_at(17, 18), 8, _at(19, 14)),
    (_at(18, 12), 4, _at(19, 13)),   # given on Friday
    (_at(14, 23), 4, _at(15, 13)),   # given at night
    (_at(14, 6), 4, _at(14, 13)),    # given before opening
])
def test_working_hours(start, hours, end):
    assert add_work_hours(start, hours, work_start=9, work_end=21, off_days=[4]) == end


def test_order_shares_the_conversation_and_is_confirmed(api_client, org):
    h = org["h"]
    fid = upload(api_client, h["to_emp"]).json()["id"]
    first = _mail(api_client, org, attachment_ids=[fid])
    second = reply(api_client, h["to_ex"], first["id"], body="تمام هنتصرف", send=True).json()

    assert api_client.get(f"{API}meta/", **h["to_ex"]).json()["can_order"]
    assert not api_client.get(f"{API}meta/", **h["to_emp"]).json()["can_order"]
    assert _order(api_client, org, first["id"], who="to_emp").status_code == 403

    r = _order(api_client, org, first["id"], performer_id=str(org["to_worker"].id), note="قبل الخميس")
    assert r.status_code == 201, r.content
    oid = r.json()["id"]
    assert r.json()["status"] == "open" and r.json()["title"] == "عطل التكييف" and not r.json()["can_decide"]

    # The creator reads every message of the conversation with its files, and the order's mail.
    for cid in (first["id"], second["id"]):
        assert api_client.get(f"{CORR_URL}{cid}/", **h["to_creator"]).status_code == 200
    assert api_client.get(f"/api/v1/attachments/{fid}/", **h["to_creator"]).status_code == 200
    mail = TaskOrder.objects.get(id=oid).correspondence
    body = api_client.get(f"{CORR_URL}{mail.id}/", **h["to_creator"]).json()["content"]["body"]
    assert org["to_worker"].shown_name in body and "قبل الخميس" in body
    assert _kinds(org["to_creator"]) == ["task_order_new"]
    assert not Notification.objects.filter(user=org["to_creator"], kind="new_correspondence").exists()

    # Who the task is for is only named: no access, no notification. Others in the
    # conversation see the order without its note; nobody else opens it.
    assert api_client.get(f"{CORR_URL}{first['id']}/", **h["to_worker"]).status_code == 403
    assert not _kinds(org["to_worker"])
    seen = api_client.get(f"{API}?conversation={first['id']}", **h["to_emp"]).json()
    assert [x["id"] for x in seen] == [oid] and not seen[0]["is_party"]
    assert "note" not in seen[0] and "late" not in seen[0] and "events" not in seen[0]
    assert api_client.get(f"{API}?conversation={first['id']}", **h["to_worker"]).status_code == 403
    for who in ("to_emp", "to_worker"):
        assert api_client.get(f"{API}{oid}/", **h[who]).status_code == 403
        assert api_client.get(f"{CORR_URL}{mail.id}/", **h[who]).status_code == 403

    # In the order's own mail, its two sides see it (the confirm button).
    own = api_client.get(f"{API}?conversation={mail.id}", **h["to_creator"]).json()
    assert [(x["id"], x["can_confirm"]) for x in own] == [(oid, True)]

    # Same employee twice on one conversation: refused, even from another message of it.
    assert _order(api_client, org, second["id"]).status_code == 409

    # Only the creator confirms, once.
    assert api_client.post(f"{API}{oid}/created/", **h["to_ex"]).status_code == 403
    assert mail.participants.get(user=org["to_creator"]).reply_dismissed_at is None
    done = api_client.post(f"{API}{oid}/created/", **h["to_creator"])
    assert done.status_code == 200 and done.json()["status"] == "created"
    assert mail.participants.get(user=org["to_creator"]).reply_dismissed_at is not None
    assert api_client.post(f"{API}{oid}/created/", **h["to_creator"]).status_code == 403
    assert _kinds(org["to_ex"]) == ["task_order_created"]
    assert services.sweep(timezone.now() + timedelta(days=30)) == {"reminded": 0, "late": 0}
    for row in AuditLog.objects.filter(target_type="task_order"):
        assert "الخميس" not in str(row.metadata) and "التكييف" not in str(row.metadata)
    for n in Notification.objects.filter(kind__startswith="task_order"):
        assert "التكييف" not in n.title_generic


def test_only_what_the_manager_reads_is_shared(api_client, org):
    """A message of the same thread the manager was left out of stays hidden."""
    h = org["h"]
    first = _mail(api_client, org, cc=[org["to_worker"]])
    hidden = reply(api_client, h["to_emp"], first["id"], to_user_ids=[str(org["to_worker"].id)], cc_user_ids=[], send=True)
    assert hidden.status_code == 201, hidden.content
    assert _order(api_client, org, first["id"]).status_code == 201
    assert api_client.get(f"{CORR_URL}{first['id']}/", **h["to_creator"]).status_code == 200
    assert api_client.get(f"{CORR_URL}{hidden.json()['id']}/", **h["to_creator"]).status_code == 403
    assert _order(api_client, org, hidden.json()["id"]).status_code == 403


@pytest.mark.parametrize("role,scope,ok", [
    ("regional_manager", "branch", True), ("branch_manager", "branch", True), ("sys_admin", "central", True),
    (None, None, False),
])
def test_who_may_order(api_client, org, user_factory, branch_a, role, scope, ok):
    """Each managing role — on conversations they are in, and no others."""
    user = make_employee(user_factory, "to_mgr", branch_a)
    if role:
        unit = {"institute": branch_a.institute, "branch": branch_a} if scope == "branch" else {}
        assign_role(user, role, **unit)
    org["to_mgr"], org["h"]["to_mgr"] = user, auth(api_client, "to_mgr")
    theirs = prepare_and_send(api_client, org["h"]["to_emp"], [user])
    assert _order(api_client, org, theirs["id"], who="to_mgr").status_code == (201 if ok else 403)
    assert _order(api_client, org, _mail(api_client, org)["id"], who="to_mgr").status_code == 403


def test_bad_orders(api_client, org):
    h = org["h"]
    mail = _mail(api_client, org)
    assert _order(api_client, org, mail["id"], assignee="to_ex").status_code == 400  # oneself
    org["to_new"].is_active = False
    org["to_new"].save(update_fields=["is_active"])
    assert _order(api_client, org, mail["id"], assignee="to_new").status_code == 400
    assert _order(api_client, org, mail["id"], approval_id=mail["id"]).status_code == 400
    draft = prepare_and_send(api_client, h["to_ex"], [org["to_emp"]], send=False)
    assert _order(api_client, org, draft["id"]).status_code == 400
    assert not TaskOrder.objects.exists()


def test_late_then_decisions_then_another_employee(api_client, org):
    h = org["h"]
    mail = _mail(api_client, org)
    oid = _order(api_client, org, mail["id"], note="بسرعة").json()["id"]
    order = TaskOrder.objects.get(id=oid)
    cfg = services.config()
    assert (cfg.remind_hours, cfg.escalate_hours, cfg.work_start, cfg.work_end, cfg.off_days) == (4, 8, 9, 21, [4])
    for at, hours in ((order.remind_at, 4), (order.escalate_at, 8)):
        assert abs(at - services._after(order.created_at, hours, cfg)) < timedelta(seconds=5)

    second = timedelta(seconds=1)
    assert services.sweep(order.remind_at - second) == {"reminded": 0, "late": 0}
    assert services.sweep(order.remind_at + second) == {"reminded": 1, "late": 0}
    assert services.sweep(order.remind_at + second) == {"reminded": 0, "late": 0}
    assert _kinds(org["to_creator"]).count("task_order_due") == 1 and not _kinds(org["to_ex"])
    url = f"{API}{oid}/decide/"
    assert api_client.post(url, {"decision": "warning"}, format="json", **h["to_ex"]).status_code == 403  # not late yet
    assert services.sweep(order.escalate_at + second) == {"reminded": 0, "late": 1}
    assert services.sweep(order.escalate_at + second) == {"reminded": 0, "late": 0}
    assert _kinds(org["to_ex"]) == ["task_order_late"]

    late = api_client.get(f"{API}{oid}/", **h["to_ex"]).json()
    assert late["late"] and late["can_decide"] and late["events"][-1]["kind"] == "late"
    assert [x["id"] for x in api_client.get(f"{API}?status=late", **h["to_ex"]).json()] == [oid]
    assert api_client.post(url, {"decision": "warning"}, format="json", **h["to_creator"]).status_code == 403
    assert api_client.post(url, {"decision": "deduction"}, format="json", **h["to_ex"]).status_code == 400
    assert api_client.post(url, {"decision": "deduction", "amount": 31}, format="json", **h["to_ex"]).status_code == 400
    d = api_client.post(url, {"decision": "deduction", "amount": 2, "note": "تأخير"}, format="json", **h["to_ex"])
    assert d.status_code == 200 and d.json()["status"] == "open"
    theirs = api_client.get(f"{API}{oid}/", **h["to_creator"]).json()["events"][-1]
    assert (theirs["decision"], theirs["amount"], theirs["note"]) == ("deduction", 2, "تأخير")

    # More time: a new limit in working hours, then late again.
    ext = api_client.post(url, {"decision": "extension", "amount": 3}, format="json", **h["to_ex"]).json()
    assert not ext["late"] and not ext["can_decide"]
    order.refresh_from_db()
    assert services.sweep(order.escalate_at - second) == {"reminded": 0, "late": 0}
    assert services.sweep(order.escalate_at + second) == {"reminded": 0, "late": 1}

    # Another employee: a new order with the same note; nothing of the old one reaches them.
    assert _order(api_client, org, mail["id"], assignee="to_creator").status_code == 409
    move = f"{API}{oid}/reassign/"
    assert api_client.post(move, {"assignee_id": str(org["to_creator"].id)}, format="json", **h["to_ex"]).status_code == 400
    new = api_client.post(move, {"assignee_id": str(org["to_new"].id)}, format="json", **h["to_ex"]).json()
    assert new["id"] != oid and new["assignee"]["id"] == str(org["to_new"].id) and new["note"] == "بسرعة"
    got = api_client.get(f"{API}{new['id']}/", **h["to_new"]).json()
    assert [e["kind"] for e in got["events"]] == ["ordered"] and got["can_confirm"]
    assert api_client.get(f"{API}{oid}/", **h["to_new"]).status_code == 403
    assert api_client.get(f"{API}{oid}/", **h["to_creator"]).json()["status"] == "replaced"
    assert api_client.post(f"{API}{oid}/created/", **h["to_creator"]).status_code == 403
    assert [x["id"] for x in api_client.get(f"{API}?conversation={mail['id']}", **h["to_emp"]).json()] == [new["id"]]


def test_down_past_both_limits_tells_only_the_manager(api_client, org):
    oid = _order(api_client, org, _mail(api_client, org)["id"]).json()["id"]
    TaskOrder.objects.filter(id=oid).update(
        remind_at=timezone.now() - timedelta(hours=9), escalate_at=timezone.now() - timedelta(hours=5))
    call_command("send_user_reminders")
    assert _kinds(org["to_creator"]) == ["task_order_new"] and _kinds(org["to_ex"]) == ["task_order_late"]


def test_settings(api_client, org, user_factory, branch_a):
    admin = make_employee(user_factory, "to_admin", branch_a)
    assign_role(admin, "sys_admin")
    h = auth(api_client, "to_admin")
    url = f"{API}settings/"
    assert api_client.get(url, **org["h"]["to_emp"]).status_code == 403
    assert api_client.put(url, {"remind_hours": 1}, format="json", **org["h"]["to_emp"]).status_code == 403
    assert api_client.get(url, **h).json() == {
        "remind_hours": 4, "escalate_hours": 8, "work_start": 9, "work_end": 21, "off_days": [4]}
    for bad in ({"remind_hours": 8}, {"work_start": 21}, {"off_days": [0, 1, 2, 3, 4, 5, 6]}, {"off_days": [7]}):
        assert api_client.put(url, bad, format="json", **h).status_code == 400
    ok = api_client.put(url, {"remind_hours": 2, "escalate_hours": 6, "off_days": [5, 4]}, format="json", **h).json()
    assert ok["remind_hours"] == 2 and ok["escalate_hours"] == 6 and ok["off_days"] == [4, 5]


def test_order_on_a_request(api_client, org, branch_a):
    """From a request's page: the link goes back to the request, and the
    creator can open it."""
    from apps.approvals.services import create_request

    mail = _mail(api_client, org)
    corr = Correspondence.objects.get(id=mail["id"])
    req = create_request(requester=org["to_emp"], correspondence=corr,
                         steps=[{"approver_ids": [str(org["to_ex"].id)], "type": "any"}])
    r = _order(api_client, org, mail["id"], approval_id=str(req.id))
    assert r.status_code == 201, r.content
    assert r.json()["approval_id"] == str(req.id)
    assert api_client.get(f"/api/v1/approvals/{req.id}/", **org["h"]["to_creator"]).status_code == 200


def test_the_manager_may_keep_the_task_for_himself(api_client, org):
    """«المهمة لي أنا»: the one who orders is the one the task is for."""
    first = _mail(api_client, org)
    r = _order(api_client, org, first["id"], performer_id=str(org["to_ex"].id))
    assert r.status_code == 201, r.content
    assert r.json()["performer"]["id"] == str(org["to_ex"].id)
    mail = TaskOrder.objects.get(id=r.json()["id"]).correspondence
    body = api_client.get(f"{CORR_URL}{mail.id}/", **org["h"]["to_creator"]).json()["content"]["body"]
    assert org["to_ex"].shown_name in body


def test_discussion_between_the_two_sides_only(api_client, org):
    """«النقاش» (user decision 2026-12-28): inside the order only, between whoever gave
    it and whoever must create the task — not the performer, not the conversation.
    An «استفسار» waits for the other side's answer; the limits keep running."""
    h = org["h"]
    first = _mail(api_client, org)
    oid = _order(api_client, org, first["id"], performer_id=str(org["to_worker"].id)).json()["id"]
    order = TaskOrder.objects.get(id=oid)
    due = order.escalate_at
    say = lambda who, **body: api_client.post(f"{API}{oid}/comment/", body, format="json", **h[who])  # noqa: E731

    r = say("to_creator", text="هل المهمة باسمي أم باسم المنفذ؟", question=True)
    assert r.status_code == 200, r.content
    assert r.json()["question_waiting"] == "other" and r.json()["can_comment"]
    assert "task_order_question" in _kinds(org["to_ex"])
    mine = api_client.get(f"{API}{oid}/", **h["to_ex"]).json()
    assert mine["question_waiting"] == "me" and mine["comments"] == 1
    assert [e["note"] for e in mine["events"] if e["kind"] == "question"] == ["هل المهمة باسمي أم باسم المنفذ؟"]
    assert next(o for o in api_client.get(API, **h["to_ex"]).json() if o["id"] == oid)["question_waiting"] == "me"

    # Nobody else: the performer, the employee who wrote the mail, an outsider.
    for who in ("to_worker", "to_emp", "to_new"):
        assert say(who, text="تدخل").status_code == 403
        assert api_client.get(f"{API}{oid}/", **h[who]).status_code == 403
    assert say("to_ex", text="   ").status_code == 400

    r = say("to_ex", text="باسم المنفذ، وأنت تنشئها.")
    assert r.status_code == 200 and r.json()["question_waiting"] is None
    assert "task_order_comment" in _kinds(org["to_creator"])
    order.refresh_from_db()
    assert order.escalate_at == due and order.status == "open"  # the limits keep running

    # Sealed; nothing readable in notifications or audit.
    ev = order.events.filter(kind="comment").get()
    assert "المنفذ".encode() not in bytes(ev.note_enc)
    assert not Notification.objects.filter(kind__startswith="task_order_", title_generic__contains="المنفذ").exists()
    assert list(AuditLog.objects.filter(action="task_order_comment").values_list("metadata", flat=True)) == [
        {"question": True, "files": 0}, {"question": False, "files": 0}]

    # Still open after «تم إنشاء المهمة».
    assert api_client.post(f"{API}{oid}/created/", {}, format="json", **h["to_creator"]).status_code == 200
    assert say("to_creator", text="رقم المهمة على البرنامج 12").status_code == 200
    assert say("to_ex", text="تمام، متابع").status_code == 200

    # Moved to another employee: the old order is closed to messages.
    other = _order(api_client, org, first["id"], assignee="to_worker").json()["id"]
    api_client.post(f"{API}{other}/reassign/", {"assignee_id": str(org["to_new"].id)}, format="json", **h["to_ex"])
    r = api_client.post(f"{API}{other}/comment/", {"text": "؟"}, format="json", **h["to_worker"])
    assert r.status_code == 403


def test_discussion_files_for_the_two_sides_only(api_client, org):
    """A discussion message may carry files (user decision 2026-12-28): sealed like
    every attachment, downloaded by the order's two sides only."""
    from django.core.files.uploadedfile import SimpleUploadedFile

    from apps.correspondence.models import StoredFile

    h = org["h"]
    first = _mail(api_client, org)
    oid = _order(api_client, org, first["id"], performer_id=str(org["to_worker"].id)).json()["id"]
    url = f"{API}{oid}/comment/"
    # A file alone is a message; several from the web, one from the app (`file`).
    r = api_client.post(url, {"files": [SimpleUploadedFile("صورة الشاشة.png", b"\x89PNG data", content_type="image/png"),
                                        SimpleUploadedFile("المتطلبات.pdf", b"%PDF-1.4 x", content_type="application/pdf")]},
                        format="multipart", **h["to_creator"])
    assert r.status_code == 200, r.content
    msg = next(e for e in r.json()["events"] if e["kind"] == "comment")
    assert msg["note"] == "" and sorted(f["name"] for f in msg["files"]) == ["المتطلبات.pdf", "صورة الشاشة.png"]
    r = api_client.post(url, {"text": "ده المطلوب؟", "question": "true",
                              "file": SimpleUploadedFile("نموذج.docx", b"PK data", content_type="application/msword")},
                        format="multipart", **h["to_ex"])
    assert r.status_code == 200, r.content
    q = next(e for e in r.json()["events"] if e["kind"] == "question")
    assert q["note"] == "ده المطلوب؟" and [f["name"] for f in q["files"]] == ["نموذج.docx"]
    assert r.json()["question_waiting"] == "other"
    # Downloads: the two sides; not the performer, the mail's writer or an outsider.
    fid = msg["files"][0]["id"]
    for who in ("to_creator", "to_ex"):
        assert api_client.get(f"/api/v1/attachments/{fid}/", **h[who]).status_code == 200, who
    for who in ("to_worker", "to_emp", "to_new"):
        assert api_client.get(f"/api/v1/attachments/{fid}/", **h[who]).status_code == 403, who
    # Sealed name and content; too many files, or nothing at all, refused.
    stored = StoredFile.objects.get(id=fid)
    assert "المتطلبات".encode() not in bytes(stored.meta_enc) and "الشاشة".encode() not in bytes(stored.meta_enc)
    six = [SimpleUploadedFile(f"{i}.txt", b"x") for i in range(6)]
    assert api_client.post(url, {"files": six}, format="multipart", **h["to_ex"]).status_code == 400
    assert api_client.post(url, {"text": ""}, format="multipart", **h["to_ex"]).status_code == 400
    assert list(AuditLog.objects.filter(action="task_order_comment").values_list("metadata", flat=True)) == [
        {"question": False, "files": 2}, {"question": True, "files": 1}]
