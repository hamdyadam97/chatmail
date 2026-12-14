"""«طلب تدقيق» للفروع — business rules (see models.py for the flow).

Read access is participation only: the sender, the branch manager(s) and the
branch accountant (to), and the executives once the deadline passed (cc).
Notes are sealed per event; notifications carry fixed titles only.
"""
import uuid
from datetime import timedelta

from django.db import transaction
from django.db.models import Count, Q, Sum
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.status import HTTP_409_CONFLICT

from apps import vault
from apps.accounts.models import User
from apps.audit.services import log
from apps.authorization.models import UserRoleAssignment
from apps.authorization.services import has_permission
from apps.correspondence.models import CorrespondenceParticipant
from apps.correspondence.services import can_read
from apps.notifications.services import notify
from apps.org.models import Branch

from .models import BranchAccountant, BranchAuditConfig, BranchAuditEvent, BranchAuditRequest

MAX_NOTE = 4000
MAX_FILES = 10
MAX_HOURS = 720
MAX_DEDUCTION_DAYS = 30
REMIND_BEFORE_HOURS = 12
FOLLOW_UP_EVERY = timedelta(hours=24)
DECISIONS = dict(BranchAuditEvent.DECISIONS)
REF = "branch_audit"


class Conflict(APIException):
    status_code = HTTP_409_CONFLICT
    default_detail = "conflict"
    default_code = "conflict"


# --- settings ------------------------------------------------------------------

def config() -> BranchAuditConfig:
    cfg, _ = BranchAuditConfig.objects.get_or_create(pk=1)
    return cfg


def can_manage(user) -> bool:
    """Same administrators as «أنواع الطلبات»."""
    return has_permission(user, "approvals.define", unit=None)


def can_file(user) -> bool:
    return bool(user.is_active) and str(user.id) in {str(i) for i in config().filer_ids}


def _active_roles(**filters):
    now = timezone.now()
    return UserRoleAssignment.objects.filter(user__is_active=True, **filters).filter(
        Q(expires_at__isnull=True) | Q(expires_at__gt=now)
    )


def executive_ids() -> list[str]:
    return sorted({str(u) for u in _active_roles(
        role__code="executive", institute__isnull=True, branch__isnull=True, department__isnull=True,
    ).values_list("user_id", flat=True)})


def is_executive(user) -> bool:
    return str(user.id) in executive_ids()


def can_report(user) -> bool:
    return can_manage(user) or can_file(user) or is_executive(user)


def branch_manager_ids(branch) -> list[str]:
    return sorted({str(u) for u in _active_roles(
        role__code="branch_manager", branch_id=branch.id, department__isnull=True,
    ).values_list("user_id", flat=True)})


def accountant_of(branch):
    row = BranchAccountant.objects.filter(branch=branch, user__is_active=True).select_related("user").first()
    return row.user if row else None


def branch_people(branch) -> list[str]:
    """Who an audit request of this branch goes to: its manager(s) and its accountant."""
    ids = branch_manager_ids(branch)
    acc = accountant_of(branch)
    if acc is not None and str(acc.id) not in ids:
        ids.append(str(acc.id))
    return ids


def save_settings(actor, *, hours=None, filer_ids=None, accountants=None) -> BranchAuditConfig:
    """`accountants`: {branch_id: user_id or None}."""
    if not can_manage(actor):
        raise PermissionDenied("Only the request-type administrators.")
    cfg = config()
    fields = []
    if hours is not None:
        if not (1 <= int(hours) <= MAX_HOURS):
            raise ValidationError({"hours": f"المهلة بين 1 و{MAX_HOURS} ساعة."})
        cfg.hours = int(hours)
        fields.append("hours")
    if filer_ids is not None:
        ids = list(dict.fromkeys(str(i) for i in filer_ids))
        if User.objects.filter(id__in=ids, is_active=True).count() != len(ids):
            raise ValidationError({"filer_ids": "موظف غير موجود أو غير نشط."})
        cfg.filer_ids = ids
        fields.append("filer_ids")
    with transaction.atomic():
        if fields:
            cfg.save(update_fields=[*fields, "updated_at"])
        for branch_id, user_id in (accountants or {}).items():
            branch = Branch.objects.filter(id=branch_id).first()
            if branch is None:
                raise ValidationError({"accountants": "فرع غير موجود."})
            if not user_id:
                BranchAccountant.objects.filter(branch=branch).delete()
                continue
            user = User.objects.filter(id=user_id, is_active=True).first()
            if user is None:
                raise ValidationError({"accountants": "موظف غير موجود أو غير نشط."})
            BranchAccountant.objects.update_or_create(branch=branch, defaults={"user": user})
    log(actor=actor, action="branch_audit_settings", target_type="branch_audit_config", target_id=None,
        metadata={"hours": cfg.hours, "filers": len(cfg.filer_ids), "accountants": len(accountants or {})})
    return cfg


