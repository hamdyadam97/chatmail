"""«تقييم الموظفين» (user decision 2026-12-31) — see models.EmployeeEvaluation.

* Once a month: a department head evaluates the branch's employees (not its
  managers nor its heads), the branch manager evaluates the branch's department
  heads. One evaluation per employee per month — the first head to write one
  holds it. New ones for this month or the one before.
* Each item of the form (set by the executive director, weights adding up to
  100) gets a score out of 100; the final is the weighted mean.
* Submitted: a head's evaluation goes to the branch manager first (2026-12-31,
  «لازم يعتمد مدير الفرع»); then the branch's regional manager, then the
  executive director. A missing step is skipped (no regional manager: straight
  to the executive), and the branch manager's own evaluations of the heads
  start at the regional manager. Whoever it waits on can return it to the
  evaluator with a written reason; the evaluator edits and submits again.
* After the final approval the executive or the evaluator sends it to the
  employee: a PDF in a correspondence. The employee sees nothing else of it.
* Up the ladder (2027-01-02, «تدريجيًا للإدارة»): the regional manager evaluates
  the branch managers of their branches — approved by the executive director —
  and the executive director evaluates the regional managers (final as they submit
  it). An employee never reads their own evaluation; a regional manager's is read
  by the executives and the system administrators only.

Who reads an evaluation: its evaluator, and once submitted the branch's
manager (a head's evaluations), its regional managers, the executives and the
system administrators. Scores, notes
and the items as they stood are sealed; notifications carry fixed titles and
the audit flags and counts.
"""
import uuid
from datetime import date

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log
from apps.branch_audits.services import branch_manager_ids, executive_ids
from apps.notifications.services import notify

from . import services as s
from . import wka as w
from .models import DEPARTMENTS, EVAL_KINDS, EVAL_STATUSES, EmployeeEvaluation

REF = "employee_eval"
PURPOSE = "branch-employee-eval"
RETURN_PURPOSE = "branch-employee-eval-return"
MAX_ITEMS = 12
MAX_NOTES = 3000
MAX_REASON = 2000
DEFAULT_CRITERIA = [
    {"key": "attendance", "label": "الالتزام بالدوام والمواعيد", "weight": 20},
    {"key": "quality", "label": "جودة العمل وإتقانه", "weight": 20},
    {"key": "delivery", "label": "إنجاز المهام في وقتها", "weight": 20},
    {"key": "teamwork", "label": "التعاون وروح الفريق", "weight": 20},
    {"key": "conduct", "label": "الانضباط والسلوك المهني", "weight": 20},
]
ROLES = {"manager": "مدير الفرع", "head": "رئيس قسم", "regional": "المدير الإقليمي",
         "executive": "المدير التنفيذي", "admin": "مدير النظام"}
STATUS_LABEL = dict(EVAL_STATUSES)
KIND_LABEL = dict(EVAL_KINDS)
DEPT_LABEL = dict(DEPARTMENTS)


# --- who ---------------------------------------------------------------------------------------------

def role_of(user, branch) -> str | None:
    if str(branch.id) in s.managed_branch_ids(user):
        return "manager"
    if s.headed_departments(user, branch):
        return "head"
    if str(branch.id) in s.regional_branch_ids(user):
        return "regional"
    if s.is_executive(user):
        return "executive"
    if w.is_admin(user):
        return "admin"
    return None


def is_manager(user, branch) -> bool:
    return str(branch.id) in s.managed_branch_ids(user)


def is_approver(user, branch) -> bool:
    return is_manager(user, branch) or str(branch.id) in s.regional_branch_ids(user) or s.is_executive(user)


def _waits_on(user, ev) -> bool:
    """The evaluation is at a step this user approves."""
    return ((ev.status == "manager" and is_manager(user, ev.branch))
            or (ev.status == "regional" and str(ev.branch_id) in s.regional_branch_ids(user))
            or (ev.status == "executive" and s.is_executive(user)))


