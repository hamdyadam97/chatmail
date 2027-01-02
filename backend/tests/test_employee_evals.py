"""«تقييم الموظفين» — a department head evaluates the branch's employees, the branch
manager its heads; a head's evaluation goes to the branch manager, then the
regional manager, then the executive; whoever it waits on returns it with a reason; after the final approval the executive or the evaluator
sends it to the employee as a PDF in a correspondence. Sealed throughout."""
import pytest

from apps.audit.models import AuditLog
from apps.branch_meetings.models import EmployeeEvaluation
from apps.correspondence.models import CorrespondenceParticipant
from apps.notifications.models import Notification

from .test_branch_meetings import API, clock, org  # noqa: F401 — the shared fixtures

pytestmark = pytest.mark.django_db

EV = f"{API}employee-evals/"
FULL = {"attendance": 90, "quality": 80, "delivery": 85, "teamwork": 95, "conduct": 100}


def _page(api_client, o, who, month="2026-12"):
    r = api_client.get(EV, {"branch": str(o["branch"].id), "month": month}, **o["h"][who])
    assert r.status_code == 200, r.content
    return r.json()["page"]


def _save(api_client, o, who, employee, scores=FULL, notes="ملتزم ومتعاون جدًا", submit=False, month="2026-12"):
    return api_client.post(EV, {"branch": str(o["branch"].id), "month": month, "employee": str(employee.id),
                                "scores": scores, "notes": notes, "submit": submit}, format="json", **o["h"][who])


def _act(api_client, o, who, eid, action, **extra):
    return api_client.post(f"{EV}{eid}/", {"action": action, **extra}, format="json", **o["h"][who])


def _clerk(o):
    from apps.accounts.models import User

    return User.objects.get(username="bm_clerk")


def test_who_evaluates_whom(api_client, org, clock):
    h = org["h"]
    for who in ("bm_mgr", "bm_fin", "bm_rm", "bm_exec", "bm_admin"):
        assert api_client.get(f"{API}meta/", **h[who]).json()["can_employee_evals"], who
    for who in ("bm_clerk", "bm_out"):
        assert not api_client.get(f"{API}meta/", **h[who]).json()["can_employee_evals"], who
        assert api_client.get(EV, {"branch": str(org["branch"].id)}, **h[who]).status_code == 403
    # A head: the branch's employees, not its manager, its heads or themself.
    names = {r["employee"]["username"] for r in _page(api_client, org, "bm_fin")["mine"]}
    assert names == {"bm_clerk", "bm_plain"}
    # The manager: the department heads.
    mgr = {r["employee"]["username"]: r["kind"] for r in _page(api_client, org, "bm_mgr")["mine"]}
    assert mgr == {"bm_fin": "head", "bm_mkt": "head", "bm_adm": "head"}
    # Up the ladder (2027-01-02): the regional manager the branch manager, the executive the regional manager.
    rm = {r["employee"]["username"]: r["kind"] for r in _page(api_client, org, "bm_rm")["mine"]}
    assert rm == {"bm_mgr": "manager"}
    ex = {r["employee"]["username"]: r["kind"] for r in _page(api_client, org, "bm_exec")["mine"]}
    assert ex == {"bm_rm": "regional"}
    assert _save(api_client, org, "bm_fin", org["mgr"]).status_code == 403
    assert _save(api_client, org, "bm_fin", org["mkt"]).status_code == 403
    assert _save(api_client, org, "bm_mgr", _clerk(org)).status_code == 403
    assert _save(api_client, org, "bm_rm", _clerk(org)).status_code == 403
    # One evaluation per employee a month: the first head holds it.
    assert _save(api_client, org, "bm_fin", _clerk(org), submit=False).status_code == 200
    assert _save(api_client, org, "bm_mkt", _clerk(org)).status_code == 409
    row = next(r for r in _page(api_client, org, "bm_mkt")["mine"] if r["employee"]["username"] == "bm_clerk")
    assert row["taken"] and row["eval"] is None
    # New ones for this month or the one before only.
    assert _save(api_client, org, "bm_fin", _clerk(org), month="2026-10").status_code == 400
    assert _save(api_client, org, "bm_fin", _clerk(org), month="2026-11").status_code == 200