# --- reading ---------------------------------------------------------------------

def get_viewable(user, request_id) -> BranchAuditRequest:
    req = (
        BranchAuditRequest.objects.select_related("correspondence", "branch", "requested_by")
        .filter(id=request_id).first()
    )
    if req is None or not can_read(user, req.correspondence):
        raise PermissionDenied("You cannot view this audit request.")
    return req


def visible_to(user):
    """Requests whose correspondence the user takes part in (or sent)."""
    mine = CorrespondenceParticipant.objects.filter(
        user=user, kind__in=("to", "cc", "bcc"), removed_at__isnull=True,
    ).values("correspondence_id")
    return BranchAuditRequest.objects.filter(
        Q(requested_by=user) | Q(correspondence_id__in=mine)
    ).select_related("correspondence", "branch", "branch__institute", "requested_by")


def responder_ids(req) -> list[str]:
    """The branch side: the request's «إلى» (manager(s) and accountant)."""
    return sorted({
        str(u) for u in CorrespondenceParticipant.objects.filter(
            correspondence=req.correspondence, kind="to", removed_at__isnull=True,
        ).exclude(user_id=req.requested_by_id).values_list("user_id", flat=True)
    })


def _readers(req, ids) -> list[str]:
    """Those of `ids` who take part in the request's correspondence."""
    return sorted({
        str(u) for u in CorrespondenceParticipant.objects.filter(
            correspondence=req.correspondence, user_id__in=list(ids), kind__in=("to", "cc", "bcc"),
            removed_at__isnull=True,
        ).values_list("user_id", flat=True)
    })


def is_overdue(req, now=None) -> bool:
    """Open past its deadline (recorded by the sweep, or simply due)."""
    if req.status != "open":
        return False
    return req.overdue_at is not None or (req.due_at is not None and req.due_at <= (now or timezone.now()))


def can_answer(user, req) -> bool:
    return req.status == "open" and str(user.id) in responder_ids(req)


def can_close(user, req) -> bool:
    return req.status in ("open", "answered") and req.requested_by_id == user.id


def can_return(user, req) -> bool:
    return req.status == "answered" and req.requested_by_id == user.id


def can_decide(user, req) -> bool:
    return req.warnings > 0 and is_executive(user) and can_read(user, req.correspondence)


def event_note(event) -> str:
    if not event.note_enc:
        return ""
    try:
        return vault.open_(bytes(event.note_enc), purpose="branch-audit-note", owner=event.id).decode()
    except vault.VaultError:
        return ""


# --- actions ----------------------------------------------------------------------

def clean_note(text) -> str:
    return str(text or "").strip()[:MAX_NOTE]


def store_files(user, files) -> list:
    """[(data, name, mime)] → sealed StoredFiles (any type, the attachment size limit)."""
    from apps.correspondence.services import store_blob

    files = [f for f in (files or []) if f[0]]
    if len(files) > MAX_FILES:
        raise ValidationError({"files": f"حتى {MAX_FILES} ملفات."})
    return [store_blob(user, data, name=name, mime=mime) for data, name, mime in files]


def _record(req, kind, actor, *, note="", decision="", amount=None, files=()) -> BranchAuditEvent:
    event_id = uuid.uuid4()
    event = BranchAuditEvent.objects.create(
        id=event_id, request=req, kind=kind, actor=actor, decision=decision, amount=amount,
        note_enc=vault.seal(note.encode(), purpose="branch-audit-note", owner=event_id) if note else None,
    )
    if files:
        event.files.set(files)
    return event


def _start_clock(req, now, hours) -> None:
    req.due_at = now + timedelta(hours=hours)
    req.reminded_at = None
    req.overdue_at = None
    req.followed_up_at = None