def _next_step(ev, actor, after: str):
    """(status, recipients) of the first step after `after` that has someone other than the actor."""
    me = str(actor.id)
    steps = ["manager", "regional", "executive"]
    for step in steps[steps.index(after) + 1:] if after in steps else steps:
        if step == "manager":
            if ev.kind != "staff":
                continue
            to = [u for u in branch_manager_ids(ev.branch) if u != me]
        elif step == "regional":
            if ev.kind in ("manager", "regional"):  # written by the regional manager / above them
                continue
            to = [u for u in s.regional_ids(ev.branch) if u != me]
        else:
            to = [u for u in executive_ids() if u != me]
        if to or step == "executive":
            return step, to
    return "executive", []


def chain(kind: str, branch) -> str:
    """«مدير الفرع ← المدير الإقليمي ← المدير التنفيذي» — who approves an evaluation of this kind."""
    if kind == "regional":
        return "نهائي بتوقيع المدير التنفيذي (مفيش اعتماد بعده)"
    names = []
    if kind == "staff" and branch_manager_ids(branch):
        names.append("مدير الفرع")
    if kind in ("staff", "head") and s.regional_ids(branch):
        names.append("المدير الإقليمي")
    names.append("المدير التنفيذي")
    return " ← ".join(names)


def branches_for(user) -> list:
    return [site.branch for site in s.enabled_sites().order_by("branch__institute__name", "branch__name")
            if role_of(user, site.branch) is not None]


def get_branch(user, branch_id):
    for b in branches_for(user):
        if str(b.id) == str(branch_id):
            return b
    raise PermissionDenied("ليس لك تقييم موظفين في هذا الفرع.")


def branch_staff(branch, month: date) -> list:
    """Active accounts employed in the branch at some point of the month."""
    from apps.accounts.models import User
    from apps.org.models import EmployeeMembership

    first, nxt = s.month_start(month), s.next_month(month)
    ids = (EmployeeMembership.objects.filter(branch=branch, started_on__lt=nxt)
           .filter(Q(ended_on__isnull=True) | Q(ended_on__gte=first)).values_list("user_id", flat=True))
    return list(User.objects.filter(id__in=ids, is_active=True).order_by("full_name", "username"))


def evaluable(user, branch, month: date) -> dict:
    """{user_id: (user, kind, department)} — whom the viewer evaluates in the branch."""
    me = str(user.id)
    managers = set(branch_manager_ids(branch))
    heads = s.heads_of(branch)
    # Above a head: the branch's managers and heads, its regional managers, the
    # executives and the system administrators are not «موظفو الفرع» here.
    above = managers | set(heads) | set(s.regional_ids(branch)) | set(executive_ids()) | set(w.admin_ids())
    out = {}
    mine = s.headed_departments(user, branch)
    if mine:
        for u in branch_staff(branch, month):
            uid = str(u.id)
            if uid != me and uid not in above:
                out[uid] = (u, "staff", mine[0])
    if str(branch.id) in s.managed_branch_ids(user) and heads:
        from apps.accounts.models import User

        for u in User.objects.filter(id__in=[h for h in heads if h != me], is_active=True).order_by("full_name"):
            out[str(u.id)] = (u, "head", "")
    # Up the ladder: the regional manager evaluates the branch's managers, the executive its regional managers.
    from apps.accounts.models import User

    if str(branch.id) in s.regional_branch_ids(user):
        for u in User.objects.filter(id__in=[m for m in managers if m != me], is_active=True).order_by("full_name"):
            out[str(u.id)] = (u, "manager", "")
    if s.is_executive(user):
        regionals = [r for r in s.regional_ids(branch) if r != me and r not in managers]
        for u in User.objects.filter(id__in=regionals, is_active=True).order_by("full_name"):
            out[str(u.id)] = (u, "regional", "")
    return out


def can_read(user, ev) -> bool:
    if ev.employee_id == user.id:  # the employee gets the PDF by mail, nothing here
        return False
    if ev.evaluator_id == user.id:
        return True
    if ev.status == "draft":
        return False
    if ev.kind == "regional":  # not the other regional managers
        return s.is_executive(user) or w.is_admin(user)
    if is_manager(user, ev.branch) and ev.kind == "staff":
        return True
    return (str(ev.branch_id) in s.regional_branch_ids(user) or s.is_executive(user)) or w.is_admin(user)


