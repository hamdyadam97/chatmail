"""Announcements: audience resolution + publish permission, sealed content,
acknowledgements, compliance/reminders, withdrawal and privacy gates."""
import uuid
from datetime import timedelta

import pytest
from django.core.management import call_command
from django.utils import timezone

from apps.announcements.models import Announcement, AnnouncementRecipient
from apps.messaging.models import Message
from apps.notifications.models import Notification

from .conftest import assign_role
from .correspondence_utils import make_employee
from .messaging_utils import CONV_URL, auth, post_message

pytestmark = pytest.mark.django_db

ANN_URL = "/api/v1/announcements/"


@pytest.fixture
def org(api_client, user_factory, branch_a, branch_a2, branch_b, department_a):
    pub = make_employee(user_factory, "a_pub", branch_a)
    assign_role(pub, "branch_manager", institute=branch_a.institute, branch=branch_a)
    e1 = make_employee(user_factory, "a_e1", branch_a)
    e2 = make_employee(user_factory, "a_e2", branch_a)
    e3 = make_employee(user_factory, "a_e3", department_a)  # department inside branch_a
    other = make_employee(user_factory, "a_other", branch_a2)
    foreign = make_employee(user_factory, "a_foreign", branch_b)
    return {
        "pub": pub, "e1": e1, "e2": e2, "e3": e3, "other": other, "foreign": foreign,
        "branch_a": branch_a, "branch_a2": branch_a2, "department_a": department_a,
        "h_pub": auth(api_client, "a_pub"), "h_e1": auth(api_client, "a_e1"),
        "h_e2": auth(api_client, "a_e2"), "h_other": auth(api_client, "a_other"),
    }


def prepare(client, headers, target_type, target_id=None, user_ids=(), **extra):
    """Publish (one call): audience + sealed {title, body}."""
    body = {
        "target_type": target_type,
        "target_id": str(target_id) if target_id else None,
        "user_ids": [str(u) for u in user_ids],
        "client_ref": str(uuid.uuid4()),
        "title": "تعميم الدوام",
        "body": "يبدأ الدوام الساعة الثامنة",
        **extra,
    }
    return client.post(ANN_URL, body, format="json", **headers)


def published(client, org, **extra):
    resp = prepare(client, org["h_pub"], "branch", org["branch_a"].id, **extra)
    assert resp.status_code == 201, resp.content
    return resp.json()


def ack(client, headers, ann):
    return client.post(f"{ANN_URL}{ann['id']}/ack/", **headers)


# --- audience + permission ---------------------------------------------------------

def test_branch_audience_includes_department_members_and_excludes_publisher(api_client, org):
    resp = prepare(api_client, org["h_pub"], "branch", org["branch_a"].id)
    assert resp.status_code == 201, resp.content
    ann = Announcement.objects.get(id=resp.json()["id"])
    users = set(ann.recipients.values_list("user__username", flat=True))
    assert users == {"a_e1", "a_e2", "a_e3"}
    assert ann.thread.type == "announcement"
    assert ann.thread.active_members().count() == 4  # + publisher


@pytest.mark.parametrize("case", ["no-role", "other-branch", "all-needs-central", "foreign-user"])
def test_publish_permission_is_scoped(api_client, org, case):
    if case == "no-role":
        resp = prepare(api_client, org["h_e1"], "branch", org["branch_a"].id)
    elif case == "other-branch":
        resp = prepare(api_client, org["h_pub"], "branch", org["branch_a2"].id)
    elif case == "all-needs-central":
        resp = prepare(api_client, org["h_pub"], "all")
    else:
        resp = prepare(api_client, org["h_pub"], "users", user_ids=[org["e1"].id, org["foreign"].id])
    assert resp.status_code == 403, resp.content


def test_central_executive_publishes_to_all_institutes(api_client, user_factory, org):
    exe = make_employee(user_factory, "a_exe", org["branch_a"])
    assign_role(exe, "executive")  # central
    resp = prepare(api_client, auth(api_client, "a_exe"), "all")
    assert resp.status_code == 201, resp.content
    users = set(Announcement.objects.get(id=resp.json()["id"]).recipients.values_list("user__username", flat=True))
    assert {"a_e1", "a_other", "a_foreign"} <= users


