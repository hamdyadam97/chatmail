"""The staff sent to «صرخة – المهام» (user decisions of 2026-12-27): this system is
the source of the employees. When the system administrator creates, edits,
switches off, moves or re-roles someone here, that person is sent to the tasks
system at once (`send_users`) — it adds the new ones (with a temporary password
they change at the first sign-in) and updates the rest. What an employee changes
in their own profile (password, phone, e-mail) is never sent.

`sync_tasks_staff` sends everyone once (the first transfer, or to catch up after
the tasks system was down); only that full send switches off, there, whoever is
no longer sent.

Each employee's e-mail there is their external mailbox address here
(username@EXTERNAL_MAIL_DOMAIN), so the tasks system's «نسيت كلمة المرور» lands in
their inbox here. Someone without a valid address is not sent.

Departments: the four of every branch (التدريب، المالية، التسويق، الإداري),
plus الجودة / الموارد البشرية / any other only where someone works in it or heads
it. Off unless TASKS_SYNC_URL and TASKS_SYNC_TOKEN are set. Names and phone
numbers go to that server only, over HTTPS; nothing is logged but counts."""
import logging
import re

import requests
from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from apps.authorization.models import UserRoleAssignment
from apps.org.models import Branch, EmployeeMembership

from .models import User

# In every branch (2026-12-27: the user's five known departments); HR and any other only where someone works.
BASE_DEPARTMENTS = ["التدريب", "المالية", "التسويق", "الإداري", "الجودة"]
HEAD_DEPARTMENT = {"finance": "المالية", "training": "التدريب", "marketing": "التسويق", "admin": "الإداري",
                   "hr": "الموارد البشرية"}
# (word in the department's name, the name in the tasks system) — first match wins.
CANON = [("تدريب", "التدريب"), ("مالي", "المالية"), ("محاسب", "المالية"), ("تسويق", "التسويق"),
         ("جوده", "الجودة"), ("موارد", "الموارد البشرية"), ("اداري", "الإداري"), ("اداره", "الإداري")]
logger = logging.getLogger(__name__)
RANK = {"employee": 0, "branch_manager": 1, "regional_manager": 2, "executive": 3}
ROLE_OF = {"branch_manager": "branch_manager", "regional_manager": "regional_manager", "executive": "executive",
           "sys_admin": "executive"}


def enabled() -> bool:
    return bool(settings.TASKS_SYNC_URL and settings.TASKS_SYNC_TOKEN)


def _norm(text: str) -> str:
    text = re.sub("[أإآ]", "ا", text or "")
    return text.replace("ة", "ه").replace("ى", "ي")


def department_name(name: str) -> str:
    n = _norm(name)
    for word, canon in CANON:
        if word in n:
            return canon
    return (name or "").strip()


def _branch_names(branches) -> dict[str, str]:
    """A branch name repeated in two institutes gets its institute after it (names are unique there)."""
    count: dict[str, int] = {}
    for b in branches:
        count[b.name] = count.get(b.name, 0) + 1
    return {str(b.id): b.name if count[b.name] == 1 else f"{b.name} — {b.institute.name}" for b in branches}


def _membership(memberships):
    """The primary membership, else the latest one still running."""
    today = timezone.localdate()
    running = [m for m in memberships if m.ended_on is None or m.ended_on >= today]
    return next((m for m in running if m.is_primary), None) or (running[-1] if running else None)