def test_the_flow_sealed_and_sent(api_client, org, clock):
    h = org["h"]
    clerk = _clerk(org)
    r = _save(api_client, org, "bm_fin", clerk, scores={"attendance": 90, "quality": "80"})
    assert r.status_code == 200
    ev = EmployeeEvaluation.objects.get(employee=clerk)
    assert ev.status == "draft" and ev.kind == "staff" and ev.department == "finance"
    assert "ملتزم".encode() not in bytes(ev.content_enc) and b"attendance" not in bytes(ev.content_enc)
    # A draft is the evaluator's own; incomplete scores cannot be sent.
    assert _page(api_client, org, "bm_rm")["review"] == []
    assert _page(api_client, org, "bm_mgr")["review"] == []
    assert api_client.post(f"{EV}{ev.id}/", {"action": "approve"}, format="json", **h["bm_rm"]).status_code == 403
    assert _act(api_client, org, "bm_fin", ev.id, "submit").status_code == 400
    assert _save(api_client, org, "bm_fin", clerk, scores={**FULL, "quality": 120}).status_code == 400
    page = _save(api_client, org, "bm_fin", clerk, submit=True).json()
    row = next(r for r in page["mine"] if r["employee"]["username"] == "bm_clerk")
    mine = row["eval"]
    assert row["chain"] == "مدير الفرع ← المدير الإقليمي ← المدير التنفيذي"
    # The branch manager first (2026-12-31 «لازم يعتمد مدير الفرع»).
    assert mine["status"] == "manager" and mine["final"] == 90.0 and mine["grade"] == "ممتاز"
    assert Notification.objects.filter(user=org["mgr"], kind="employee_eval_pending").count() == 1
    assert not Notification.objects.filter(user=org["rm"], kind="employee_eval_pending").exists()
    # Sent: no more edits; the regional manager and the executive wait for the branch manager.
    assert _save(api_client, org, "bm_fin", clerk).status_code == 409
    assert _act(api_client, org, "bm_rm", ev.id, "approve").status_code == 403
    assert _act(api_client, org, "bm_exec", ev.id, "approve").status_code == 403
    review = _page(api_client, org, "bm_mgr")["review"][0]
    assert review["pending_me"] and review["can_approve"] and review["can_return"]
    assert _act(api_client, org, "bm_mgr", ev.id, "approve").status_code == 200
    assert Notification.objects.filter(user=org["rm"], kind="employee_eval_pending").count() == 1
    assert _act(api_client, org, "bm_mgr", ev.id, "approve").status_code == 403
    assert _act(api_client, org, "bm_exec", ev.id, "approve").status_code == 403
    # The regional manager returns it with a reason; the evaluator edits and sends again.
    assert _act(api_client, org, "bm_rm", ev.id, "return", reason="").status_code == 400
    page = _act(api_client, org, "bm_rm", ev.id, "return", reason="راجع درجة التعاون").json()
    assert page["review"][0]["status"] == "returned"
    assert Notification.objects.filter(user=org["fin"], kind="employee_eval_returned").count() == 1
    mine = next(r for r in _page(api_client, org, "bm_fin")["mine"] if r["employee"]["username"] == "bm_clerk")["eval"]
    assert mine["return_reason"] == "راجع درجة التعاون" and mine["can_edit"]
    _save(api_client, org, "bm_fin", clerk, scores={**FULL, "teamwork": 75}, submit=True)
    # Sent again: back to the branch manager, then regional, then the executive.
    ev.refresh_from_db()
    assert ev.status == "manager" and ev.manager_by is None
    assert _act(api_client, org, "bm_mgr", ev.id, "approve").status_code == 200
    review = _page(api_client, org, "bm_rm")["review"][0]
    assert review["pending_me"] and review["can_approve"] and review["final"] == 86.0
    assert _act(api_client, org, "bm_rm", ev.id, "approve").status_code == 200
    assert Notification.objects.filter(user=org["ex"], kind="employee_eval_pending").count() == 1
    assert _act(api_client, org, "bm_rm", ev.id, "approve").status_code == 403
    assert _act(api_client, org, "bm_exec", ev.id, "approve").status_code == 200
    assert Notification.objects.filter(user=org["fin"], kind="employee_eval_approved").count() == 1
    ev.refresh_from_db()
    assert ev.status == "approved" and ev.manager_by == org["mgr"] and ev.regional_by == org["rm"]
    assert ev.approved_by == org["ex"]
    # The system admin reads; the employee does not.
    assert _page(api_client, org, "bm_admin")["review"][0]["status"] == "approved"
    assert api_client.post(f"{EV}{ev.id}/", {"action": "send"}, format="json", **h["bm_clerk"]).status_code == 403
    assert _act(api_client, org, "bm_rm", ev.id, "send").status_code == 403
    # Sent to the employee: a correspondence with the PDF.
    r = _act(api_client, org, "bm_exec", ev.id, "send")
    assert r.status_code == 200, r.content
    ev.refresh_from_db()
    assert ev.sent_at is not None and ev.correspondence_id and ev.file_id
    assert CorrespondenceParticipant.objects.filter(correspondence_id=ev.correspondence_id, user=clerk).exists()
    assert _act(api_client, org, "bm_fin", ev.id, "send").status_code == 409
    # The audit holds flags and counts only.
    for a in AuditLog.objects.filter(action__startswith="employee_eval"):
        assert "ملتزم" not in str(a.metadata) and "راجع" not in str(a.metadata)