def get_readable(user, eval_id) -> EmployeeEvaluation:
    ev = (EmployeeEvaluation.objects.select_related("branch", "branch__institute", "employee", "evaluator")
          .filter(id=eval_id).first() if eval_id else None)
    if ev is None or not can_read(user, ev):
        raise PermissionDenied("التقييم غير موجود.")
    return ev


# --- the form ----------------------------------------------------------------------------------------

def criteria(cfg=None) -> list[dict]:
    cfg = cfg or w.config()
    items = [i for i in (cfg.employee_criteria or [])
             if isinstance(i, dict) and i.get("key") and i.get("label") and i.get("weight")]
    return items or [dict(i) for i in DEFAULT_CRITERIA]


def save_config(actor, *, items) -> list[dict]:
    if not w.can_configure(actor):
        raise PermissionDenied("بنود تقييم الموظفين يحددها المدير التنفيذي.")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise ValidationError({"items": f"من بند واحد إلى {MAX_ITEMS} بندًا."})
    cfg = w.config()
    old = {i["key"] for i in criteria(cfg)}
    clean, seen = [], set()
    for n, raw in enumerate(items, 1):
        raw = raw if isinstance(raw, dict) else {}
        label = " ".join(str(raw.get("label", "")).split())[:120]
        if not label:
            raise ValidationError({"items": "كل بند لازم له اسم."})
        try:
            weight = int(str(raw.get("weight", "")).strip())
        except ValueError:
            raise ValidationError({"items": f"وزن «{label}» رقم صحيح."})
        if not 1 <= weight <= 100:
            raise ValidationError({"items": f"وزن «{label}» من 1 إلى 100."})
        key = str(raw.get("key") or "")
        if key not in old or key in seen:
            key = f"c{n}"
            while key in seen or key in old:
                key = f"{key}x"
        seen.add(key)
        clean.append({"key": key, "label": label, "weight": weight})
    total = sum(i["weight"] for i in clean)
    if total != 100:
        raise ValidationError({"items": f"مجموع الأوزان لازم يكون 100 (دلوقتي {total})."})
    cfg.employee_criteria = clean
    cfg.save()
    log(actor=actor, action="employee_eval_criteria", target_type="branch_wka_config", target_id=None,
        metadata={"items": len(clean)})
    return clean


def content_of(ev) -> dict:
    data = s.open_json(ev.content_enc, PURPOSE, ev.id, {})
    data = data if isinstance(data, dict) else {}
    return {"criteria": data.get("criteria") or [], "scores": data.get("scores") or {}, "notes": data.get("notes") or ""}


def return_reason(ev) -> str:
    if not ev.return_enc:
        return ""
    return s.open_json(ev.return_enc, RETURN_PURPOSE, ev.id, {"text": ""}).get("text", "")


def final_of(content: dict) -> float | None:
    items = content["criteria"]
    scores = content["scores"]
    if not items or any(not isinstance(scores.get(i["key"]), (int, float)) for i in items):
        return None
    total = sum(i["weight"] for i in items)
    return round(sum(scores[i["key"]] * i["weight"] for i in items) / total, 1) if total else None


def grade(final: float | None) -> str:
    if final is None:
        return ""
    if final >= 90:
        return "ممتاز"
    if final >= 80:
        return "جيد جدًا"
    if final >= 70:
        return "جيد"
    if final >= 60:
        return "مقبول"
    return "ضعيف"


def _score(raw, label):
    if raw in (None, ""):
        return None
    try:
        n = float(str(raw).replace(",", "."))
    except ValueError:
        raise ValidationError({"scores": f"درجة «{label}» رقم."})
    if not 0 <= n <= 100:
        raise ValidationError({"scores": f"درجة «{label}» من 0 إلى 100."})
    return int(n) if n == int(n) else round(n, 1)


# --- the payload -------------------------------------------------------------------------------------