def build_payload(user_ids=None) -> tuple[dict, int]:
    """(what is sent, how many were left out for having no mailbox address).
    Everyone, or only `user_ids` (a removed one goes as switched off)."""
    from apps.branch_meetings.models import DepartmentHead
    from apps.external_mail.services import address_for

    now = timezone.now()
    branches = list(Branch.objects.filter(is_active=True, institute__is_active=True).select_related("institute")
                    .order_by("institute__name", "name"))
    names = _branch_names(branches)
    by_institute: dict[str, list[str]] = {}
    for b in branches:
        by_institute.setdefault(str(b.institute_id), []).append(str(b.id))
    departments = {bid: list(BASE_DEPARTMENTS) for bid in names}
    managers: dict[str, str] = {}
    heads: dict[str, dict[str, str]] = {bid: {} for bid in names}

    roles: dict[str, list] = {}
    for a in (UserRoleAssignment.objects.filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now),
                                                role__code__in=list(ROLE_OF))
              .select_related("role").order_by("granted_at")):
        roles.setdefault(str(a.user_id), []).append(a)
        if a.role.code == "branch_manager" and a.branch_id and str(a.branch_id) in names:
            managers.setdefault(str(a.branch_id), str(a.user_id))
    memberships: dict[str, list] = {}
    for m in (EmployeeMembership.objects.select_related("department").order_by("started_on", "created_at")):
        memberships.setdefault(str(m.user_id), []).append(m)
    for h in DepartmentHead.objects.filter(user__is_active=True):
        bid, dept = str(h.branch_id), HEAD_DEPARTMENT.get(h.department)
        if bid in names and dept:
            heads[bid][dept] = str(h.user_id)
            if dept not in departments[bid]:
                departments[bid].append(dept)

    people, skipped = [], 0
    users = User.objects.select_related("position").order_by("username")
    users = users.filter(purged_at__isnull=True) if user_ids is None else users.filter(id__in=list(user_ids))
    users = users.exclude(memberships__institute__is_sandbox=True)  # the store-review sandbox stays here
    for user in users:
        email = address_for(user)
        if not email:
            skipped += 1
            continue
        uid = str(user.id)
        m = _membership(memberships.get(uid, []))
        branch = str(m.branch_id) if m and m.branch_id and str(m.branch_id) in names else None
        dept = department_name(m.department.name) if m and m.department_id and branch else None
        if dept and dept not in departments[branch]:
            departments[branch].append(dept)
        role, scope = "employee", set()
        for a in roles.get(uid, []):
            code = ROLE_OF[a.role.code]
            if RANK[code] > RANK[role]:
                role = code
            if code in ("branch_manager", "regional_manager"):
                if a.branch_id and str(a.branch_id) in names:
                    scope.add(str(a.branch_id))
                elif a.institute_id:
                    scope.update(by_institute.get(str(a.institute_id), []))
        people.append({
            "key": uid,
            "username": user.username,
            "email": email,
            "full_name": user.full_name or f"{user.first_name} {user.last_name}".strip() or user.username,
            "mobile": user.phone,
            "job_title": (m.job_title if m and m.job_title else "") or (user.position.name if user.position else ""),
            "is_active": user.is_active and user.purged_at is None,
            "branch": branch,
            "department": dept,
            "role": role,
            "scope": sorted(scope) if role in ("branch_manager", "regional_manager") else [],
        })
    return {"full": user_ids is None, "branches": [{"key": bid, "name": name, "departments": departments[bid], "manager": managers.get(bid),
                          "heads": heads[bid]} for bid, name in names.items()],
            "employees": people}, skipped


def _post(payload, timeout) -> dict:
    resp = requests.post(settings.TASKS_SYNC_URL, json=payload, timeout=timeout,
                         headers={"Authorization": f"Bearer {settings.TASKS_SYNC_TOKEN}"})
    if resp.status_code != 200:
        raise RuntimeError(f"tasks sync answered {resp.status_code}")
    return resp.json()


def push() -> dict:
    """Sends everyone; returns the tasks system's counts (raises on failure)."""
    payload, skipped = build_payload()
    return {**_post(payload, 120), "sent": len(payload["employees"]), "no_address": skipped}


def before_removal(user) -> dict | None:
    """Built before an account is deleted or purged here (afterwards it has no address):
    the same person, switched off — sent with `send_prepared` once the removal is saved."""
    if not enabled():
        return None
    payload, _ = build_payload([user.id])
    for e in payload["employees"]:
        e["is_active"] = False
    return payload if payload["employees"] else None


def send_prepared(payload) -> str:
    if not payload:
        return "off" if not enabled() else "sent"
    try:
        _post(payload, 15)
        return "sent"
    except Exception as exc:  # noqa: BLE001
        logger.warning("tasks sync of a removal failed: %s", type(exc).__name__)
        return "failed"


def send_users(user_ids) -> str:
    """Sends these people now, after an administrator's change: "sent", "failed"
    (the tasks system did not take it — `sync_tasks_staff` catches up), "no_address"
    or "off". Never raises: the change here is already saved."""
    if not enabled():
        return "off"
    ids = [str(i) for i in user_ids if i]
    if not ids:
        return "sent"
    try:
        payload, skipped = build_payload(ids)
        if not payload["employees"]:
            return "no_address" if skipped else "sent"
        _post(payload, 15)
        return "sent"
    except Exception as exc:  # noqa: BLE001 — logged without the payload
        logger.warning("tasks sync of %d failed: %s", len(ids), type(exc).__name__)
        return "failed"