def _add_reader(req, user_id) -> None:
    """The executive joins the request as a CC reader (participation, like any CC)."""
    from apps.messaging.models import ConversationMember

    corr = req.correspondence
    row = CorrespondenceParticipant.objects.filter(correspondence=corr, user_id=user_id).first()
    if row is None:
        CorrespondenceParticipant.objects.create(correspondence=corr, user_id=user_id, kind="cc")
    elif row.removed_at is not None or row.kind not in ("from", "to", "cc"):
        row.removed_at = None
        row.kind = "cc" if row.kind not in ("from", "to", "cc") else row.kind
        row.save(update_fields=["removed_at", "kind"])
    member, created = ConversationMember.objects.get_or_create(
        conversation_id=corr.thread_id, user_id=user_id,
        defaults={"member_role": "member", "added_by_id": req.requested_by_id},
    )
    if not created and member.removed_at is not None:
        member.removed_at = None
        member.save(update_fields=["removed_at"])


def file_audit(*, requester, branch_id, title: str, note: str, files=()) -> BranchAuditRequest:
    from apps.correspondence.services import create_correspondence, resolve_sender_membership

    if not can_file(requester):
        raise PermissionDenied("Only the employees named for audit requests.")
    branch = Branch.objects.filter(id=branch_id, is_active=True).first() if branch_id else None
    if branch is None:
        raise ValidationError({"branch_id": "اختر الفرع."})
    title = " ".join((title or "").split())[:200]
    if not title:
        raise ValidationError({"title": "اكتب عنوان طلب التدقيق."})
    note = clean_note(note)
    people = [p for p in branch_people(branch) if p != str(requester.id)]
    if not people:
        raise ValidationError({"branch_id": "لا مدير ولا محاسب مسجَّل لهذا الفرع."})
    membership = resolve_sender_membership(requester, None)
    stored = store_files(requester, files)
    hours = config().hours
    now = timezone.now()
    with transaction.atomic():
        result = create_correspondence(
            requester=requester, to_ids=people, cc_ids=[], bcc_ids=[], priority="normal",
            classification="normal", due_date=None, membership_id=membership.id, client_ref=uuid.uuid4(),
            subject=f"طلب تدقيق: {title}", body=note, attachment_ids=[str(f.id) for f in stored], send=True,
        )
        req = BranchAuditRequest(correspondence=result.correspondence, branch=branch, requested_by=requester)
        _start_clock(req, now, hours)
        req.save(force_insert=True)
        _record(req, "filed", requester)
        # The executive director follows every request from the start, and is
        # notified at each step like any «نسخة للعلم» (user decision 2026-12-14).
        execs = [uid for uid in executive_ids() if uid != str(requester.id) and uid not in people]
        for uid in execs:
            _add_reader(req, uid)
    notify(people, "branch_audit_new", ref_type=REF, ref_id=req.id, actor=requester)
    notify(execs, "branch_audit_watch_filed", ref_type=REF, ref_id=req.id, actor=requester)
    log(actor=requester, action="branch_audit_filed", target_type=REF, target_id=req.id,
        metadata={"files": len(stored), "hours": hours, "recipients": len(people)})
    return req


def _with_executives(req, ids, actor) -> list[str]:
    """`ids` plus the executives reading the request (they follow every step), not the actor."""
    return sorted((set(ids) | set(_readers(req, executive_ids()))) - {str(actor.id)})


def _locked(req) -> BranchAuditRequest:
    return BranchAuditRequest.objects.select_for_update(of=("self",)).select_related("correspondence").get(pk=req.pk)


def answer(user, req, *, note: str = "", files=()) -> BranchAuditRequest:
    """«رد الفرع»: the manager or the accountant answers; the clock stops."""
    if not can_answer(user, req):
        raise PermissionDenied("Only the branch's manager or accountant, while it is open.")
    note = clean_note(note)
    if not note and not any(f[0] for f in (files or [])):
        raise ValidationError({"note": "اكتب الرد أو أرفق ملفًا."})
    stored = store_files(user, files)
    with transaction.atomic():
        req = _locked(req)
        if req.status != "open":
            raise Conflict("تم الرد على الطلب بالفعل.")
        req.status, req.answered_at = "answered", timezone.now()
        req.save(update_fields=["status", "answered_at"])
        _record(req, "answered", user, note=note, files=stored)
    to = {str(req.requested_by_id)} | set(_readers(req, executive_ids()))
    to.discard(str(user.id))
    notify(sorted(to), "branch_audit_answered", ref_type=REF, ref_id=req.id, actor=user)
    log(actor=user, action="branch_audit_answered", target_type=REF, target_id=req.id,
        metadata={"note": bool(note), "files": len(stored), "late": req.warnings > 0})
    return req