def test_named_users_and_department_targets(api_client, org):
    resp = prepare(api_client, org["h_pub"], "users", user_ids=[org["e1"].id])
    assert resp.status_code == 201
    dept = prepare(api_client, org["h_pub"], "department", org["department_a"].id).json()
    assert set(Announcement.objects.get(id=dept["id"]).recipients.values_list("user__username", flat=True)) == {"a_e3"}


def test_audience_cap(api_client, org, settings):
    settings.ANNOUNCEMENT_MAX_RECIPIENTS = 2
    assert prepare(api_client, org["h_pub"], "branch", org["branch_a"].id).status_code == 400


# --- publish ---------------------------------------------------------------------------

def test_published_with_reference_sealed_and_notified(api_client, org):
    ann = published(api_client, org)
    assert ann["reference_number"] == f"AHL-TAM-{timezone.localtime().year}-00001"
    assert ann["status"] == "published" and ann["content_hash"]
    assert ann["content"] == {"title": "تعميم الدوام", "body": "يبدأ الدوام الساعة الثامنة"}
    stored = bytes(Message.objects.get(conversation_id=Announcement.objects.get(id=ann["id"]).thread_id).content_enc)
    assert "الدوام".encode() not in stored
    assert Notification.objects.filter(kind="announcement", ref_id=ann["id"]).count() == 3
    seen = api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_e1"]).json()
    assert seen["content"]["title"] == "تعميم الدوام"


def test_title_required_and_thread_closed_to_chat(api_client, org):
    assert prepare(api_client, org["h_pub"], "branch", org["branch_a"].id, title="").status_code == 400
    ann = published(api_client, org)
    thread_id = str(Announcement.objects.get(id=ann["id"]).thread_id)
    assert post_message(api_client, org["h_pub"], thread_id, "خارج المسار").status_code == 403
    assert api_client.post(f"{CONV_URL}{thread_id}/members/", {"user_ids": [str(org["other"].id)]},
                           format="json", **org["h_pub"]).status_code == 403


# --- recipients: receipt, read, ack -----------------------------------------------------

def test_receipt_read_and_ack(api_client, org):
    ann = published(api_client, org)
    detail = api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_e1"]).json()
    assert detail["mine"]["delivered_at"] is not None and detail["mine"]["read_at"] is None
    assert api_client.post(f"{ANN_URL}{ann['id']}/read/", **org["h_e1"]).status_code == 204
    ok = ack(api_client, org["h_e1"], ann)
    assert ok.status_code == 200, ok.content
    row = AnnouncementRecipient.objects.get(announcement_id=ann["id"], user=org["e1"])
    assert row.acknowledged_at and bytes(row.ack_content_hash) == bytes(
        Announcement.objects.get(id=ann["id"]).content_hash)
    assert ack(api_client, org["h_e1"], ann).status_code == 200  # idempotent
    assert ack(api_client, org["h_other"], ann).status_code == 403


def test_pending_ack_box(api_client, org):
    ann = published(api_client, org)
    box = api_client.get(f"{ANN_URL}?box=received&pending_ack=1", **org["h_e2"]).json()
    assert [i["id"] for i in box["results"]] == [ann["id"]]


# --- privacy -------------------------------------------------------------------------------

@pytest.mark.parametrize("who", ["other-branch-manager", "sys_admin"])
def test_non_recipients_cannot_open(api_client, user_factory, org, who):
    ann = published(api_client, org)
    boss = make_employee(user_factory, "a_boss", org["branch_a2"])
    if who == "sys_admin":
        assign_role(boss, "sys_admin")
    else:
        assign_role(boss, "branch_manager", branch=org["branch_a2"])
    h = auth(api_client, "a_boss")
    for path in ("", "audience/"):
        assert api_client.get(f"{ANN_URL}{ann['id']}/{path}", **h).status_code == 403
    # Who read it (metadata, never the content): the admin follows every
    # announcement (user decision 2026-11-08); another branch's manager does not.
    compliance = api_client.get(f"{ANN_URL}{ann['id']}/compliance/", **h)
    if who == "sys_admin":
        assert compliance.status_code == 200 and "title" not in compliance.content.decode() and "body" not in compliance.json()
    else:
        assert compliance.status_code == 403
    thread_id = Announcement.objects.get(id=ann["id"]).thread_id
    assert api_client.get(f"{CONV_URL}{thread_id}/messages/", **h).status_code == 403