def _ref(u):
    return None if u is None else {"id": str(u.id), "full_name": u.shown_name, "username": u.username}


def _iso(dt):
    return dt.isoformat() if dt else None


def open_months(now=None) -> list[date]:
    this = s.month_start(s.local_today(now))
    return [this, s.month_start(date.fromordinal(this.toordinal() - 1))]


def job_titles(branch, ids) -> dict[str, str]:
    from apps.org.models import EmployeeMembership

    out = {}
    for m in (EmployeeMembership.objects.filter(branch=branch, user_id__in=ids)
              .select_related("department").order_by("-is_primary", "-started_on")):
        out.setdefault(str(m.user_id), m.job_title or (m.department.name if m.department_id else ""))
    return out


def eval_dict(ev, viewer, now=None) -> dict:
    content = content_of(ev)
    final = final_of(content)
    mine = ev.evaluator_id == viewer.id
    executive = s.is_executive(viewer)
    waits = _waits_on(viewer, ev)
    return {
        "id": str(ev.id),
        "month": ev.month.strftime("%Y-%m"),
        "employee": _ref(ev.employee),
        "evaluator": _ref(ev.evaluator),
        "kind": ev.kind,
        "kind_label": KIND_LABEL.get(ev.kind, ""),
        "department": ev.department,
        "department_label": DEPT_LABEL.get(ev.department, ""),
        "status": ev.status,
        "status_label": STATUS_LABEL.get(ev.status, ""),
        "criteria": content["criteria"],
        "scores": content["scores"],
        "notes": content["notes"],
        "final": final,
        "grade": grade(final),
        "submitted_at": _iso(ev.submitted_at),
        "manager_by": _ref(ev.manager_by), "manager_at": _iso(ev.manager_at),
        "regional_by": _ref(ev.regional_by), "regional_at": _iso(ev.regional_at),
        "approved_by": _ref(ev.approved_by), "approved_at": _iso(ev.approved_at),
        "returned_by": _ref(ev.returned_by), "returned_at": _iso(ev.returned_at),
        "return_reason": return_reason(ev) if ev.status == "returned" else "",
        "sent_by": _ref(ev.sent_by), "sent_at": _iso(ev.sent_at),
        "correspondence_id": str(ev.correspondence_id) if ev.correspondence_id else None,
        "can_edit": mine and ev.status in ("draft", "returned"),
        "can_submit": mine and ev.status in ("draft", "returned") and final is not None,
        "can_delete": mine and ev.status == "draft",
        "can_approve": waits,
        # The executive can also send it back while it waits on the regional manager.
        "can_return": waits or (ev.status == "regional" and executive),
        "can_send": ev.status == "approved" and ev.sent_at is None and (mine or executive),
    }


_pending_for = _waits_on


def pending_count(user, branch) -> int:
    if not is_approver(user, branch):
        return 0
    return sum(1 for ev in EmployeeEvaluation.objects.select_related("branch")
               .filter(branch=branch, status__in=("manager", "regional", "executive"))
               if _pending_for(user, ev))