def close(user, req, *, note: str = "") -> BranchAuditRequest:
    """The sender accepts the answer (or ends the request) — «أُغلق»."""
    if not can_close(user, req):
        raise PermissionDenied("Only the sender, while it is not closed.")
    note = clean_note(note)
    with transaction.atomic():
        req = _locked(req)
        if req.status == "closed":
            raise Conflict("الطلب مغلق بالفعل.")
        req.status, req.closed_at = "closed", timezone.now()
        req.save(update_fields=["status", "closed_at"])
        _record(req, "closed", user, note=note)
    notify(_with_executives(req, responder_ids(req), user), "branch_audit_closed", ref_type=REF, ref_id=req.id, actor=user)
    log(actor=user, action="branch_audit_closed", target_type=REF, target_id=req.id, metadata={"note": bool(note)})
    return req


def return_to_branch(user, req, *, note: str) -> BranchAuditRequest:
    """The answer is not enough: back to the branch with a note, a new deadline."""
    if not can_return(user, req):
        raise PermissionDenied("Only the sender, once the branch answered.")
    note = clean_note(note)
    if not note:
        raise ValidationError({"note": "اكتب ما المطلوب من الفرع."})
    hours = config().hours
    with transaction.atomic():
        req = _locked(req)
        if req.status != "answered":
            raise Conflict("الطلب ليس بانتظار المراجعة.")
        req.status = "open"
        _start_clock(req, timezone.now(), hours)
        req.save(update_fields=["status", "due_at", "reminded_at", "overdue_at", "followed_up_at"])
        _record(req, "returned", user, note=note)
    notify(_with_executives(req, responder_ids(req), user), "branch_audit_returned", ref_type=REF, ref_id=req.id, actor=user)
    log(actor=user, action="branch_audit_returned", target_type=REF, target_id=req.id, metadata={"hours": hours})
    return req


def decide(user, req, *, decision: str, amount=None, note: str = "") -> BranchAuditRequest:
    """The executive director's decision on a late branch: recorded on the
    request and sent to the branch and the sender. «مهلة إضافية» starts a new
    deadline (open requests only)."""
    if not can_decide(user, req):
        raise PermissionDenied("Only the executive director, once the deadline passed.")
    if decision not in DECISIONS:
        raise ValidationError({"decision": "اختر القرار."})
    note = clean_note(note)
    if decision == "deduction":
        if amount is None or not (1 <= int(amount) <= MAX_DEDUCTION_DAYS):
            raise ValidationError({"amount": f"عدد أيام الخصم بين 1 و{MAX_DEDUCTION_DAYS}."})
        amount = int(amount)
    elif decision == "extension":
        if amount is None or not (1 <= int(amount) <= MAX_HOURS):
            raise ValidationError({"amount": f"المهلة الإضافية بين 1 و{MAX_HOURS} ساعة."})
        amount = int(amount)
    else:
        amount = None
    with transaction.atomic():
        req = _locked(req)
        if decision == "extension":
            if req.status != "open":
                raise Conflict("رد الفرع بالفعل — لا حاجة لمهلة إضافية.")
            _start_clock(req, timezone.now(), amount)
            req.save(update_fields=["due_at", "reminded_at", "overdue_at", "followed_up_at"])
        _record(req, "decision", user, note=note, decision=decision, amount=amount)
    to = _with_executives(req, set(responder_ids(req)) | {str(req.requested_by_id)}, user)
    notify(to, "branch_audit_decision", ref_type=REF, ref_id=req.id, actor=user)
    log(actor=user, action="branch_audit_decision", target_type=REF, target_id=req.id,
        metadata={"decision": decision, "amount": amount, "note": bool(note)})
    return req


# --- the hourly sweep (from correspondence-reminders.service) ----------------------