def test_audience_is_disclosed_to_recipients(api_client, org):
    ann = published(api_client, org)
    aud = api_client.get(f"{ANN_URL}{ann['id']}/audience/", **org["h_e2"]).json()
    assert {u["username"] for u in aud["recipients"]} == {"a_e1", "a_e2", "a_e3"}
    assert aud["publisher"]["username"] == "a_pub"


# --- compliance + reminders --------------------------------------------------------------------

def test_compliance_visible_to_publisher_and_trackers_only(api_client, user_factory, org):
    ann = published(api_client, org)
    api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_e1"])  # delivered
    rep = api_client.get(f"{ANN_URL}{ann['id']}/compliance/", **org["h_pub"]).json()
    assert (rep["total"], rep["delivered"], rep["acknowledged"]) == (3, 1, 0)
    # each row names the employee's branch (department members: their branch too)
    assert {r["user"]["branch"] for r in rep["rows"]} == {org["branch_a"].name}
    assert {r["user"]["institute"] for r in rep["rows"]} == {org["branch_a"].institute.name}
    audience = api_client.get(f"{ANN_URL}{ann['id']}/audience/", **org["h_e1"]).json()
    assert {r["branch"] for r in audience["recipients"]} == {org["branch_a"].name}
    assert api_client.get(f"{ANN_URL}{ann['id']}/compliance/", **org["h_e1"]).status_code == 403
    head = make_employee(user_factory, "a_head", org["branch_a"])
    assign_role(head, "dept_head", branch=org["branch_a"])  # holds announcements.track_ack
    h_head = auth(api_client, "a_head")
    assert api_client.get(f"{ANN_URL}{ann['id']}/compliance/", **h_head).status_code == 200
    # tracking metadata never opens content
    assert api_client.get(f"{ANN_URL}{ann['id']}/", **h_head).status_code == 403


def test_manual_reminder_targets_unacknowledged_with_cooldown(api_client, org):
    ann = published(api_client, org)
    ack(api_client, org["h_e1"], ann)
    resp = api_client.post(f"{ANN_URL}{ann['id']}/remind/", **org["h_pub"])
    assert resp.json() == {"reminded": 2}
    reminded = set(Notification.objects.filter(kind="announcement_reminder").values_list("user__username", flat=True))
    assert reminded == {"a_e2", "a_e3"}
    assert api_client.post(f"{ANN_URL}{ann['id']}/remind/", **org["h_pub"]).status_code == 409


def test_scheduled_reminders_near_deadline(api_client, org):
    due = (timezone.now() + timedelta(hours=6)).isoformat()
    published(api_client, org, ack_due_at=due)
    call_command("send_announcement_reminders")
    assert Notification.objects.filter(kind="announcement_reminder").count() == 3
    call_command("send_announcement_reminders")  # once per 24 h
    assert Notification.objects.filter(kind="announcement_reminder").count() == 3


def test_withdraw_hides_content_and_blocks_new_acks(api_client, org):
    ann = published(api_client, org)
    assert api_client.post(f"{ANN_URL}{ann['id']}/withdraw/", **org["h_e1"]).status_code == 403
    assert api_client.post(f"{ANN_URL}{ann['id']}/withdraw/", **org["h_pub"]).json()["status"] == "withdrawn"
    assert ack(api_client, org["h_e1"], ann).status_code == 409
    assert api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_e1"]).json()["content"] is None
    assert api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_pub"]).json()["content"]["title"] == "تعميم الدوام"


def test_audience_preview_matches_publish_and_permission(api_client, org):
    url = f"{ANN_URL}audience-preview/"
    body = {"target_type": "branch", "target_id": str(org["branch_a"].id)}
    r = api_client.post(url, body, format="json", **org["h_pub"])
    assert r.status_code == 200, r.content
    assert {u["username"] for u in r.json()["recipients"]} == {"a_e1", "a_e2", "a_e3"}
    assert not Announcement.objects.exists()  # nothing created
    assert api_client.post(url, body, format="json", **org["h_e1"]).status_code == 403