def page(user, branch, month: date, now=None) -> dict:
    month = s.month_start(month)
    role = role_of(user, branch)
    rows = list(EmployeeEvaluation.objects.filter(branch=branch, month=month)
                .select_related("branch", "employee", "evaluator", "manager_by", "regional_by", "approved_by",
                                "returned_by", "sent_by"))
    by_employee = {str(ev.employee_id): ev for ev in rows}
    people = evaluable(user, branch, month)
    # A regional manager shows in each of their branches: the one evaluation may have been written in another.
    for ev in (EmployeeEvaluation.objects.filter(month=month, employee_id__in=list(people)).exclude(branch=branch)
               .select_related("branch", "employee", "evaluator", "manager_by", "regional_by", "approved_by",
                               "returned_by", "sent_by")):
        by_employee.setdefault(str(ev.employee_id), ev)
    titles = job_titles(branch, list(people) + [str(ev.employee_id) for ev in rows])
    creatable = month in open_months(now)
    mine = []
    for uid, (u, kind, dept) in people.items():
        ev = by_employee.get(uid)
        taken = ev is not None and ev.evaluator_id != user.id
        if ev is None and not creatable:
            continue
        mine.append({
            "employee": {**_ref(u), "job_title": titles.get(uid, "")},
            "kind": kind,
            "kind_label": KIND_LABEL[kind],
            "department_label": DEPT_LABEL.get(dept, ""),
            "taken": taken,
            "chain": chain(kind, branch),
            "eval": None if ev is None or taken else eval_dict(ev, user, now),
        })
    # Evaluations the viewer wrote whose employee left their list (a role changed) still show.
    listed = {r["employee"]["id"] for r in mine}
    for ev in rows:
        if ev.evaluator_id == user.id and str(ev.employee_id) not in listed:
            mine.append({"employee": {**_ref(ev.employee), "job_title": titles.get(str(ev.employee_id), "")},
                         "kind": ev.kind, "kind_label": KIND_LABEL.get(ev.kind, ""),
                         "department_label": DEPT_LABEL.get(ev.department, ""), "taken": False,
                         "chain": chain(ev.kind, branch), "eval": eval_dict(ev, user, now)})
    review = []
    if is_approver(user, branch) or w.is_admin(user):
        order = {"manager": 0, "regional": 1, "executive": 2, "returned": 3, "approved": 4}
        for ev in sorted((r for r in rows if r.evaluator_id != user.id and can_read(user, r)),
                         key=lambda r: (0 if _pending_for(user, r) else 1, order.get(r.status, 9), r.employee.shown_name)):
            review.append({**eval_dict(ev, user, now), "job_title": titles.get(str(ev.employee_id), ""),
                           "pending_me": _pending_for(user, ev)})
    return {
        "branch": {"id": str(branch.id), "name": branch.name, "institute": branch.institute.name},
        "month": month.strftime("%Y-%m"),
        "open": creatable,
        "role": role,
        "role_label": ROLES.get(role or "", ""),
        "can_configure": w.can_configure(user),
        "criteria": criteria(),
        "mine": mine,
        "review": review,
        "has_regional": bool(s.regional_ids(branch)),
    }


# --- writing -----------------------------------------------------------------------------------------

def _locked_row(ev) -> EmployeeEvaluation:
    return (EmployeeEvaluation.objects.select_for_update()
            .select_related("branch", "branch__institute", "employee", "evaluator").get(pk=ev.pk))


def save(user, branch, *, employee_id, month, scores, notes, now=None) -> EmployeeEvaluation:
    try:
        first = s.month_start(date.fromisoformat(f"{month}-01"))
    except (TypeError, ValueError):
        raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})
    people = evaluable(user, branch, first)
    target = people.get(str(employee_id))
    if target is None:
        raise PermissionDenied("ليس لك تقييم هذا الموظف.")
    u, kind, dept = target
    if not isinstance(scores, dict):
        raise ValidationError({"scores": "درجات غير صالحة."})
    notes = s._clean(notes or "", MAX_NOTES)
    items = criteria()
    clean = {}
    for i in items:
        n = _score(scores.get(i["key"]), i["label"])
        if n is not None:
            clean[i["key"]] = n
    with transaction.atomic():
        ev = EmployeeEvaluation.objects.select_for_update().filter(employee=u, month=first).first()
        if ev is None:
            if first not in open_months(now):
                raise ValidationError({"month": "التقييم الجديد للشهر الحالي أو اللي قبله بس."})
            ev = EmployeeEvaluation(branch=branch, month=first, employee=u, evaluator=user, kind=kind,
                                    department=dept, content_enc=b"")
            created = True
        else:
            if ev.evaluator_id != user.id:
                raise s.Conflict("الموظف ده قيّمه حد تاني عن الشهر ده.")
            if ev.status not in ("draft", "returned"):
                raise s.Conflict("التقييم اتبعت للاعتماد — مايتعدلش إلا لو اترجع لك.")
            created = False
        ev.content_enc = vault.seal_json({"criteria": items, "scores": clean, "notes": notes},
                                         purpose=PURPOSE, owner=ev.id)
        ev.save()
    log(actor=user, action="employee_eval_saved", target_type=REF, target_id=ev.id,
        metadata={"scored": len(clean), "items": len(items), "notes": bool(notes), "new": created})
    return ev