def sweep(now=None) -> dict:
    """Remind the branch before its deadline; at the deadline record a
    «إنذار», add the executives and ask them to decide; then once a day,
    while it stays unanswered, tell them it is still not done. Idempotent."""
    now = now or timezone.now()
    hours = config().hours
    counts = {"reminded": 0, "overdue": 0, "followed_up": 0, "executives_added": 0}
    open_ = BranchAuditRequest.objects.filter(status="open", due_at__isnull=False)

    # Every executive reads every request (those filed before this rule, or
    # before they became executive, too).
    for uid in executive_ids():
        present = CorrespondenceParticipant.objects.filter(
            user_id=uid, removed_at__isnull=True, kind__in=("from", "to", "cc", "bcc"),
        ).values("correspondence_id")
        for req in BranchAuditRequest.objects.exclude(correspondence_id__in=present).exclude(requested_by_id=uid).select_related("correspondence"):
            with transaction.atomic():
                _add_reader(req, uid)
            counts["executives_added"] += 1

    lead = timedelta(hours=min(REMIND_BEFORE_HOURS, hours / 2))
    for req in open_.filter(due_at__gt=now, due_at__lte=now + lead, reminded_at__isnull=True).select_related("correspondence"):
        if BranchAuditRequest.objects.filter(pk=req.pk, reminded_at__isnull=True).update(reminded_at=now):
            notify(responder_ids(req), "branch_audit_due", ref_type=REF, ref_id=req.id)
            counts["reminded"] += 1

    execs = executive_ids()
    for pk in list(open_.filter(due_at__lte=now, overdue_at__isnull=True).values_list("pk", flat=True)):
        with transaction.atomic():
            req = BranchAuditRequest.objects.select_for_update(of=("self",)).select_related("correspondence").get(pk=pk)
            if not is_overdue(req, now) or req.overdue_at is not None:
                continue
            req.overdue_at = req.followed_up_at = now
            req.warnings += 1
            req.save(update_fields=["overdue_at", "followed_up_at", "warnings"])
            _record(req, "overdue", None)
            for uid in execs:
                _add_reader(req, uid)
        branch_side = set(responder_ids(req)) | {str(req.requested_by_id)}
        notify(execs, "branch_audit_escalated", ref_type=REF, ref_id=req.id)
        notify(sorted(branch_side - set(execs)), "branch_audit_overdue", ref_type=REF, ref_id=req.id)
        log(actor=None, action="branch_audit_overdue", target_type=REF, target_id=req.id,
            metadata={"warnings": req.warnings, "executives": len(execs)})
        counts["overdue"] += 1

    for req in open_.filter(overdue_at__isnull=False, followed_up_at__lte=now - FOLLOW_UP_EVERY).select_related("correspondence"):
        if BranchAuditRequest.objects.filter(pk=req.pk, followed_up_at=req.followed_up_at).update(followed_up_at=now):
            notify(sorted(set(_readers(req, execs)) | set(responder_ids(req))), "branch_audit_still_open", ref_type=REF, ref_id=req.id)
            counts["followed_up"] += 1
    return counts


# --- report ---------------------------------------------------------------------------

def report(user, *, start, end) -> list[dict]:
    """Per branch, for [start, end): requests sent, still open, warnings,
    and the executive's decisions — counts only, no content."""
    if not can_report(user):
        raise PermissionDenied("Only the executives, the senders and the administrators.")
    rows: dict[str, dict] = {}

    def row(branch):
        key = str(branch.id)
        if key not in rows:
            rows[key] = {
                "branch": {"id": key, "name": branch.name, "institute": branch.institute.name},
                "sent": 0, "open": 0, "answered": 0, "closed": 0, "warnings": 0,
                "decisions": {k: 0 for k in DECISIONS}, "deduction_days": 0,
            }
        return rows[key]

    for item in (BranchAuditRequest.objects.filter(created_at__gte=start, created_at__lt=end)
                 .values("branch_id", "status").annotate(n=Count("id"))):
        r = row(Branch.objects.select_related("institute").get(id=item["branch_id"]))
        r["sent"] += item["n"]
        r[item["status"]] += item["n"]
    events = BranchAuditEvent.objects.filter(created_at__gte=start, created_at__lt=end, kind__in=("overdue", "decision"))
    for item in events.values("request__branch_id", "kind", "decision").annotate(n=Count("id"), days=Sum("amount")):
        r = row(Branch.objects.select_related("institute").get(id=item["request__branch_id"]))
        if item["kind"] == "overdue":
            r["warnings"] += item["n"]
        else:
            r["decisions"][item["decision"]] += item["n"]
            if item["decision"] == "deduction":
                r["deduction_days"] += item["days"] or 0
    return sorted(rows.values(), key=lambda r: (-r["warnings"], -r["sent"], r["branch"]["name"]))