# --- the five roles: who announces where (user decision 2026-11-08) -----------------------

def test_publish_targets_follow_the_role(api_client, user_factory, org, branch_b):
    t = api_client.get(f"{ANN_URL}targets/", **org["h_pub"]).json()  # branch manager of branch_a
    assert not t["all"] and t["institutes"] == [] and [b["id"] for b in t["branches"]] == [str(org["branch_a"].id)]
    assert api_client.get(f"{ANN_URL}targets/", **org["h_e1"]).json() == {"all": False, "institutes": [], "branches": [], "can_track": False,
                                                                          "can_report_violations": False}
    exe = make_employee(user_factory, "a_exec", org["branch_a"])
    assign_role(exe, "executive")
    t = api_client.get(f"{ANN_URL}targets/", **auth(api_client, "a_exec")).json()
    assert t["all"] and str(branch_b.id) in {b["id"] for b in t["branches"]}
    # the executive announces to everyone; a branch manager cannot
    assert prepare(api_client, auth(api_client, "a_exec"), "all").status_code == 201
    assert prepare(api_client, org["h_pub"], "all").status_code == 403
    assert prepare(api_client, org["h_pub"], "branch", org["branch_a2"].id).status_code == 403


def test_regional_manager_announces_to_their_branches_together(api_client, user_factory, org, branch_b):
    rm = make_employee(user_factory, "a_regional", org["branch_a"])
    for b in (org["branch_a"], branch_b):
        assign_role(rm, "regional_manager", institute=b.institute, branch=b)
    h = auth(api_client, "a_regional")
    t = api_client.get(f"{ANN_URL}targets/", **h).json()
    assert {b["id"] for b in t["branches"]} == {str(org["branch_a"].id), str(branch_b.id)} and not t["all"]

    resp = prepare(api_client, h, "branches", branch_ids=[str(org["branch_a"].id), str(branch_b.id)])
    assert resp.status_code == 201, resp.content
    ann = Announcement.objects.get(id=resp.json()["id"])
    assert set(ann.recipients.values_list("user__username", flat=True)) == {
        "a_pub", "a_e1", "a_e2", "a_e3", "a_foreign"}  # not a_other (branch_a2)
    assert resp.json()["target"]["type"] == "branches" and org["branch_a"].name in resp.json()["target"]["name"]
    assert api_client.get(f"{ANN_URL}{ann.id}/compliance/", **h).status_code == 200
    # a branch outside their region spoils the whole request
    assert prepare(api_client, h, "branches",
                   branch_ids=[str(org["branch_a"].id), str(org["branch_a2"].id)]).status_code == 403
    assert prepare(api_client, h, "branches", branch_ids=[]).status_code == 400
    # one of their branches alone is fine too
    assert prepare(api_client, h, "branch", branch_b.id).status_code == 201


def test_tracking_box_lists_scope_with_counts_but_no_content(api_client, user_factory, org):
    """«متابعة التعاميم»: the admin sees every announcement with read/ack
    counts — never the title or body of one they did not receive."""
    ann = published(api_client, org)
    api_client.post(f"{ANN_URL}{ann['id']}/read/", **org["h_e1"])
    ack(api_client, org["h_e1"], ann)
    admin = make_employee(user_factory, "a_admin", org["branch_a2"])
    assign_role(admin, "sys_admin")
    h = auth(api_client, "a_admin")
    assert api_client.get(f"{ANN_URL}targets/", **h).json()["can_track"] is True
    box = api_client.get(f"{ANN_URL}?box=tracking", **h)
    assert box.status_code == 200
    [row] = box.json()["results"]
    assert row["id"] == ann["id"] and row["reference_number"] == ann["reference_number"]
    assert row["content"] is None and row["content_hash"] is None and row["can_track"] is True
    assert row["counts"] == {"recipients": 3, "read": 1, "acknowledged": 1}
    assert "تعميم الدوام" not in box.content.decode() and "الثامنة" not in box.content.decode()
    # the publisher sees their own with the content; an employee has no tab and an empty box
    own = api_client.get(f"{ANN_URL}?box=tracking", **org["h_pub"]).json()["results"]
    assert own == [] or own[0]["content"]["title"] == "تعميم الدوام"
    assert api_client.get(f"{ANN_URL}targets/", **org["h_e2"]).json()["can_track"] is False
    assert api_client.get(f"{ANN_URL}?box=tracking", **org["h_e2"]).json()["results"] == []
    # another branch's manager does not track branch_a's announcement
    boss = make_employee(user_factory, "a_boss2", org["branch_a2"])
    assign_role(boss, "branch_manager", branch=org["branch_a2"])
    assert api_client.get(f"{ANN_URL}?box=tracking", **auth(api_client, "a_boss2")).json()["results"] == []