def submit(user, ev, now=None) -> EmployeeEvaluation:
    now = now or s._now()
    with transaction.atomic():
        ev = _locked_row(ev)
        if ev.evaluator_id != user.id:
            raise PermissionDenied("المقيّم بس اللي يرسل التقييم للاعتماد.")
        if ev.status not in ("draft", "returned"):
            raise s.Conflict("التقييم اتبعت للاعتماد بالفعل.")
        if final_of(content_of(ev)) is None:
            raise ValidationError({"scores": "حط درجة لكل بند الأول."})
        again = ev.status == "returned"
        if ev.kind == "regional":  # the executive director's own: final as it is submitted
            ev.status, to = "approved", []
            ev.approved_by, ev.approved_at = user, now
        else:
            ev.status, to = _next_step(ev, user, "draft")
        ev.submitted_at = now
        ev.manager_by, ev.manager_at = None, None
        ev.regional_by, ev.regional_at = None, None
        ev.returned_by, ev.returned_at, ev.return_enc = None, None, None
        ev.save()
    if to:
        notify(to, "employee_eval_pending", ref_type=REF, ref_id=ev.id, actor=user)
    log(actor=user, action="employee_eval_submitted", target_type=REF, target_id=ev.id,
        metadata={"to": ev.status, "again": again})
    return ev


def approve(user, ev, now=None) -> EmployeeEvaluation:
    now = now or s._now()
    with transaction.atomic():
        ev = _locked_row(ev)
        if not _waits_on(user, ev):
            raise PermissionDenied("التقييم مش بانتظار اعتمادك.")
        stage, to = ev.status, []
        if stage == "manager":
            ev.manager_by, ev.manager_at = user, now
            ev.status, to = _next_step(ev, user, "manager")
        elif stage == "regional":
            ev.regional_by, ev.regional_at = user, now
            ev.status, to = _next_step(ev, user, "regional")
        else:
            ev.status, ev.approved_by, ev.approved_at = "approved", user, now
        ev.save()
    if stage != "executive":
        notify(to, "employee_eval_pending", ref_type=REF, ref_id=ev.id, actor=user)
    else:
        notify([str(ev.evaluator_id)], "employee_eval_approved", ref_type=REF, ref_id=ev.id, actor=user)
    log(actor=user, action="employee_eval_approved", target_type=REF, target_id=ev.id, metadata={"stage": stage})
    return ev


def return_(user, ev, *, reason: str, now=None) -> EmployeeEvaluation:
    reason = s._clean(reason or "", MAX_REASON)
    if not reason:
        raise ValidationError({"reason": "اكتب سبب الإرجاع، عشان المقيّم يعرف يعدّل إيه."})
    now = now or s._now()
    with transaction.atomic():
        ev = _locked_row(ev)
        if not (_waits_on(user, ev) or (ev.status == "regional" and s.is_executive(user))):
            raise PermissionDenied("التقييم مش بانتظار اعتمادك.")
        stage = ev.status
        ev.status, ev.returned_by, ev.returned_at = "returned", user, now
        ev.return_enc = vault.seal_json({"text": reason}, purpose=RETURN_PURPOSE, owner=ev.id)
        ev.save()
    notify([str(ev.evaluator_id)], "employee_eval_returned", ref_type=REF, ref_id=ev.id, actor=user)
    log(actor=user, action="employee_eval_returned", target_type=REF, target_id=ev.id, metadata={"stage": stage})
    return ev


def delete(user, ev) -> None:
    with transaction.atomic():
        ev = _locked_row(ev)
        if ev.evaluator_id != user.id or ev.status != "draft":
            raise PermissionDenied("المسودة يمسحها المقيّم بس، قبل ما تتبعت.")
        ev_id = ev.id
        ev.delete()
    log(actor=user, action="employee_eval_deleted", target_type=REF, target_id=ev_id, metadata={})