def test_no_regional_goes_to_the_executive_and_drafts_delete(api_client, org, clock):
    from datetime import timedelta

    from django.utils import timezone

    from apps.authorization.models import UserRoleAssignment

    UserRoleAssignment.objects.filter(user=org["rm"]).update(expires_at=timezone.now() - timedelta(days=1))
    page = _save(api_client, org, "bm_mgr", org["mkt"], submit=True).json()
    ev = next(r for r in page["mine"] if r["employee"]["username"] == "bm_mkt")["eval"]
    # The manager's own evaluation of a head skips the manager step; no regional: the executive.
    assert ev["status"] == "executive" and ev["kind"] == "head"
    # A head's evaluation by the manager is not for the other heads to read.
    assert _page(api_client, org, "bm_fin")["review"] == []
    assert _act(api_client, org, "bm_exec", ev["id"], "approve").status_code == 200
    _save(api_client, org, "bm_fin", _clerk(org))
    draft = EmployeeEvaluation.objects.get(employee=_clerk(org))
    assert api_client.delete(f"{EV}{draft.id}/", **org["h"]["bm_mkt"]).status_code == 403
    assert api_client.delete(f"{EV}{draft.id}/", **org["h"]["bm_fin"]).status_code == 200
    assert not EmployeeEvaluation.objects.filter(id=draft.id).exists()


def test_the_items_are_the_executives(api_client, org, clock):
    h = org["h"]
    url = f"{EV}config/"
    items = [{"label": "الدقة", "weight": 60}, {"label": "السرعة", "weight": 40}]
    assert api_client.put(url, {"items": items}, format="json", **h["bm_mgr"]).status_code == 403
    assert api_client.put(url, {"items": [{"label": "الدقة", "weight": 60}]}, format="json", **h["bm_exec"]).status_code == 400
    r = api_client.put(url, {"items": items}, format="json", **h["bm_exec"])
    assert r.status_code == 200
    keys = [i["key"] for i in r.json()["criteria"]]
    page = _save(api_client, org, "bm_fin", _clerk(org), scores={keys[0]: 100, keys[1]: 50}).json()
    ev = next(x for x in page["mine"] if x["employee"]["username"] == "bm_clerk")["eval"]
    assert ev["final"] == 80.0 and ev["grade"] == "جيد جدًا"


def test_up_the_ladder(api_client, org, clock):
    """«تدريجيًا للإدارة» (2027-01-02): the regional manager evaluates the branch manager —
    the executive approves; the executive evaluates the regional manager — final at once.
    Nobody reads their own; a regional manager's only the executives and admins."""
    from apps.branch_meetings import employee_evals as ee

    mgr, rm = org["mgr"], org["rm"]

    # The branch manager by the regional manager → the executive approves.
    assert _save(api_client, org, "bm_rm", mgr, submit=True).status_code == 200
    ev = EmployeeEvaluation.objects.get(employee=mgr)
    assert ev.kind == "manager" and ev.status == "executive"
    assert Notification.objects.filter(kind="employee_eval_pending", user=org["ex"]).exists()
    assert _act(api_client, org, "bm_mgr", ev.id, "approve").status_code == 403
    assert not ee.can_read(mgr, ev)  # not their own
    assert all(r["employee"]["username"] != "bm_mgr" for r in _page(api_client, org, "bm_mgr")["review"])
    row = next(r for r in _page(api_client, org, "bm_rm")["mine"] if r["employee"]["username"] == "bm_mgr")
    assert row["chain"] == "المدير التنفيذي"
    assert _act(api_client, org, "bm_exec", ev.id, "approve").status_code == 200
    ev.refresh_from_db()
    assert ev.status == "approved" and ev.approved_by.username == "bm_exec" and ev.regional_by is None
    assert _act(api_client, org, "bm_rm", ev.id, "send").status_code == 200
    assert CorrespondenceParticipant.objects.filter(correspondence=EmployeeEvaluation.objects.get(id=ev.id)
                                                    .correspondence, user=mgr, kind="to").exists()

    # The regional manager by the executive → final as submitted; no other regional reads it.
    row = next(r for r in _page(api_client, org, "bm_exec")["mine"] if r["employee"]["username"] == "bm_rm")
    assert "نهائي" in row["chain"]
    assert _save(api_client, org, "bm_exec", rm, submit=True).status_code == 200
    ev2 = EmployeeEvaluation.objects.get(employee=rm)
    assert ev2.kind == "regional" and ev2.status == "approved" and ev2.approved_by.username == "bm_exec"
    assert not ee.can_read(rm, ev2) and not ee.can_read(mgr, ev2)
    assert ee.can_read(org["admin"], ev2) and ee.can_read(org["ex"], ev2)
    assert all(r["employee"]["username"] != "bm_rm" for r in _page(api_client, org, "bm_mgr")["review"])
    assert _act(api_client, org, "bm_exec", ev2.id, "send").status_code == 200
    assert AuditLog.objects.filter(action="employee_eval_submitted", target_id=str(ev2.id)).exists()