# --- employees who joined after publishing ----------------------------------------------

def test_late_joiners_receive_a_published_announcement(api_client, user_factory, org):
    ann = published(api_client, org)
    late = make_employee(user_factory, "a_late", org["branch_a"])  # joins after publishing
    make_employee(user_factory, "a_late_foreign", org["branch_a2"])  # outside the target
    h_late = auth(api_client, "a_late")
    url = f"{ANN_URL}{ann['id']}/new-members/"
    assert api_client.get(f"{ANN_URL}{ann['id']}/", **h_late).status_code == 403

    # a tracker without the publish right sees nothing to add and cannot add
    from apps.authorization.models import Permission, Role, RolePermission

    role = Role.objects.create(code="t_track_only", name_ar="متابعة فقط")
    RolePermission.objects.create(role=role, permission=Permission.objects.get(code="announcements.track_ack"))
    head = make_employee(user_factory, "a_head2", org["branch_a"])  # also a late joiner
    assign_role(head, "t_track_only", institute=org["branch_a"].institute, branch=org["branch_a"])
    h_head = auth(api_client, "a_head2")
    assert api_client.get(url, **h_head).json() == {"can_add": False, "users": []}
    assert api_client.post(url, **h_head).status_code == 403
    # recipients cannot even look
    assert api_client.get(url, **org["h_e1"]).status_code == 403

    got = api_client.get(url, **org["h_pub"]).json()
    assert got["can_add"] is True
    assert {u["username"] for u in got["users"]} == {"a_late", "a_head2"}
    assert api_client.post(url, **org["h_pub"]).json() == {"added": 2}
    assert api_client.post(url, **org["h_pub"]).json() == {"added": 0}  # idempotent

    row = AnnouncementRecipient.objects.get(announcement_id=ann["id"], user=late)
    assert row.acknowledged_at is None
    assert Notification.objects.filter(user=late, kind="announcement").exists()
    opened = api_client.get(f"{ANN_URL}{ann['id']}/", **h_late)
    assert opened.status_code == 200 and opened.json()["content"]["title"] == "تعميم الدوام"
    assert ack(api_client, h_late, ann).status_code == 200