def _day(dt) -> str:
    local = timezone.localtime(dt)
    return f"{local.day}/{local.month}/{local.year}"


def send(user, ev, now=None) -> EmployeeEvaluation:
    """The approved evaluation to the employee: a PDF in a correspondence from the sender."""
    from apps.correspondence.services import create_correspondence, store_blob

    from . import employee_eval_pdf as pdf_mod
    from .wka_pdf import month_label

    now = now or s._now()
    with transaction.atomic():
        ev = _locked_row(ev)
        if ev.status != "approved":
            raise s.Conflict("التقييم يتبعت للموظف بعد الاعتماد النهائي بس.")
        if ev.sent_at is not None:
            raise s.Conflict("التقييم اتبعت للموظف بالفعل.")
        if not (ev.evaluator_id == user.id or s.is_executive(user)):
            raise PermissionDenied("المدير التنفيذي أو المقيّم يرسل التقييم للموظف.")
        content = content_of(ev)
        final = final_of(content)
        label = month_label(ev.month)
        reference = f"EVAL-{str(ev.id)[:8].upper()}"
        titles = job_titles(ev.branch, [str(ev.employee_id)])
        data = pdf_mod.build(
            employee=ev.employee.shown_name, job_title=titles.get(str(ev.employee_id), ""),
            # A regional manager's is not about the branch it happened to be written from.
            branch="" if ev.kind == "regional" else ev.branch.name, institute=ev.branch.institute.name, month=label,
            evaluator=ev.evaluator.shown_name,
            evaluator_role={"head": "مدير الفرع", "manager": "المدير الإقليمي", "regional": "المدير التنفيذي"}.get(
                ev.kind, f"رئيس {DEPT_LABEL.get(ev.department, 'القسم')}"),
            criteria=content["criteria"], scores=content["scores"], notes=content["notes"],
            final=final, grade=grade(final),
            trail=[("قيّمه", ev.evaluator.shown_name, _day(ev.submitted_at) if ev.submitted_at else ""),
                   *([("اعتمده مدير الفرع", ev.manager_by.shown_name, _day(ev.manager_at))]
                     if ev.manager_by_id else []),
                   *([("اعتمده المدير الإقليمي", ev.regional_by.shown_name, _day(ev.regional_at))]
                     if ev.regional_by_id else []),
                   *([] if ev.kind == "regional" else
                     [("اعتمده المدير التنفيذي", ev.approved_by.shown_name if ev.approved_by_id else "",
                       _day(ev.approved_at) if ev.approved_at else "")])],
            reference=reference, issued=_day(now),
        )
        stored = store_blob(user, data, name=f"تقييم الأداء — {ev.employee.shown_name} — {label}.pdf",
                            mime="application/pdf")
        try:
            mail = create_correspondence(
                requester=user, to_ids=[str(ev.employee_id)], cc_ids=[], bcc_ids=[], priority="normal",
                classification="normal", due_date=None, membership_id=None, client_ref=uuid.uuid4(),
                subject=f"تقييم الأداء — {label}",
                body=(f"مرفق تقييم أدائك عن شهر {label}، بعد اعتماده من الإدارة." if ev.kind == "regional" else
                      f"مرفق تقييم أدائك عن شهر {label} في فرع {ev.branch.name}، بعد اعتماده من الإدارة."),
                attachment_ids=[str(stored.id)], send=True,
            )
        except (ValidationError, PermissionDenied):
            raise ValidationError({"detail": "تعذر إرسال المراسلة للموظف — تأكد إن حسابه شغال وإنك تقدر تراسله."})
        ev.file, ev.correspondence, ev.sent_by, ev.sent_at = stored, mail.correspondence, user, now
        ev.save(update_fields=["file", "correspondence", "sent_by", "sent_at", "updated_at"])
    log(actor=user, action="employee_eval_sent", target_type=REF, target_id=ev.id, metadata={"final": final is not None})
    return ev