def test_joining_a_unit_delivers_its_published_announcements_automatically(api_client, user_factory, org):
    """User decision 2026-11-29: no «إرساله لهم» needed — a new account, a
    transfer in, or a return from the archive brings the announcements the
    employee is entitled to (branch → its branch; all → everyone)."""
    from apps.accounts.models import User

    branch_ann = published(api_client, org)  # branch_a
    exe = make_employee(user_factory, "a_exe3", org["branch_a2"])
    assign_role(exe, "executive")
    all_ann = prepare(api_client, auth(api_client, "a_exe3"), "all").json()
    other_ann = prepare(api_client, org["h_pub"], "users", user_ids=[org["e1"].id]).json()  # named: never extended
    admin = make_employee(user_factory, "a_sys2", org["branch_a2"])
    assign_role(admin, "sys_admin")
    h_admin = auth(api_client, "a_sys2")

    def got(user):
        return set(str(i) for i in AnnouncementRecipient.objects.filter(user=user).values_list("announcement_id", flat=True))

    # 1) a new account in branch_a: the branch one and the «all» one
    r = api_client.post("/api/v1/users/", {
        "username": "a_newhire", "first_name": "جديد", "last_name": "س", "phone": "",
        "membership": {"institute_id": str(org["branch_a"].institute_id), "branch_id": str(org["branch_a"].id)},
    }, format="json", **h_admin)
    assert r.status_code == 201, r.content
    hire = User.objects.get(username="a_newhire")
    assert got(hire) >= {branch_ann["id"], all_ann["id"]} and other_ann["id"] not in got(hire)
    assert Notification.objects.filter(user=hire, kind="announcement").count() >= 2

    # 2) transferred from branch_a2 into branch_a: gets the branch one now
    other = org["other"]
    assert branch_ann["id"] not in got(other)
    moved = api_client.post(f"/api/v1/users/{other.id}/transfer/", {
        "institute": str(org["branch_a"].institute_id), "branch": str(org["branch_a"].id)}, format="json", **h_admin)
    assert moved.status_code == 201, moved.content
    assert branch_ann["id"] in got(other)
    assert api_client.get(f"{ANN_URL}{branch_ann['id']}/", **org["h_other"]).status_code == 200

    # 3) archived before publishing, back later: receives it on return
    late = make_employee(user_factory, "a_returner", org["branch_a"])
    User.objects.filter(id=late.id).update(is_active=False)
    later = published(api_client, org)
    assert later["id"] not in got(late)
    back = api_client.patch(f"/api/v1/users/{late.id}/", {"is_active": True}, format="json", **h_admin)
    assert back.status_code == 200, back.content
    assert later["id"] in got(late)
    # nothing left for «إرساله لهم», and the publisher's report counts them
    assert api_client.get(f"{ANN_URL}{branch_ann['id']}/new-members/", **org["h_pub"]).json()["users"] == []

    # 4) the deploy catch-up: someone who joined before this was automatic
    before = make_employee(user_factory, "a_before", org["branch_a"])  # factory: no hook ran
    assert branch_ann["id"] not in got(before)
    call_command("deliver_announcements_to_members")
    assert {branch_ann["id"], all_ann["id"]} <= got(before)
    call_command("deliver_announcements_to_members")  # idempotent
    assert AnnouncementRecipient.objects.filter(user=before, announcement_id=branch_ann["id"]).count() == 1


def test_central_admin_adds_late_joiners_to_an_all_announcement(api_client, user_factory, org):
    exe = make_employee(user_factory, "a_exe2", org["branch_a"])
    assign_role(exe, "executive")
    resp = prepare(api_client, auth(api_client, "a_exe2"), "all")
    ann = resp.json()
    make_employee(user_factory, "a_new", org["branch_a2"])
    admin = make_employee(user_factory, "a_sys", org["branch_a"])
    assign_role(admin, "sys_admin")
    h_admin = auth(api_client, "a_sys")
    url = f"{ANN_URL}{ann['id']}/new-members/"
    names = {u["username"] for u in api_client.get(url, **h_admin).json()["users"]}
    assert names == {"a_new", "a_sys"}
    assert api_client.post(url, **h_admin).json() == {"added": 2}
    # withdrawn announcements are never extended
    api_client.post(f"{ANN_URL}{ann['id']}/withdraw/", **auth(api_client, "a_exe2"))
    make_employee(user_factory, "a_newer", org["branch_a"])
    assert api_client.get(url, **h_admin).json()["can_add"] is False


def test_deleted_and_archived_recipients_do_not_count(api_client, org):
    """«موظف محذوف» and archived employees stay on the announcement but leave
    the totals, percentages and reminders (they can never acknowledge)."""
    from django.utils import timezone as tz

    ann = published(api_client, org)
    ack(api_client, org["h_e1"], ann)
    org["e2"].is_active = False  # archived
    org["e2"].save(update_fields=["is_active"])
    org["e3"].purged_at = tz.now()  # deleted
    org["e3"].save(update_fields=["purged_at"])
    rep = api_client.get(f"{ANN_URL}{ann['id']}/compliance/", **org["h_pub"]).json()
    assert (rep["total"], rep["acknowledged"]) == (1, 1)
    assert {r["user"]["username"] for r in rep["rows"]} == {"a_e1"}
    assert api_client.get(f"{ANN_URL}{ann['id']}/", **org["h_pub"]).json()["recipient_count"] == 1
    assert api_client.post(f"{ANN_URL}{ann['id']}/remind/", **org["h_pub"]).json() == {"reminded": 0}
