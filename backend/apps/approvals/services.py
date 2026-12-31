"""Approval workflow engine (prompt §11; docs/phase1/04-erd.md §4.2 ح).

Rules enforced here:
  * Only the sender of a SENT correspondence opens a request on it; at most
    one pending request per correspondence.
  * Every approver must be a live to/cc participant (they already read the
    correspondence) and cannot be the requester. The engine never widens
    who can read anything.
  * Steps run in order; a step of type ``all`` needs every slot approved, an
    ``any`` step needs one. Reject ends the request; return hands it back to
    the requester, who may resubmit it (resubmit()). Defer keeps it with the
    approver. Every action is a timeline row (ApprovalEvent) with an optional
    sealed note, and the requester is notified of each outcome.
  * A decision is recorded server-side with the SHA-256 of the content the
    request was opened on (which version was approved). Duplicate decisions
    are impossible (UNIQUE(step, slot_user)).
  * Delegation is temporary and transfers decision authority only — the
    delegate must be a participant in their own right.
"""
import base64
import hashlib
import json
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError
from rest_framework.status import HTTP_409_CONFLICT

from apps.accounts.models import User
from apps.audit.services import log
from apps.authorization.models import UserRoleAssignment
from apps.authorization.services import has_permission
from apps.correspondence.models import Correspondence, CorrespondenceParticipant
from apps.correspondence.services import add_cc_reader, can_read, correspondence_content
from apps.notifications.services import notify

from . import worktime
from .models import (
    ApprovalDecision,
    ApprovalDelegation,
    ApprovalEvent,
    ApprovalRequest,
    ApprovalRequestStep,
    ApprovalStepApprover,
    ApprovalWorkflow,
    ExecutionReceipt,
    ExecutionReceiptCorrection,
    ExecutionReceiptView,
)

MAX_STEPS = 10
MAX_APPROVERS_PER_STEP = 20
MAX_DELEGATION = timedelta(days=90)

class Conflict(APIException):
    status_code = HTTP_409_CONFLICT
    default_detail = "conflict"
    default_code = "conflict"


def b64(raw: bytes) -> str:
    return base64.b64encode(bytes(raw)).decode("ascii")


def content_hash_of(correspondence) -> bytes:
    content = correspondence_content(correspondence) or {}
    return hashlib.sha256(json.dumps(content, sort_keys=True, ensure_ascii=False).encode()).digest()


# --- visibility -----------------------------------------------------------------

def get_viewable(user, request_id) -> ApprovalRequest:
    """Visible to whoever can read the correspondence (participants), and to
    nobody else — same 403 for unknown and forbidden ids."""
    req = (
        ApprovalRequest.objects.select_related("correspondence", "requested_by")
        .filter(id=request_id)
        .first()
    )
    if req is None or not can_read(user, req.correspondence):
        raise PermissionDenied("You cannot view this approval request.")
    return req


def _participant_ids(correspondence) -> set[str]:
    return {
        str(u)
        for u in CorrespondenceParticipant.objects.filter(
            correspondence=correspondence, kind__in=("to", "cc"), removed_at__isnull=True
        ).values_list("user_id", flat=True)
    }


# --- step specs --------------------------------------------------------------------

def _resolve_selector(selector: dict, correspondence) -> list[str]:
    return _resolve_for_membership(selector, correspondence.sender_membership)


def _resolve_for_membership(selector: dict, membership) -> list[str]:
    """Approver ids for one selector, relative to the requester's unit.
    scope "central" = a centrally assigned role (the executive, the admin)."""
    if "user" in selector:
        return [str(selector["user"])]
    role = selector.get("role")
    scope = selector.get("scope")
    filters = {"role__code": role, "user__is_active": True}
    if scope == "central":
        filters.update(institute__isnull=True, branch__isnull=True, department__isnull=True)
    elif scope == "sender_institute":
        filters.update(institute_id=membership.institute_id, branch__isnull=True, department__isnull=True)
    elif scope == "sender_branch" and membership.branch_id:
        filters.update(branch_id=membership.branch_id, department__isnull=True)
    elif scope == "sender_department" and membership.department_id:
        filters.update(department_id=membership.department_id)
    else:
        return []
    now = timezone.now()
    return [
        str(u)
        for u in UserRoleAssignment.objects.filter(**filters)
        .filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now))
        .values_list("user_id", flat=True)
        .distinct()
    ]


def validate_step_specs(steps) -> list[dict]:
    if not isinstance(steps, list) or not (1 <= len(steps) <= MAX_STEPS):
        raise ValidationError({"steps": f"بين 1 و{MAX_STEPS} خطوات."})
    out = []
    for i, step in enumerate(steps, start=1):
        step_type = step.get("type", "all")
        if step_type not in ("all", "any"):
            raise ValidationError({"steps": f"الخطوة {i}: النوع all أو any."})
        ids = [str(x) for x in step.get("approver_ids", [])]
        if not (1 <= len(ids) <= MAX_APPROVERS_PER_STEP) or len(ids) != len(set(ids)):
            raise ValidationError({"steps": f"الخطوة {i}: معتمدون غير صالحين."})
        out.append({"type": step_type, "approver_ids": ids})
    return out


def _steps_from_workflow(workflow, correspondence, requester=None) -> list[dict]:
    """The type's steps for this correspondence. The requester never approves
    their own request (user decision 2026-11-28): they leave every step, and a
    step that was theirs alone (e.g. the branch manager filing a request whose
    first step is the branch manager) is skipped — the next level decides."""
    me = str(requester.id) if requester is not None else None
    steps = []
    for tpl in workflow.steps.order_by("step_order"):
        ids: list[str] = []
        for selector in tpl.approver_selectors:
            ids.extend(i for i in _resolve_selector(selector, correspondence) if i not in ids)
        if not ids:
            raise ValidationError({"workflow": f"تعذر تحديد معتمدي الخطوة {tpl.step_order} لهذه المراسلة."})
        ids = [i for i in ids if i != me]
        if not ids:
            continue
        steps.append({"type": tpl.step_type, "approver_ids": ids[:MAX_APPROVERS_PER_STEP]})
    if not steps:
        raise ValidationError({"workflow_id": "أنت المعتمد الوحيد لهذا النوع — لا يعتمد أحد طلبه بنفسه."})
    return validate_step_specs(steps)


# --- create ------------------------------------------------------------------------------

def create_request(*, requester, correspondence, steps=None, workflow_id=None, watchers=None) -> ApprovalRequest:
    if correspondence.sender_id != requester.id:
        raise PermissionDenied("Only the sender can request approval of this correspondence.")
    if correspondence.status != "sent":
        raise ValidationError({"correspondence_id": "يجب أن تكون المراسلة مرسلة وغير مغلقة."})
    workflow = None
    if workflow_id:
        workflow = ApprovalWorkflow.objects.filter(id=workflow_id, is_active=True).first()
        if workflow is None:
            raise ValidationError({"workflow_id": "مسار غير معروف أو غير مفعّل."})
        specs = _steps_from_workflow(workflow, correspondence, requester)
    else:
        specs = validate_step_specs(steps)

    participants = _participant_ids(correspondence)
    everyone = {uid for s in specs for uid in s["approver_ids"]}
    if str(requester.id) in everyone:
        raise ValidationError({"steps": "لا يعتمد مقدّم الطلب طلبه بنفسه."})
    outsiders = sorted(everyone - participants)
    if outsiders:
        raise ValidationError(
            {
                "steps": "كل معتمد يجب أن يكون مستلمًا (إلى/نسخة) للمراسلة ليطّلع على محتواها المشفّر.",
                "not_participants": outsiders,
            }
        )
    active = set(
        str(u) for u in User.objects.filter(id__in=everyone, is_active=True).values_list("id", flat=True)
    )
    if active != everyone:
        raise ValidationError({"steps": "معتمد غير نشط."})

    try:
        with transaction.atomic():
            req = ApprovalRequest.objects.create(
                workflow=workflow,
                workflow_version=workflow.version if workflow else None,
                correspondence=correspondence,
                content_hash=content_hash_of(correspondence),
                requested_by=requester,
                executor=workflow.executor if workflow and workflow.executor_id and workflow.executor.is_active else None,
                watchers=list(watchers or []),
            )
            for order, spec in enumerate(specs, start=1):
                step = ApprovalRequestStep.objects.create(
                    request=req,
                    step_order=order,
                    step_type=spec["type"],
                    status="active" if order == 1 else "waiting",
                )
                ApprovalStepApprover.objects.bulk_create(
                    [ApprovalStepApprover(step=step, user_id=uid) for uid in spec["approver_ids"]]
                )
            _notify_step(req, 1)
            _notify_executives_early(req)
            add_executor_reader(req)
            add_observers(req, involved=everyone)
    except IntegrityError:
        raise Conflict("يوجد طلب اعتماد قائم لهذه المراسلة.")
    log(
        actor=requester,
        action="approval_requested",
        target_type="approval_request",
        target_id=req.id,
        metadata={"correspondence_id": str(correspondence.id), "steps": len(specs)},
    )
    return req


def _notify_step(req, step_order) -> None:
    """Tell the step's approvers who have not decided yet (this round)."""
    step = req.steps.get(step_order=step_order)
    decided = {str(u) for u in step.decisions.filter(round=req.round).values_list("slot_user_id", flat=True)}
    approvers = [str(a.user_id) for a in step.approvers.all() if str(a.user_id) not in decided]
    now = timezone.now()
    delegates = [
        str(d.delegate_id)
        for d in active_delegations(now).filter(delegator_id__in=approvers)
        if can_read(d.delegate, req.correspondence)
    ]
    notify(approvers + delegates, "approval_requested", ref_type="approval_request", ref_id=req.id, actor=req.requested_by)


# --- the executive decides directly (user decision 2026-11-24) ----------------------------------
#
# The executive (central `executive` role) who is an approver of a LATER step
# sees the request from the start and may approve or reject it right away:
# the earlier open steps are closed as "skipped" (timeline + their approvers
# are told), and the executive's own step is decided as usual (signed, for a
# signed request). Waiting for the direct manager stays the default.

OVERRIDE_ROLE = "executive"
# «إعادة للمراجعة» too (user decision 2026-12-29): back to the requester, and
# their resubmission comes straight back to the executive's step.
OVERRIDE_DECISIONS = ("approved", "rejected", "returned")


def _executive_assignments():
    now = timezone.now()
    return UserRoleAssignment.objects.filter(
        user__is_active=True, role__code=OVERRIDE_ROLE,
        institute__isnull=True, branch__isnull=True, department__isnull=True,
    ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now))


def is_executive(user) -> bool:
    return _executive_assignments().filter(user=user).exists()


def early_step(user, req):
    """The executive's own later step they may decide now (earlier steps still
    open), or None. Own slot only — not through a delegation."""
    if req.status != "pending" or not is_executive(user):
        return None
    decided = set(req.decisions.filter(round=req.round, slot_user=user).values_list("step_id", flat=True))
    for step in req.steps.filter(
        step_order__gt=req.current_step_order, status="waiting", approvers__user=user
    ).order_by("step_order"):
        if step.id not in decided:
            return step
    return None


def _notify_executives_early(req) -> None:
    later = {
        str(u) for u in ApprovalStepApprover.objects.filter(
            step__request=req, step__step_order__gt=req.current_step_order, step__status="waiting"
        ).values_list("user_id", flat=True)
    }
    execs = [u for u in User.objects.filter(id__in=later) if is_executive(u)]
    if execs:
        notify([u.id for u in execs], "approval_awaiting_manager", ref_type="approval_request", ref_id=req.id,
               actor=req.requested_by)


def _skip_to(req, step, user) -> list[str]:
    """Close the open steps before `step` as skipped and make `step` current.
    Returns who was waiting in the skipped steps (to tell them)."""
    skipped = list(req.steps.filter(step_order__lt=step.step_order, status__in=("active", "waiting")).order_by("step_order"))
    decided = {(d.step_id, str(d.slot_user_id)) for d in req.decisions.filter(round=req.round)}
    waiting = [
        str(a.user_id)
        for s in skipped for a in s.approvers.all()
        if (s.id, str(a.user_id)) not in decided
    ]
    for s in skipped:
        s.status = "skipped"
        s.save(update_fields=["status"])
        s.approvers.update(deferred_at=None)
        _record(req, "skipped", user, s.step_order)
    step.status = "active"
    step.save(update_fields=["status"])
    req.current_step_order = step.step_order
    req.save(update_fields=["current_step_order"])
    return list(dict.fromkeys(waiting))


# --- delegation ------------------------------------------------------------------------------

def active_delegations(now=None):
    now = now or timezone.now()
    return ApprovalDelegation.objects.filter(
        revoked_at__isnull=True, starts_at__lte=now, ends_at__gt=now
    ).select_related("delegate", "delegator")


def create_delegation(*, delegator, delegate_id, starts_at, ends_at) -> ApprovalDelegation:
    delegate = User.objects.filter(id=delegate_id, is_active=True).first()
    if delegate is None or delegate.id == delegator.id:
        raise ValidationError({"delegate_id": "مفوَّض غير صالح."})
    if ends_at <= starts_at or ends_at - starts_at > MAX_DELEGATION:
        raise ValidationError({"ends_at": "مدة التفويض يجب أن تكون موجبة ولا تتجاوز 90 يومًا."})
    if ends_at <= timezone.now():
        raise ValidationError({"ends_at": "نهاية التفويض في الماضي."})
    d = ApprovalDelegation.objects.create(
        delegator=delegator, delegate=delegate, starts_at=starts_at, ends_at=ends_at
    )
    log(
        actor=delegator,
        action="approval_delegation_created",
        target_type="approval_delegation",
        target_id=d.id,
        metadata={"delegate_id": str(delegate.id), "ends_at": ends_at.isoformat()},
    )
    return d


def revoke_delegation(user, delegation_id) -> ApprovalDelegation:
    d = ApprovalDelegation.objects.filter(id=delegation_id, delegator=user).first()
    if d is None:
        raise PermissionDenied("Not your delegation.")
    if d.revoked_at is None:
        d.revoked_at = timezone.now()
        d.save(update_fields=["revoked_at"])
        log(actor=user, action="approval_delegation_revoked", target_type="approval_delegation", target_id=d.id)
    return d


# --- deciding ------------------------------------------------------------------------------------

def current_step(req):
    return req.steps.filter(step_order=req.current_step_order).first()


def available_slot(user, req, step=None):
    """(slot_user_id, delegation) the user may fill now in the active step, or None."""
    if req.status != "pending":
        return None
    step = step or current_step(req)
    if step is None or step.status != "active":
        return None
    decided = {str(u) for u in step.decisions.filter(round=req.round).values_list("slot_user_id", flat=True)}
    slots = [str(u) for u in step.approvers.values_list("user_id", flat=True) if str(u) not in decided]
    if str(user.id) in slots:
        return str(user.id), None
    for d in active_delegations().filter(delegate=user, delegator_id__in=slots):
        return str(d.delegator_id), d
    return None


DECISIONS = ("approved", "rejected", "returned")


def is_signed_request(req) -> bool:
    return bool(req.source_file_id and req.workflow_id and req.workflow.signable)


MAX_NOTE = 1000


def clean_note(text) -> str:
    return str(text or "").strip()[:MAX_NOTE]


def _record(req, kind, actor, step_order, *, on_behalf_of=None, note="") -> ApprovalEvent:
    """One timeline row; the note is sealed to it."""
    import uuid as _uuid

    from apps import vault

    event_id = _uuid.uuid4()
    return ApprovalEvent.objects.create(
        id=event_id, request=req, round=req.round, step_order=step_order, kind=kind, actor=actor,
        on_behalf_of_id=on_behalf_of,
        note_enc=vault.seal(note.encode(), purpose="approval-note", owner=event_id) if note else None,
    )


COMMENT_MAX_FILES = 5  # on one comment or reply


def comment(user, req, *, text: str, reply_to=None, files=()) -> ApprovalEvent:
    """A comment on the request, or a reply to a note in its timeline — by
    anyone who can read the request (requester, approvers). The text is sealed
    like any note; the notification carries only a fixed title. Up to
    ``COMMENT_MAX_FILES`` files ([(bytes, name, mime)]); a file alone is a comment."""
    from apps.correspondence.services import store_blob

    text = clean_note(text)
    files = [f for f in (files or []) if f[0]]
    if len(files) > COMMENT_MAX_FILES:
        raise ValidationError({"files": f"حتى {COMMENT_MAX_FILES} ملفات في التعليق."})
    if not text and not files:
        raise ValidationError({"text": "اكتب التعليق أو أرفق ملفًا."})
    if req.status == "cancelled":
        raise Conflict("الطلب ملغى.")
    parent = None
    if reply_to:
        parent = ApprovalEvent.objects.filter(id=reply_to, request=req).select_related("actor").first()
        if parent is None:
            raise ValidationError({"reply_to": "الملاحظة غير موجودة في هذا الطلب."})
        if parent.reply_to_id:  # one level: a reply to a reply joins the same thread
            parent = parent.reply_to
    with transaction.atomic():
        event = _record(req, "comment", user, req.current_step_order or 1, note=text)
        if parent is not None:
            event.reply_to = parent
            event.save(update_fields=["reply_to"])
        if files:
            event.files.set([store_blob(user, data, name=name, mime=mime) for data, name, mime in files])
        approvers = set(
            ApprovalStepApprover.objects.filter(step__request=req).values_list("user_id", flat=True)
        )
        if parent is not None:
            # The note's author, the requester, and whoever already replied there.
            to = {parent.actor_id, req.requested_by_id, *parent.replies.values_list("actor_id", flat=True)}
            kind = "approval_comment_reply"
        else:
            to = {req.requested_by_id, *approvers}
            if req.executor_id and req.status in ("approved", "completed"):
                to.add(req.executor_id)
            if req.auditor_id and req.audit_state:
                to.add(req.auditor_id)
            kind = "approval_comment"
        to.discard(user.id)
        if to:
            notify(sorted(to, key=str), kind, ref_type="approval_request", ref_id=req.id, actor=user)
    log(actor=user, action="approval_commented", target_type="approval_request", target_id=req.id,
        metadata={"reply": parent is not None, "files": len(files)})
    return event


def event_note(event) -> str:
    from apps import vault

    if not event.note_enc:
        return ""
    try:
        return vault.open_(bytes(event.note_enc), purpose="approval-note", owner=event.id).decode()
    except vault.VaultError:
        return ""


def _file_placements(req, files) -> list[tuple]:
    """For each «للتوقيع» attachment: (row, page, position) from the
    approver's choices [{id, page, x?, y?}] — every one must have a page."""
    chosen = {str(f.get("id")): f for f in (files or []) if isinstance(f, dict)}
    out = []
    for row in req.files.filter(kind="sign").select_related("source_file", "signed_file"):
        f = chosen.get(str(row.id))
        if not f or f.get("page") in (None, ""):
            raise ValidationError({"files": "اختر صفحة التوقيع في كل ملف «للتوقيع»."})
        pos = None
        if f.get("x") is not None and f.get("y") is not None:
            try:
                pos = (float(f["x"]), float(f["y"]))
            except (TypeError, ValueError):
                raise ValidationError({"files": "مكان التوقيع غير صالح."})
        out.append((row, f.get("page"), pos))
    return out


def decide(*, user, request_id, decision: str, password: str | None = None, page=None,
           position: tuple[float, float] | None = None, note: str = "", files=None) -> ApprovalDecision:
    req = get_viewable(user, request_id)
    if decision not in DECISIONS:
        raise ValidationError({"decision": "قرار غير معروف."})
    note = clean_note(note)
    signing = decision == "approved" and is_signed_request(req)
    if signing:
        # Approving a signed request stamps the saved signature: confirm it is the approver.
        if not user.check_password(password or ""):
            raise ValidationError({"password": "كلمة المرور غير صحيحة."})
        if signature_png(user) is None:
            raise ValidationError({"signature": "احفظ توقيعك أولًا."})
        if page in (None, ""):
            raise ValidationError({"page": "اختر الصفحة التي توقّع عليها."})
        _file_placements(req, files)
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if req.status != "pending":
            raise Conflict("الطلب ليس قيد الاعتماد.")
        step = current_step(req)
        slot = available_slot(user, req, step)
        skipped_waiting: list[str] = []
        overridden = False
        if slot is None:
            early = early_step(user, req)
            if early is None:
                raise PermissionDenied("You are not an approver of the current step (or already decided).")
            if decision not in OVERRIDE_DECISIONS:
                raise ValidationError({"decision": "للمدير التنفيذي قبل وصول دوره: اعتماد أو إعادة للمراجعة أو رفض فقط."})
            skipped_waiting = _skip_to(req, early, user)
            step, slot, overridden = early, (str(user.id), None), True
        slot_user_id, delegation = slot
        code = None
        placements = []
        if signing:
            page = _checked_page(req, page)
            placements = [(doc, _checked_page(doc, p), pos) for doc, p, pos in _file_placements(req, files)]
            code = _new_verify_code()
        try:
            with transaction.atomic():
                row = ApprovalDecision.objects.create(
                    request=req,
                    step=step,
                    slot_user_id=slot_user_id,
                    approver=user,
                    delegation=delegation,
                    decision=decision,
                    content_hash=req.content_hash,
                    verify_code=code,
                    signed_page=page if signing else None,
                    round=req.round,
                )
        except IntegrityError:
            raise Conflict("سبق اتخاذ قرار في هذه الخانة.")
        if signing:
            _sign(req, user, delegation, page, code, position)
            for doc, p, pos in placements:
                _sign(req, user, delegation, p, code, pos, doc=doc)
        step.approvers.filter(user_id=slot_user_id).update(deferred_at=None)
        _record(req, decision, user, step.step_order,
                on_behalf_of=slot_user_id if delegation is not None else None, note=note)
        _advance(req, step, row)
        if skipped_waiting:
            notify(skipped_waiting, "approval_overridden", ref_type="approval_request", ref_id=req.id, actor=user)

    log(
        actor=user,
        action="approval_decided",
        target_type="approval_request",
        target_id=req.id,
        metadata={
            "decision": row.decision,
            "step_order": step.step_order,
            "delegated": delegation is not None,
            "signed": signing,
            "files_signed": len(placements),
            "note": bool(note),
            "overridden": overridden,
            "skipped": len(skipped_waiting),
        },
    )
    return row


def defer(*, user, request_id, note: str = "") -> ApprovalRequest:
    """«تأجيل»: the approver keeps the request and decides later; the
    requester is told (the optional note shows on the request page)."""
    req = get_viewable(user, request_id)
    note = clean_note(note)
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if req.status != "pending":
            raise Conflict("الطلب ليس قيد الاعتماد.")
        step = current_step(req)
        slot = available_slot(user, req, step)
        if slot is None:
            raise PermissionDenied("You are not an approver of the current step (or already decided).")
        slot_user_id, delegation = slot
        step.approvers.filter(user_id=slot_user_id).update(deferred_at=timezone.now())
        _record(req, "deferred", user, step.step_order,
                on_behalf_of=slot_user_id if delegation is not None else None, note=note)
        notify([req.requested_by_id], "approval_deferred", ref_type="approval_request", ref_id=req.id, actor=user)
    log(actor=user, action="approval_deferred", target_type="approval_request", target_id=req.id,
        metadata={"step_order": step.step_order, "delegated": delegation is not None, "note": bool(note)})
    return req


# --- signed requests (user decision 2026-11-21) -----------------------------------------------

ROLE_PRIORITY = ["executive", "sys_admin", "regional_manager", "branch_manager"]


def _role_label(user) -> str:
    from apps.authorization.services import active_assignments

    roles = {a.role.code: a.role.name_ar for a in active_assignments(user)}
    for code in ROLE_PRIORITY:
        if code in roles:
            return roles[code]
    return next(iter(roles.values()), "")


def signature_png(user) -> bytes | None:
    from apps import vault

    from .models import UserSignature

    row = UserSignature.objects.filter(user=user).first()
    if row is None:
        return None
    try:
        return vault.open_(bytes(row.image_enc), purpose="signature", owner=user.id)
    except vault.VaultError:
        return None


def save_signature(user, data: bytes) -> None:
    from apps import vault

    from . import signing
    from .models import UserSignature

    png = signing.clean_signature(data)
    UserSignature.objects.update_or_create(
        user=user, defaults={"image_enc": vault.seal(png, purpose="signature", owner=user.id)}
    )
    log(actor=user, action="signature_saved", target_type="user", target_id=user.id)


def delete_signature(user) -> None:
    from .models import UserSignature

    if UserSignature.objects.filter(user=user).delete()[0]:
        log(actor=user, action="signature_deleted", target_type="user", target_id=user.id)


def ensure_page_count(req) -> int:
    """Pages of the request's document — or of an ApprovalRequestFile
    (same fields) — counted once for older requests."""
    if req.page_count == 0 and req.source_file_id:
        from apps.correspondence.services import read_blob

        from . import signing

        req.page_count = signing.page_count(read_blob(req.source_file))
        req.save(update_fields=["page_count"])
    return req.page_count


# Verification codes: no 0/O, 1/I/L — easy to read off paper and type.
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"


def _new_verify_code() -> str:
    import secrets

    while True:
        raw = "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
        code = f"{raw[:4]}-{raw[4:]}"
        if not ApprovalDecision.objects.filter(verify_code=code).exists():
            return code


def normalize_code(text: str) -> str:
    raw = "".join(ch for ch in (text or "").upper() if ch.isalnum())
    return f"{raw[:4]}-{raw[4:8]}" if len(raw) == 8 else ""


def verify_signature(user, code: str) -> dict:
    """What a printed code proves: who signed which request, when, on which
    page — never the content. Any signed-in employee may check."""
    code = normalize_code(code)
    d = (ApprovalDecision.objects.filter(verify_code=code).select_related(
        "approver", "slot_user", "request__correspondence", "request__workflow", "request__requested_by"
    ).first() if code else None)
    log(actor=user, action="signature_verified", target_type="approval_decision",
        target_id=d.id if d else None, metadata={"valid": d is not None})
    if d is None:
        return {"valid": False}
    r = d.request
    return {
        "valid": True,
        "code": code,
        "signer": d.approver.shown_name,
        "on_behalf_of": d.slot_user.shown_name if d.delegation_id else None,
        "signed_at": d.decided_at.isoformat(),
        "page": d.signed_page,
        "request_type": r.workflow.name if r.workflow_id else None,
        "reference_number": r.correspondence.reference_number,
        "requested_by": r.requested_by.shown_name,
        "request_status": r.status,
        # The document was replaced after this signature (a later round): an older copy.
        "superseded": d.round != r.round,
    }


def _checked_page(req, page) -> int:
    pages = ensure_page_count(req)
    try:
        page = int(page)
    except (TypeError, ValueError):
        raise ValidationError({"page": "اختر الصفحة التي توقّع عليها."})
    if not 1 <= page <= pages:
        raise ValidationError({"page": f"اختر صفحة من 1 إلى {pages}."})
    return page


def _taken_boxes(req, page: int, width: float, height: float, on_page: dict) -> list[dict]:
    """Boxes already on `page`: the recorded ones, plus those stamped before
    positions were recorded (they sit in the bottom slots, in order)."""
    from . import signing

    boxes = [b for b in (req.signature_boxes or []) if b.get("page") == page]
    legacy = max(0, on_page.get(str(page), 0) - len(boxes))
    for slot in range(legacy):
        col, row = slot % signing.PER_ROW, slot // signing.PER_ROW
        boxes.append({"page": page, "w": signing.BOX_W, "h": signing.BOX_H,
                      "x": width - signing.MARGIN - (col + 1) * signing.BOX_W - col * signing.GAP,
                      "y": height - signing.MARGIN - (row + 1) * signing.BOX_H - row * signing.GAP})
    return boxes


def _sign(req, user, delegation, page, code, position=None, doc=None) -> None:
    """Stamp `user`'s signature on page `page` of the request's document
    (inside decide()), where they placed it or in the first free bottom slot.
    `doc`: a «للتوقيع» attachment (ApprovalRequestFile) instead of the main one."""
    from apps.correspondence.services import file_meta, read_blob, store_blob

    from . import signing

    doc = doc if doc is not None else req
    pages = ensure_page_count(doc)
    on_page = dict(doc.page_signatures or {})
    if not on_page and doc.signature_count:
        on_page = {str(pages): doc.signature_count}  # signed before page choice: all on the last page

    base_pdf = read_blob(doc.signed_file or doc.source_file)
    width, height = signing.page_size(base_pdf, page)
    at = signing.place(width, height, _taken_boxes(doc, page, width, height, on_page), position)
    # Under the signature: the position from the admin's list, else the role.
    role = user.position.name if user.position_id else _role_label(user)
    if delegation is not None:
        role = f"بالتفويض عن {delegation.delegator.shown_name}"
    when = timezone.localtime().strftime("%Y-%m-%d %H:%M")
    reference = req.correspondence.reference_number or ""
    pdf = signing.stamp(
        base_pdf, signature_png=signature_png(user), name=user.shown_name,
        role=role, when=when, reference=reference, page=page, at=at, code=code,
    )
    if doc is req:
        name = f"{reference or 'طلب'} - موقّع.pdf"
    else:
        name = f"{file_meta(doc.source_file).get('name', 'مرفق').rsplit('.', 1)[0][:150]} - موقّع.pdf"
    stored = store_blob(user, pdf, name=name, mime="application/pdf")
    on_page[str(page)] = on_page.get(str(page), 0) + 1
    doc.signed_file = stored
    doc.signature_count += 1
    doc.page_signatures = on_page
    doc.signature_boxes = [*(doc.signature_boxes or []),
                           {"page": page, "x": round(at[0], 1), "y": round(at[1], 1), "w": signing.BOX_W, "h": signing.BOX_H}]
    doc.save(update_fields=["signed_file", "signature_count", "page_signatures", "signature_boxes"])


def _reset_signatures(req) -> None:
    """A new round: every «للتوقيع» document goes back to its unsigned original
    (the caller saves `req`)."""
    req.signed_file = None
    req.signature_count = 0
    req.page_signatures = {}
    req.signature_boxes = []
    req.files.update(signed_file=None, signature_count=0, page_signatures={}, signature_boxes=[])


MAX_REQUEST_FILE_BYTES = 25 * 1024 * 1024  # ≤ nginx client_max_body_size (26m)
MAX_REQUEST_FILES = 10
FILE_KINDS = ("sign", "view")


def _clean_uploads(files) -> list[tuple[bytes, str, str]]:
    """[(data, filename, kind)] — together within one upload (25 MB)."""
    files = [(d, n or "", k if k in FILE_KINDS else "sign") for d, n, k in (files or [])]
    if not files or any(not d for d, _, _ in files):
        raise ValidationError({"file": "أرفق ملف الطلب (حتى 25 م.ب)."})
    if len(files) > MAX_REQUEST_FILES:
        raise ValidationError({"file": f"حتى {MAX_REQUEST_FILES} ملفات في الطلب الواحد."})
    if sum(len(d) for d, _, _ in files) > MAX_REQUEST_FILE_BYTES:
        raise ValidationError({"file": "مجموع الملفات أكبر من 25 م.ب."})
    return files


def _store_pdf(user, data: bytes, filename: str):
    """The uploaded file as a stored PDF, and its page count."""
    from apps.correspondence.services import store_blob

    from . import signing

    pdf = signing.to_pdf(data)
    base_name = (filename or "طلب").rsplit(".", 1)[0][:150]
    return store_blob(user, pdf, name=f"{base_name}.pdf", mime="application/pdf"), signing.page_count(pdf)


def _add_files(req, stored: list[tuple], start: int = 0) -> None:
    from .models import ApprovalRequestFile

    for i, (row, pages, kind) in enumerate(stored):
        ApprovalRequestFile.objects.create(request=req, position=start + i, kind=kind, source_file=row, page_count=pages)


def clean_filer_roles(values) -> list[str]:
    from .models import ApprovalWorkflow as W

    values = list(dict.fromkeys(str(v) for v in (values or [])))
    if any(v not in W.FILER_ROLES for v in values):
        raise ValidationError({"filer_roles": "من يقدّمه: مديرو الفروع أو المدير الإقليمي (أو الكل)."})
    return values


def request_types(user) -> list[ApprovalWorkflow]:
    """Signed request types the user may file: global or of their own unit,
    and — when the type names who files it — only if they hold that role."""
    from apps.authorization.services import active_assignments
    from apps.correspondence.services import resolve_sender_membership

    try:
        m = resolve_sender_membership(user, None)
    except Exception:
        return []
    from apps.org import sandbox

    mine = {a.role.code for a in active_assignments(user)}
    qs = ApprovalWorkflow.objects.filter(is_active=True, signable=True)
    # The store-review sandbox files only its own types: a global type's chain
    # would show — and route to — real approvers (apps/org/sandbox.py).
    if sandbox.is_sandbox(user):
        qs = qs.filter(institute__is_sandbox=True)
    return [
        w for w in qs.prefetch_related("steps").order_by("name")
        if (w.institute_id in (None, m.institute_id)) and (w.branch_id in (None, m.branch_id))
        and (w.department_id in (None, m.department_id))
        and (not w.filer_roles or mine & set(w.filer_roles))
    ]


MAX_DELIVER = 20


def clean_delivery(requester, to_ids, cc_ids) -> tuple[list[str], list[str]]:
    """«يُرسل بعد الاعتماد إلى»: active employees, no duplicates, not the requester."""
    import uuid as _uuid

    def ids(values):
        out = []
        for v in values or []:
            try:
                u = str(_uuid.UUID(str(v)))
            except ValueError:
                raise ValidationError({"deliver_to": "مستلم غير صالح."})
            if u not in out and u != str(requester.id):
                out.append(u)
        return out

    to, cc = ids(to_ids), ids(cc_ids)
    cc = [u for u in cc if u not in to]
    if len(to) + len(cc) > MAX_DELIVER:
        raise ValidationError({"deliver_to": f"حتى {MAX_DELIVER} مستلمًا."})
    if cc and not to:
        raise ValidationError({"deliver_to": "حدد المستلم (إلى) أولًا."})
    active = {str(u) for u in User.objects.filter(id__in=to + cc, is_active=True).values_list("id", flat=True)}
    if active != set(to + cc):
        raise ValidationError({"deliver_to": "مستلم غير موجود أو مؤرشف."})
    return to, cc


def clean_watchers(requester, ids, approvers) -> list[str]:
    """«نسخة للعلم»: active employees, not the requester, not an approver (they read it anyway)."""
    import uuid as _uuid

    out = []
    for v in ids or []:
        try:
            u = str(_uuid.UUID(str(v)))
        except ValueError:
            raise ValidationError({"watchers": "موظف غير صالح."})
        if u not in out and u != str(requester.id) and u not in approvers:
            out.append(u)
    if len(out) > MAX_DELIVER:
        raise ValidationError({"watchers": f"حتى {MAX_DELIVER} موظفًا."})
    active = {str(u) for u in User.objects.filter(id__in=out, is_active=True).values_list("id", flat=True)}
    if active != set(out):
        raise ValidationError({"watchers": "موظف غير موجود أو مؤرشف."})
    return out


def notify_watchers(req, kind, actor=None) -> None:
    """The final outcome reaches «نسخة للعلم» (fixed titles, no content)."""
    ids = [w for w in req.watchers or [] if w != str(req.requested_by_id)]
    if ids:
        notify(ids, kind, ref_type="approval_request", ref_id=req.id, actor=actor)


def type_chain(workflow, requester, membership=None) -> list[dict]:
    """«مسار الاعتماد» for this requester: each step's approvers by name-able id,
    in order (the requester left out: nobody approves their own request; a
    step left empty by that is skipped, as when the request is filed)."""
    from apps.correspondence.services import resolve_sender_membership

    membership = membership or resolve_sender_membership(requester, None)
    chain = []
    for tpl in workflow.steps.order_by("step_order"):
        ids: list[str] = []
        for sel in tpl.approver_selectors:
            ids.extend(i for i in _resolve_for_membership(sel, membership) if i not in ids)
        if not ids:
            raise ValidationError({"workflow_id": f"لا يوجد معتمد للخطوة {tpl.step_order} لفرعك — راجع مدير النظام."})
        ids = [i for i in ids if i != str(requester.id)][:MAX_APPROVERS_PER_STEP]
        if ids:
            chain.append({"type": tpl.step_type, "ids": ids})
    return chain


def type_approvers(workflow, requester, membership=None) -> list[str]:
    """Everyone who approves this type for the requester's unit, in step order."""
    approvers: list[str] = []
    for step in type_chain(workflow, requester, membership):
        approvers.extend(i for i in step["ids"] if i not in approvers)
    return approvers


# --- «مطّلعون على كل الطلبات» (user decision 2026-12-06) --------------------------------------

def observer_ids() -> list[str]:
    from .models import ApprovalObserver

    return [
        str(u) for u in ApprovalObserver.objects.filter(user__is_active=True)
        .order_by("created_at").values_list("user_id", flat=True)
    ]


def set_observers(actor, ids) -> list[str]:
    """Replace the list (central administrator; checked by the view)."""
    import uuid as _uuid

    from .models import ApprovalObserver

    clean: list[str] = []
    for v in ids or []:
        try:
            u = str(_uuid.UUID(str(v)))
        except ValueError:
            raise ValidationError({"ids": "موظف غير صالح."})
        if u not in clean:
            clean.append(u)
    if len(clean) > MAX_DELIVER:
        raise ValidationError({"ids": f"حتى {MAX_DELIVER} موظفًا."})
    active = {str(u) for u in User.objects.filter(id__in=clean, is_active=True).values_list("id", flat=True)}
    if active != set(clean):
        raise ValidationError({"ids": "موظف غير موجود أو مؤرشف."})
    with transaction.atomic():
        ApprovalObserver.objects.exclude(user_id__in=clean).delete()
        have = {str(u) for u in ApprovalObserver.objects.values_list("user_id", flat=True)}
        ApprovalObserver.objects.bulk_create(
            [ApprovalObserver(user_id=u, added_by=actor) for u in clean if u not in have]
        )
    log(actor=actor, action="approval_observers_set", target_type="approval_observers", target_id=None,
        metadata={"count": len(clean)})
    return clean


def observers_for(requester_id, involved) -> list[str]:
    """Observers this request adds: not the requester, not anyone already taking
    part in it as approver / named signer / executor."""
    skip = {str(requester_id), *(str(i) for i in involved)}
    return [o for o in observer_ids() if o not in skip]


def add_observers(req, *, involved, notify_filed=True) -> list[str]:
    """Add the observers to the request as «نسخة للعلم»: CC readers of its
    correspondence (participation) and in `watchers` (outcome notifications).
    Someone already reading it (chosen as «نسخة» by the requester, a
    recipient of the letter) is not added twice. Returns who was new."""
    skip = set(involved) | ({str(req.executor_id)} if req.executor_id else set())
    new = [o for o in observers_for(req.requested_by_id, skip) if o not in (req.watchers or [])]
    if not new:
        return []
    for user in User.objects.filter(id__in=new):
        _add_cc_reader(req, user)
    req.watchers = [*(req.watchers or []), *new]
    req.save(update_fields=["watchers"])
    if notify_filed:
        notify(new, "approval_watch_filed", ref_type="approval_request", ref_id=req.id, actor=req.requested_by)
    return new


def file_request(*, requester, workflow_id, title: str, note: str, data: bytes = b"", filename: str = "",
                 deliver_to=None, deliver_cc=None, watchers=None, presigned_by=None, files=None) -> ApprovalRequest:
    """«طلب جديد»: the document goes as a correspondence to every approver of
    the request type (so they can read it), then the approval runs on it.

    `presigned_by` (types that allow it): the document is already signed on
    paper by that approver — it goes to them alone (to see it and, if they
    did not sign, answer «لم أوقّعه»), starts approved and reaches the
    executor at once. No steps, nothing stamped.

    `files` [(data, filename, kind)] — «طلب واحد بمرفقاته»: the first «للتوقيع»
    file is the main document; the others are attachments of the same
    request, signed («sign») or read only («view»). One decision for all."""
    import uuid as _uuid

    from apps.correspondence.models import Correspondence
    from apps.correspondence.services import create_correspondence, resolve_sender_membership

    workflow = next((w for w in request_types(requester) if str(w.id) == str(workflow_id)), None)
    if workflow is None:
        raise ValidationError({"workflow_id": "نوع طلب غير متاح لك."})
    title = " ".join((title or "").split())[:200]
    if not title:
        raise ValidationError({"title": "اكتب عنوان الطلب."})
    files = _clean_uploads(files if files is not None else [(data, filename, "sign")])
    membership = resolve_sender_membership(requester, None)
    approvers = type_approvers(workflow, requester, membership)
    if not approvers:
        raise ValidationError({"workflow_id": "أنت المعتمد الوحيد لهذا النوع — لا يعتمد أحد طلبه بنفسه."})
    signer = None
    if presigned_by:
        if not workflow.allow_presigned:
            raise ValidationError({"presigned_by": "هذا النوع لا يقبل طلبات موقّعة مسبقًا."})
        if not (workflow.executor_id and workflow.executor.is_active):
            raise ValidationError({"presigned_by": "هذا النوع بلا منفّذ — قدّمه للاعتماد."})
        if str(presigned_by) not in approvers:
            raise ValidationError({"presigned_by": "اختر من معتمدي هذا النوع."})
        signer = User.objects.get(id=presigned_by)
        approvers = [str(signer.id)]
        deliver_to, deliver_cc = [], []  # nothing is signed here, so nothing goes out signed
    else:
        deliver_to, deliver_cc = clean_delivery(requester, deliver_to, deliver_cc)
    watchers = clean_watchers(requester, watchers, approvers)
    if signer is not None:
        files = [(d, n, "view") for d, n, _ in files]  # nothing is signed here
    elif not any(k == "sign" for _, _, k in files):
        raise ValidationError({"file": "حدّد ملفًا واحدًا على الأقل «للتوقيع»."})
    # The main document first: the first «للتوقيع» (or simply the first) file.
    main = next((i for i, (_, _, k) in enumerate(files) if k == "sign"), 0)
    files = [files[main], *files[:main], *files[main + 1:]]
    stored = [(*_store_pdf(requester, d, n), k) for d, n, k in files]
    main_file, main_pages, _ = stored[0]
    with transaction.atomic():
        result = create_correspondence(
            requester=requester, to_ids=approvers, cc_ids=watchers, bcc_ids=[], priority="normal",
            classification="normal", due_date=None, membership_id=membership.id, client_ref=_uuid.uuid4(),
            subject=f"{workflow.name}: {title}", body=note or "", attachment_ids=[str(f.id) for f, _, _ in stored],
            send=True,
        )
        corr = Correspondence.objects.select_related("content_message", "sender_membership").get(pk=result.correspondence.pk)
        if signer is not None:
            req = _file_presigned(requester, corr, workflow, signer, main_file, main_pages, watchers, stored[1:])
        else:
            req = create_request(requester=requester, correspondence=corr, workflow_id=workflow.id, watchers=watchers)
            req.source_file = main_file
            req.page_count = main_pages
            req.deliver_to, req.deliver_cc = deliver_to, deliver_cc
            req.save(update_fields=["source_file", "page_count", "deliver_to", "deliver_cc"])
            _add_files(req, stored[1:])
    return req


def file_requests_split(*, requester, workflow_id, titles: list[str], note: str, files, **kwargs) -> list[ApprovalRequest]:
    """«كل ملف طلب منفصل»: one request per file, in one go — each with its
    own number, path and decision (same type, note, watchers…)."""
    files = _clean_uploads(files)
    out = []
    with transaction.atomic():
        for i, (d, n, _) in enumerate(files):
            title = (titles[i] if i < len(titles) else "") or ""
            out.append(file_request(requester=requester, workflow_id=workflow_id, title=title, note=note,
                                    files=[(d, n, "sign")], **kwargs))
    return out


def _file_presigned(requester, corr, workflow, signer, stored, pages, watchers, extra=()) -> ApprovalRequest:
    req = ApprovalRequest.objects.create(
        workflow=workflow, workflow_version=workflow.version, correspondence=corr,
        content_hash=content_hash_of(corr), requested_by=requester, executor=workflow.executor,
        status="approved", decided_at=timezone.now(), source_file=stored, page_count=pages,
        watchers=watchers, presigned_by=signer,
    )
    _add_files(req, list(extra))
    _record(req, "presigned", requester, 0, on_behalf_of=signer.id)
    log(actor=requester, action="approval_filed_presigned", target_type="approval_request", target_id=req.id,
        metadata={"correspondence_id": str(corr.id), "signer_id": str(signer.id)})
    # The signer is told (they may answer «لم أوقّعه»); the executor starts now.
    notify([signer.id], "approval_presigned", ref_type="approval_request", ref_id=req.id, actor=requester)
    add_executor_reader(req)
    # Observers learn of it once — with «اعتُمد» just below, not a separate «طلب جديد».
    add_observers(req, involved={str(signer.id)}, notify_filed=False)
    hand_to_executor(req, requester)
    notify_watchers(req, "approval_watch_approved", requester)
    return req


def can_dispute(user, req) -> bool:
    return (req.presigned_by_id == user.id and req.presigned_disputed_at is None
            and req.status in ("approved", "completed"))


def dispute_presigned(user, req, *, note: str = "") -> ApprovalRequest:
    """«لم أوقّعه»: the named signer says they did not sign. A request still
    waiting stops (rejected) so it cannot be carried out; an executed one is
    flagged. The requester, the executor and «نسخة للعلم» are told."""
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if not can_dispute(user, req):
            raise PermissionDenied("Only the named signer of a pre-signed request.")
        req.presigned_disputed_at = timezone.now()
        fields = ["presigned_disputed_at"]
        if req.status == "approved":
            req.status = "rejected"
            fields.append("status")
        req.save(update_fields=fields)
        _record(req, "disputed", user, 0, note=clean_note(note))
    log(actor=user, action="approval_presigned_disputed", target_type="approval_request", target_id=req.id,
        metadata={"was_executed": req.status == "completed"})
    audience = {req.requested_by_id, *([req.executor_id] if req.executor_id else [])} - {user.id}
    notify(list(audience), "approval_disputed", ref_type="approval_request", ref_id=req.id, actor=user)
    notify_watchers(req, "approval_disputed", user)
    return req


def _advance(req, step, decision) -> None:
    now = timezone.now()
    if decision.decision in ("rejected", "returned"):
        step.status = decision.decision
        step.save(update_fields=["status"])
        req.steps.filter(status="waiting").update(status="cancelled")
        req.status = decision.decision
        req.decided_at = now
        req.save(update_fields=["status", "decided_at"])
        kind = "approval_rejected" if decision.decision == "rejected" else "approval_returned"
        notify([req.requested_by_id], kind, ref_type="approval_request", ref_id=req.id, actor=decision.approver)
        if decision.decision == "rejected":
            notify_watchers(req, "approval_watch_rejected", decision.approver)
        return
    approved_slots = step.decisions.filter(decision="approved", round=req.round).count()
    if step.step_type == "all" and approved_slots < step.approvers.count():
        return
    step.status = "approved"
    step.save(update_fields=["status"])
    nxt = req.steps.filter(step_order=step.step_order + 1).first()
    if nxt is not None:
        nxt.status = "active"
        nxt.save(update_fields=["status"])
        req.current_step_order = nxt.step_order
        req.save(update_fields=["current_step_order"])
        notify([req.requested_by_id], "approval_step_approved", ref_type="approval_request", ref_id=req.id,
               actor=decision.approver)
        if _carry_over(req, nxt):
            return  # the same person's earlier approval completed this step too
        _notify_step(req, nxt.step_order)
        return
    req.status = "approved"
    req.decided_at = now
    req.save(update_fields=["status", "decided_at"])
    notify([req.requested_by_id], "approval_approved", ref_type="approval_request", ref_id=req.id, actor=decision.approver)
    notify_watchers(req, "approval_watch_approved", decision.approver)
    deliver(req, decision)
    hand_to_executor(req, decision.approver)


# --- execution after approval («بانتظار التنفيذ» → «منفَّذ») ------------------------------------

def hand_to_executor(req, actor=None) -> None:
    """The approved request reaches its executor (who already follows it as a
    CC reader since it was filed) and they are notified."""
    executor = req.executor
    if executor is None or not executor.is_active:
        return
    add_executor_reader(req)
    if executor.id != req.requested_by_id:
        notify([executor.id], "approval_to_execute", ref_type="approval_request", ref_id=req.id, actor=actor)


def add_executor_reader(req) -> None:
    """The executor follows the request from the start (user decision
    2026-11-29: the accountant sees every expense request and where it is):
    a CC reader of the request's correspondence — this message only, read
    access still comes from participation."""
    executor = req.executor
    if executor is None or not executor.is_active:
        return
    _add_cc_reader(req, executor)


def _add_cc_reader(req, user) -> None:
    """Make `user` a CC reader of the request's correspondence (the executor,
    an observer): a participant like any CC recipient."""
    add_cc_reader(req.correspondence, user, added_by_id=req.requested_by_id)


def assign_executor(workflow, executor) -> int:
    """The type's executor was set or changed: requests of the type still open
    (pending, or approved and waiting) move to the new executor, who follows
    them from now on; an approved one is handed over at once. Done and closed
    requests keep who executed them. Requests filed under a retired type of
    the same name (an older «طلب صرف») move too. No notification per request
    — the executor finds them in «طلبات للتنفيذ». Returns how many moved."""
    moved = 0
    # Same name, retired — or still active but without an executor of its own.
    same_type = Q(workflow=workflow) | (
        Q(workflow__signable=True, workflow__name=workflow.name)
        & (Q(workflow__is_active=False) | Q(workflow__executor__isnull=True))
    )
    open_reqs = ApprovalRequest.objects.filter(same_type, status__in=["pending", "approved"]).select_related(
        "correspondence", "executor"
    )
    for req in open_reqs:
        if req.executor_id == (executor.id if executor else None):
            continue
        req.executor = executor
        req.execution_blocked_at = None
        req.save(update_fields=["executor", "execution_blocked_at"])
        moved += 1
        add_executor_reader(req)
    return moved


EXECUTOR_STAGES = ("mine", "approvers", "waiting", "done", "closed")


def stage_of(user, req) -> str:
    """Where a followed request is, for its executor."""
    if req.status == "completed":
        # An audit note sends it back to the executor: waiting for them again.
        return "waiting" if req.audit_state == "flagged" else "done"
    if req.status == "approved":
        return "waiting"
    if req.status == "pending":
        return "mine" if available_slot(user, req) else "approvers"
    return "closed"


def executor_requests(user, *, stage="", requester="", date_from=None, date_to=None, q=""):
    """«طلبات للتنفيذ» with its filters: everything the user executes (not
    cancelled), newest first. Text search matches the reference number or
    the request's title (opened in memory, as any search here)."""
    qs = ApprovalRequest.objects.filter(executor=user).exclude(status="cancelled")
    if requester:
        qs = qs.filter(requested_by_id=requester)
    if date_from:
        qs = qs.filter(created_at__date__gte=date_from)
    if date_to:
        qs = qs.filter(created_at__date__lte=date_to)
    status_by_stage = {"waiting": ["approved", "completed"], "done": ["completed"], "closed": ["rejected", "returned"],
                       "mine": ["pending"], "approvers": ["pending"]}
    if stage in status_by_stage:
        qs = qs.filter(status__in=status_by_stage[stage])
    if stage == "waiting":
        qs = qs.filter(Q(status="approved") | Q(audit_state="flagged"))
    elif stage == "done":
        qs = qs.exclude(audit_state="flagged")
    items = [
        r for r in qs.select_related("correspondence", "requested_by", "workflow", "executor").order_by("-created_at")[:2000]
        if can_read(user, r.correspondence)
    ]
    if stage in ("mine", "approvers"):
        items = [r for r in items if stage_of(user, r) == stage]
    q = " ".join((q or "").split())
    if q:
        from apps.textsearch import normalize

        needle = normalize(q)
        items = [
            r for r in items
            if needle in normalize(r.correspondence.reference_number or "")
            or needle in normalize((correspondence_content(r.correspondence) or {}).get("subject") or "")
        ]
    return items


def executor_summary(user) -> dict:
    """Counts per stage and the requesters (for the filter), over everything followed."""
    items = [
        r for r in ApprovalRequest.objects.filter(executor=user).exclude(status="cancelled")
        .select_related("correspondence", "requested_by")
        if can_read(user, r.correspondence)
    ]
    counts = {s: 0 for s in EXECUTOR_STAGES}
    people: dict[str, dict] = {}
    for r in items:
        counts[stage_of(user, r)] += 1
        p = people.setdefault(str(r.requested_by_id), {"id": str(r.requested_by_id),
                                                        "full_name": r.requested_by.shown_name, "count": 0})
        p["count"] += 1
    return {
        "total": len(items),
        "counts": counts,
        "requesters": sorted(people.values(), key=lambda p: p["full_name"]),
    }


MAX_BULK_EXECUTE = 100


def execute_many(user, ids, *, note: str = "") -> dict:
    """«تم التنفيذ» for several approved requests at once (the old ones the
    executor already carried out). Each goes through execute(); one that is
    not waiting for this user is reported, not fatal."""
    done, failed = [], []
    for rid in list(dict.fromkeys(str(i) for i in ids))[:MAX_BULK_EXECUTE]:
        req = ApprovalRequest.objects.select_related("correspondence").filter(id=rid).first()
        if req is None or not can_read(user, req.correspondence) or not can_execute(user, req):
            failed.append(rid)
            continue
        execute(user, req, note=note)
        done.append(rid)
    return {"done": done, "failed": failed}


def can_execute(user, req) -> bool:
    return req.status == "approved" and req.executor_id is not None and req.executor_id == user.id


def _execution_audience(req, user) -> list:
    """The requester and every approver — whoever follows the request."""
    to = {req.requested_by_id, *ApprovalStepApprover.objects.filter(step__request=req).values_list("user_id", flat=True)}
    to.discard(user.id)
    return sorted(to, key=str)


def _files(data, filename, files) -> list:
    """The receipt's files: `files` [(data, filename)], or the single `data`."""
    if files is not None:
        return list(files)
    return [(data, filename)] if data else []


def execute(user, req, *, note: str = "", data: bytes | None = None, filename: str = "", files=None) -> ApprovalRequest:
    """«تم التنفيذ»: the executor carried out the approved request, with an
    optional note and receipt (e.g. the transfer slip) — one file or several
    joined into one PDF."""
    if not can_execute(user, req):
        raise PermissionDenied("Only the request's executor, once it is approved.")
    note = clean_note(note)
    stored, count = _receipt(user, _files(data, filename, files))
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if not can_execute(user, req):
            raise Conflict("الطلب ليس بانتظار التنفيذ.")
        req.status = "completed"
        req.completed_at = timezone.now()
        req.execution_blocked_at = None
        req.execution_file = stored
        # «بعد التنفيذ يدققه»: the type's auditor (not the executor themselves) gets it now.
        auditor = req.workflow.auditor if req.workflow_id else None
        if auditor is not None and auditor.is_active and auditor.id != user.id:
            req.auditor, req.audit_state = auditor, "pending"
            _start_audit_clock(req)
        req.save(update_fields=["status", "completed_at", "execution_blocked_at", "execution_file",
                                "auditor", "audit_state", "audit_due_at", "audit_reminded_at"])
        if stored is not None:
            _attach_receipt(req, stored)
        _record(req, "executed", user, req.current_step_order or 1, note=note)
        notify(_execution_audience(req, user), "approval_executed", ref_type="approval_request", ref_id=req.id, actor=user)
        if req.audit_state == "pending":
            _add_cc_reader(req, req.auditor)
            notify([req.auditor_id], "approval_to_audit", ref_type="approval_request", ref_id=req.id, actor=user)
    log(actor=user, action="approval_executed", target_type="approval_request", target_id=req.id,
        metadata={"note": bool(note), "file": stored is not None, "files": count, "audit": req.audit_state == "pending"})
    return req


# --- audit after execution («بعد التنفيذ يدققه»، user decision 2026-12-06) ------------------------

AUDIT_STAGES = ("waiting", "flagged", "passed")


def can_audit(user, req) -> bool:
    return (req.status == "completed" and req.audit_state == "pending" and req.auditor_id == user.id
            and not audit_overdue(req))


def audit_overdue(req, now=None) -> bool:
    """«مهلة التدقيق» ran out: the auditor can no longer audit; the hourly
    expire_audits closes it as «تدقيق تلقائي»."""
    return req.audit_due_at is not None and req.audit_due_at <= (now or timezone.now())


def _start_audit_clock(req, now=None) -> None:
    """The request is with the auditor (again): the type's «مهلة التدقيق» starts now,
    in working hours — Fridays and the official holidays don't count (2026-12-26)."""
    hours = req.workflow.audit_hours if req.workflow_id else None
    req.audit_due_at = worktime.audit_deadline(now or timezone.now(), hours) if hours else None
    req.audit_reminded_at = None


def can_resend_audit(user, req) -> bool:
    return req.status == "completed" and req.audit_state == "flagged" and req.executor_id == user.id


def _receipt(user, files) -> tuple:
    """[(data, filename)] → (the sealed StoredFile or None, how many files)."""
    from apps.correspondence.services import store_blob

    from . import receipts

    built = receipts.build(files)
    if built is None:
        return None, 0
    data, name, mime, count = built
    return store_blob(user, data, name=name, mime=mime), count


def audit(user, req, *, passed: bool, note: str = "") -> ApprovalRequest:
    """The auditor's word: «سليم» closes the audit (requester and executor are
    told); «ملاحظة تدقيق» (a note is required) sends it back to the executor,
    and the requester is told too — the auditor often writes to them
    (user decision 2026-12-26)."""
    note = clean_note(note)
    if not passed and not note:
        raise ValidationError({"note": "اكتب ملاحظة التدقيق."})
    if not can_audit(user, req):
        raise PermissionDenied("Only the request's auditor, while it waits for the audit.")
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if not can_audit(user, req):
            raise Conflict("الطلب ليس بانتظار التدقيق.")
        req.audit_state = "passed" if passed else "flagged"
        req.audited_at = timezone.now() if passed else None
        req.audit_due_at = None  # flagged: the clock stops while the executor answers
        req.save(update_fields=["audit_state", "audited_at", "audit_due_at"])
        _record(req, "audit_passed" if passed else "audit_flagged", user, req.current_step_order or 1, note=note)
        if passed:
            to = sorted({req.requested_by_id, req.executor_id} - {None, user.id}, key=str)
            notify(to, "approval_audited", ref_type="approval_request", ref_id=req.id, actor=user)
        else:
            if req.executor_id:
                notify([req.executor_id], "approval_audit_flagged", ref_type="approval_request", ref_id=req.id, actor=user)
            others = sorted({req.requested_by_id} - {None, user.id, req.executor_id}, key=str)
            notify(others, "approval_audit_noted", ref_type="approval_request", ref_id=req.id, actor=user)
    log(actor=user, action="approval_audit_passed" if passed else "approval_audit_flagged",
        target_type="approval_request", target_id=req.id, metadata={"note": bool(note)})
    return req


def resend_audit(user, req, *, note: str = "", data: bytes | None = None, filename: str = "", files=None) -> ApprovalRequest:
    """The executor answered the auditor's note (a reply, a new receipt, or
    both) and sends it back: the auditor is told again."""
    note = clean_note(note)
    files = _files(data, filename, files)
    if not note and not any(d for d, _ in files):
        raise ValidationError({"note": "اكتب ردك أو أرفق الإيصال الجديد."})
    if not can_resend_audit(user, req):
        raise PermissionDenied("Only the executor, after an audit note.")
    stored, count = _receipt(user, files)
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if not can_resend_audit(user, req):
            raise Conflict("الطلب ليس عليه ملاحظة تدقيق.")
        req.audit_state = "pending"
        _start_audit_clock(req)  # the auditor gets the full time again
        fields = ["audit_state", "audit_due_at", "audit_reminded_at"]
        if stored is not None:
            req.execution_file = stored
            fields.append("execution_file")
        req.save(update_fields=fields)
        if stored is not None:
            _attach_receipt(req, stored, end_reason="audit_resend", ended_by=user)
        _record(req, "audit_resent", user, req.current_step_order or 1, note=note)
        if req.auditor_id:
            notify([req.auditor_id], "approval_to_audit", ref_type="approval_request", ref_id=req.id, actor=user)
    log(actor=user, action="approval_audit_resent", target_type="approval_request", target_id=req.id,
        metadata={"note": bool(note), "file": stored is not None, "files": count})
    return req


# --- execution receipt: direct edit before view/auditor message, correction request after ---


def _attach_receipt(req, stored_file, *, end_reason: str = "", ended_by=None) -> ExecutionReceipt:
    """Make ``stored_file`` the current receipt version, closing the previous
    one without ever deleting its blob. Caller holds the request row lock."""
    current = req.execution_receipts.filter(superseded_at__isnull=True).first()
    if current is not None and current.file_id == stored_file.id:
        return current
    if current is not None:
        current.superseded_at = timezone.now()
        current.end_reason = end_reason
        current.ended_by = ended_by
        current.save(update_fields=["superseded_at", "end_reason", "ended_by"])
    receipt, _ = ExecutionReceipt.objects.get_or_create(
        file=stored_file,
        defaults={
            "request": req,
            "uploaded_by": stored_file.uploader,
            "created_at": stored_file.uploaded_at or timezone.now(),
        },
    )
    return receipt


def current_receipt(req) -> ExecutionReceipt | None:
    if not req.execution_file_id:
        return None
    receipt = req.execution_receipts.filter(superseded_at__isnull=True).select_related("file", "uploaded_by").first()
    if receipt is None:
        # Older rows / fixtures that set execution_file directly: adopt it once.
        receipt = _attach_receipt(req, req.execution_file)
    return receipt


def receipt_lock_reason(req, receipt) -> str:
    """"" = editable, "viewed" = another participant opened it,
    "auditor_message" = the auditor wrote anything after it was uploaded."""
    if receipt is None or receipt.superseded_at is not None:
        return ""
    if receipt.views.exclude(viewer_id=receipt.uploaded_by_id).exists():
        return "viewed"
    if req.auditor_id:
        if ApprovalEvent.objects.filter(request=req, actor_id=req.auditor_id, created_at__gt=receipt.created_at).exists():
            return "auditor_message"
        if Correspondence.objects.filter(
            thread=req.correspondence.thread, sender_id=req.auditor_id, sent_at__gt=receipt.created_at
        ).exists():
            return "auditor_message"
    return ""


def _has_pending_correction(req) -> bool:
    return ExecutionReceiptCorrection.objects.filter(request=req, status="pending").exists()


def can_edit_execution_receipt(user, req, receipt=None) -> bool:
    if req.status != "completed" or not req.execution_file_id or not can_read(user, req.correspondence):
        return False
    receipt = receipt or current_receipt(req)
    if receipt is None or receipt.uploaded_by_id != user.id or _has_pending_correction(req):
        return False
    return receipt_lock_reason(req, receipt) == ""


def can_request_receipt_correction(user, req, receipt=None) -> bool:
    if req.status != "completed" or not req.execution_file_id or not can_read(user, req.correspondence):
        return False
    receipt = receipt or current_receipt(req)
    if receipt is None or receipt.uploaded_by_id != user.id or _has_pending_correction(req):
        return False
    return receipt_lock_reason(req, receipt) != ""


def can_decide_receipt_correction(user, req, correction) -> bool:
    return (
        correction.status == "pending"
        and correction.request_id == req.id
        and can_read(user, req.correspondence)
        and (req.auditor_id == user.id or is_executive(user))
    )


def record_receipt_view(user, stored_file) -> None:
    """Record that a participant other than the uploader opened/downloaded the
    current execution receipt. Serializes on the ApprovalRequest row so a
    concurrent delete/replace cannot slip between opening and recording."""
    with transaction.atomic():
        req = (
            ApprovalRequest.objects.select_for_update(of=("self",))
            .filter(execution_file_id=stored_file.id, status="completed")
            .select_related("correspondence")
            .first()
        )
        if req is None or not can_read(user, req.correspondence):
            return
        receipt = current_receipt(req)
        if receipt is None or receipt.uploaded_by_id == user.id:
            return
        view, created = ExecutionReceiptView.objects.get_or_create(receipt=receipt, viewer=user)
        if not created:
            ExecutionReceiptView.objects.filter(pk=view.pk).update(
                views_count=F("views_count") + 1, last_viewed_at=timezone.now()
            )


def _lock_request_for_receipt(user, req) -> ApprovalRequest:
    locked = ApprovalRequest.objects.select_for_update(of=("self",)).select_related("correspondence").get(pk=req.pk)
    if not can_read(user, locked.correspondence):
        raise PermissionDenied("You cannot view this approval request.")
    return locked


def _ensure_direct_edit_allowed(user, req) -> ExecutionReceipt:
    if req.status != "completed" or not req.execution_file_id:
        raise Conflict("لا يوجد إيصال تنفيذ حالي على طلب منفَّذ.")
    receipt = current_receipt(req)
    if receipt is None or receipt.uploaded_by_id != user.id:
        raise PermissionDenied("حذف الإيصال أو استبداله متاح لمن رفعه فقط.")
    if _has_pending_correction(req):
        raise Conflict("يوجد طلب تصحيح قيد المراجعة لهذا الإيصال.")
    reason = receipt_lock_reason(req, receipt)
    if reason == "viewed":
        raise Conflict("اطّلع مشارك آخر على الإيصال — لم يعد متاحًا حذفه أو استبداله مباشرة؛ يمكنك إرسال طلب تصحيح.")
    if reason == "auditor_message":
        raise Conflict("أرسل المدقق رسالة أو ملاحظة بعد رفع الإيصال — لم يعد متاحًا حذفه أو استبداله مباشرة؛ يمكنك إرسال طلب تصحيح.")
    return receipt


def delete_execution_receipt(user, req) -> ApprovalRequest:
    with transaction.atomic():
        locked = _lock_request_for_receipt(user, req)
        receipt = _ensure_direct_edit_allowed(user, locked)
        receipt.superseded_at = timezone.now()
        receipt.end_reason = "removed"
        receipt.ended_by = user
        receipt.save(update_fields=["superseded_at", "end_reason", "ended_by"])
        locked.execution_file = None
        locked.save(update_fields=["execution_file"])
        _record(locked, "receipt_removed", user, locked.current_step_order or 1)
    log(actor=user, action="approval_receipt_removed", target_type="approval_request", target_id=req.id)
    return locked


def replace_execution_receipt(user, req, *, data: bytes | None = None, filename: str = "", files=None) -> ApprovalRequest:
    stored, _ = _receipt(user, _files(data, filename, files))
    if stored is None:
        raise ValidationError({"file": "أرفق ملف الإيصال الجديد."})
    with transaction.atomic():
        locked = _lock_request_for_receipt(user, req)
        _ensure_direct_edit_allowed(user, locked)
        _attach_receipt(locked, stored, end_reason="replaced", ended_by=user)
        locked.execution_file = stored
        locked.save(update_fields=["execution_file"])
        _record(locked, "receipt_replaced", user, locked.current_step_order or 1)
    log(actor=user, action="approval_receipt_replaced", target_type="approval_request", target_id=req.id)
    return locked


def _receipt_reviewers(req, *, exclude=None) -> list:
    ids = set()
    if req.auditor_id:
        ids.add(req.auditor_id)
    exec_ids = UserRoleAssignment.objects.filter(
        user__is_active=True, role__code=OVERRIDE_ROLE, institute__isnull=True, branch__isnull=True, department__isnull=True,
    ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())).values_list("user_id", flat=True)
    ids.update(exec_ids)
    ids.discard(exclude)
    if not ids:
        return []
    return [
        uid for uid in sorted(ids, key=str)
        if can_read(User.objects.filter(id=uid).first(), req.correspondence)
    ]


def request_receipt_correction(user, req, *, reason: str, data: bytes | None = None, filename: str = "",
                               files=None) -> ExecutionReceiptCorrection:
    from apps import vault

    reason = clean_note(reason)
    if not reason:
        raise ValidationError({"reason": "اكتب سبب طلب التصحيح."})
    files = _files(data, filename, files)
    if not any(d for d, _ in files):
        raise ValidationError({"file": "أرفق الإيصال الجديد."})
    stored, _ = _receipt(user, files)
    cid = _new_uuid()
    with transaction.atomic():
        locked = _lock_request_for_receipt(user, req)
        if locked.status != "completed" or not locked.execution_file_id:
            raise Conflict("لا يوجد إيصال تنفيذ حالي على طلب منفَّذ.")
        receipt = current_receipt(locked)
        if receipt is None or receipt.uploaded_by_id != user.id:
            raise PermissionDenied("طلب تصحيح الإيصال متاح لمن رفعه فقط.")
        if _has_pending_correction(locked):
            raise Conflict("يوجد طلب تصحيح قيد المراجعة لهذا الإيصال بالفعل.")
        if receipt_lock_reason(locked, receipt) == "":
            raise Conflict("الإيصال غير مقفل — يمكنك حذفه أو استبداله مباشرة دون طلب تصحيح.")
        correction = ExecutionReceiptCorrection.objects.create(
            id=cid, request=locked, old_receipt=receipt, new_file=stored, requested_by=user,
            reason_enc=vault.seal(reason.encode(), purpose="receipt-correction", owner=cid),
        )
        _record(locked, "receipt_correction_requested", user, locked.current_step_order or 1, note=reason)
        reviewers = _receipt_reviewers(locked, exclude=user.id)
        if reviewers:
            notify(reviewers, "approval_receipt_correction_requested", ref_type="approval_request", ref_id=locked.id, actor=user)
    log(actor=user, action="approval_receipt_correction_requested", target_type="approval_request", target_id=req.id,
        metadata={"correction_id": str(cid)})
    return correction


def decide_receipt_correction(user, req, correction_id, *, approved: bool, note: str = "") -> ExecutionReceiptCorrection:
    from apps import vault

    note = clean_note(note)
    if not approved and not note:
        raise ValidationError({"note": "اكتب سبب رفض طلب التصحيح."})
    cid = correction_id
    with transaction.atomic():
        locked = _lock_request_for_receipt(user, req)
        correction = (
            ExecutionReceiptCorrection.objects.select_for_update(of=("self",))
            .filter(id=cid, request=locked)
            .select_related("old_receipt", "new_file", "requested_by")
            .first()
        )
        if correction is None:
            raise NotFound("طلب التصحيح غير موجود.")
        if correction.status != "pending":
            raise Conflict("تم البتّ في طلب التصحيح مسبقًا.")
        if not (locked.auditor_id == user.id or is_executive(user)):
            raise PermissionDenied("مراجعة طلب التصحيح للمدقق أو المدير التنفيذي المركزي فقط.")
        if approved:
            if correction.old_receipt.superseded_at is not None or locked.execution_file_id != correction.old_receipt.file_id:
                raise Conflict("هذا الطلب يخص إيصالًا سابقًا لم يعد الإيصال الحالي.")
            _attach_receipt(locked, correction.new_file, end_reason="corrected", ended_by=user)
            locked.execution_file = correction.new_file
            locked.save(update_fields=["execution_file"])
            _record(locked, "receipt_correction_approved", user, locked.current_step_order or 1, note=note)
        else:
            _record(locked, "receipt_correction_rejected", user, locked.current_step_order or 1, note=note)
        correction.status = "approved" if approved else "rejected"
        correction.decided_by = user
        correction.decided_at = timezone.now()
        correction.decision_note_enc = (
            vault.seal(note.encode(), purpose="receipt-correction-decision", owner=cid) if note else None
        )
        correction.save(update_fields=["status", "decided_by", "decided_at", "decision_note_enc"])
        recipients = ({correction.requested_by_id} | set(_receipt_reviewers(locked, exclude=user.id))) - {user.id}
        if recipients:
            notify(
                sorted(recipients, key=str),
                "approval_receipt_correction_approved" if approved else "approval_receipt_correction_rejected",
                ref_type="approval_request", ref_id=locked.id, actor=user,
            )
    log(actor=user, action="approval_receipt_correction_approved" if approved else "approval_receipt_correction_rejected",
        target_type="approval_request", target_id=req.id, metadata={"correction_id": str(cid)})
    return correction


def correction_reason(correction) -> str:
    from apps import vault

    try:
        return vault.open_(bytes(correction.reason_enc), purpose="receipt-correction", owner=correction.id).decode()
    except vault.VaultError:
        return ""


def correction_decision_note(correction) -> str:
    from apps import vault

    if not correction.decision_note_enc:
        return ""
    try:
        return vault.open_(
            bytes(correction.decision_note_enc), purpose="receipt-correction-decision", owner=correction.id
        ).decode()
    except vault.VaultError:
        return ""


def _new_uuid():
    import uuid as _uuid

    return _uuid.uuid4()


def can_reopen_audit(user, req) -> bool:
    """«إعادة فتح التدقيق» بعد «تدقيق تلقائي» (المهلة انتهت وأُغلق بنفسه): للمركزي
    فقط (المدير التنفيذي/مدير النظام — approvals.define على الوحدة المركزية)."""
    return (
        req.status == "completed" and req.audit_auto and req.auditor_id is not None
        and has_permission(user, "approvals.define", unit=None)
    )


def reopen_audit(user, req) -> ApprovalRequest:
    """The auto-closed audit goes back to «لم يدقق» — the auditor gets a real new
    chance with a fresh full deadline (user decision 2026-12-20)."""
    if not can_reopen_audit(user, req):
        raise PermissionDenied("إعادة فتح التدقيق للمدير التنفيذي أو مدير النظام، وللطلب المُغلق «تدقيق تلقائي» فقط.")
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if not can_reopen_audit(user, req):
            raise Conflict("الطلب ليس مغلقًا «تدقيق تلقائي».")
        req.audit_state = "pending"
        req.audit_auto = False
        req.audited_at = None
        _start_audit_clock(req)  # مهلة جديدة كاملة من الآن (إن كان للنوع مهلة)
        req.save(update_fields=["audit_state", "audit_auto", "audited_at", "audit_due_at", "audit_reminded_at"])
        _record(req, "audit_reopened", user, req.current_step_order or 1)
        notify([req.auditor_id], "approval_to_audit", ref_type="approval_request", ref_id=req.id, actor=user)
    log(actor=user, action="approval_audit_reopened", target_type="approval_request", target_id=req.id,
        metadata={"hours": req.workflow.audit_hours if req.workflow_id else None})
    return req


def assign_auditor(workflow, auditor) -> int:
    """The type's auditor changed: requests of the type still in audit
    (pending or flagged) move to the new one, who can read them from now on.
    Removing the auditor leaves those with whoever had them. Returns how many moved."""
    if auditor is None:
        return 0
    moved = 0
    for req in ApprovalRequest.objects.filter(workflow=workflow, audit_state__in=["pending", "flagged"]).select_related(
        "correspondence"
    ):
        if req.auditor_id == auditor.id or req.executor_id == auditor.id:
            continue
        req.auditor = auditor
        fields = ["auditor"]
        if req.audit_state == "pending":
            _start_audit_clock(req)  # the new auditor gets the full time
            fields += ["audit_due_at", "audit_reminded_at"]
        req.save(update_fields=fields)
        _add_cc_reader(req, auditor)
        moved += 1
    return moved


AUDIT_REMIND_BEFORE_HOURS = 4


def expire_audits(now=None) -> dict:
    """Hourly («مهلة التدقيق»، user decision 2026-12-11), idempotent:
    1. audits waiting without a deadline in a type that has one (filed before
       it was set, or before this existed) start their clock now — never at once;
       a type whose deadline was removed drops it from its waiting audits;
    2. the auditor is reminded once, 4 working hours before (half the time if shorter);
    3. past the deadline: closed as audited by itself («تدقيق تلقائي») — the
       auditor, the requester and the executor are told."""
    now = now or timezone.now()
    waiting = ApprovalRequest.objects.filter(status="completed", audit_state="pending")
    started = 0
    for req in waiting.filter(audit_due_at__isnull=True, workflow__audit_hours__isnull=False).select_related("workflow"):
        _start_audit_clock(req, now)
        req.save(update_fields=["audit_due_at", "audit_reminded_at"])
        started += 1
    dropped = waiting.filter(audit_due_at__isnull=False, workflow__audit_hours__isnull=True).update(
        audit_due_at=None, audit_reminded_at=None)

    reminded = 0
    for req in waiting.filter(audit_due_at__gt=now, audit_reminded_at__isnull=True).select_related("workflow"):
        hours = (req.workflow.audit_hours if req.workflow_id else None) or 0
        lead = timedelta(hours=min(AUDIT_REMIND_BEFORE_HOURS, hours / 2)) if hours else timedelta(0)
        if worktime.before_deadline(req.audit_due_at, lead) > now:
            continue
        with transaction.atomic():
            n = ApprovalRequest.objects.filter(pk=req.pk, audit_state="pending", audit_reminded_at__isnull=True).update(
                audit_reminded_at=now)
            if n and req.auditor_id:
                notify([req.auditor_id], "approval_audit_due", ref_type="approval_request", ref_id=req.id, actor=None)
        reminded += n

    closed = 0
    for pk in list(waiting.filter(audit_due_at__lte=now).values_list("pk", flat=True)):
        with transaction.atomic():
            req = ApprovalRequest.objects.select_for_update(of=("self",)).select_related("workflow").get(pk=pk)
            if req.status != "completed" or req.audit_state != "pending" or not audit_overdue(req, now):
                continue
            hours = req.workflow.audit_hours if req.workflow_id else None
            req.audit_state, req.audited_at, req.audit_auto, req.audit_due_at = "passed", now, True, None
            req.save(update_fields=["audit_state", "audited_at", "audit_auto", "audit_due_at"])
            actor = req.auditor or req.executor or req.requested_by
            _record(req, "audit_auto_passed", actor, req.current_step_order or 1)
            to = sorted({req.auditor_id, req.requested_by_id, req.executor_id} - {None}, key=str)
            notify(to, "approval_audit_auto", ref_type="approval_request", ref_id=req.id, actor=None)
        log(actor=None, action="approval_audit_auto_passed", target_type="approval_request", target_id=req.id,
            metadata={"hours": hours})
        closed += 1
    return {"started": started, "dropped": dropped, "reminded": reminded, "closed": closed}


def auditor_requests(user, *, stage=""):
    """«للتدقيق»: what reached me to audit, newest first."""
    states = {"waiting": ["pending"], "flagged": ["flagged"], "passed": ["passed"]}.get(stage, ["pending", "flagged", "passed"])
    return [
        r for r in ApprovalRequest.objects.filter(auditor=user, audit_state__in=states)
        .select_related("correspondence", "requested_by", "workflow", "executor").order_by("-completed_at")[:500]
        if can_read(user, r.correspondence)
    ]


def audit_summary(user) -> dict:
    from django.db.models import Count

    rows = dict(ApprovalRequest.objects.filter(auditor=user).exclude(audit_state="").values_list("audit_state")
                .annotate(n=Count("id")))
    is_auditor = ApprovalWorkflow.objects.filter(auditor=user, is_active=True).exists()
    return {
        "is_auditor": is_auditor,
        "total": sum(rows.values()),
        "counts": {"waiting": rows.get("pending", 0), "flagged": rows.get("flagged", 0), "passed": rows.get("passed", 0)},
    }


def not_executed(user, req, *, note: str) -> ApprovalRequest:
    """«تعذّر التنفيذ» with the reason: the request stays approved (and waiting
    for the executor, who may still carry it out later)."""
    note = clean_note(note)
    if not note:
        raise ValidationError({"note": "اكتب سبب تعذّر التنفيذ."})
    if not can_execute(user, req):
        raise PermissionDenied("Only the request's executor, once it is approved.")
    with transaction.atomic():
        req.execution_blocked_at = timezone.now()
        req.save(update_fields=["execution_blocked_at"])
        _record(req, "not_executed", user, req.current_step_order or 1, note=note)
        notify(_execution_audience(req, user), "approval_not_executed", ref_type="approval_request", ref_id=req.id,
               actor=user)
    log(actor=user, action="approval_not_executed", target_type="approval_request", target_id=req.id)
    return req


def deliver(req, decision) -> None:
    """«يُرسل بعد الاعتماد»: the approved (signed) letter goes as a new
    correspondence to the people it is addressed to — from the final approver
    (e.g. the executive), the requester (e.g. the secretary) in CC. If the
    approver cannot send (no unit / no permission), it goes from the requester.
    Failure never undoes the approval: the requester is told to send it by hand."""
    import uuid as _uuid

    from apps.correspondence.services import create_correspondence

    if not req.deliver_to or req.delivered_correspondence_id:
        return
    content = correspondence_content(req.correspondence) or {}
    subject = content.get("subject") or ""
    prefix = f"{req.workflow.name}: " if req.workflow_id else ""
    if prefix and subject.startswith(prefix):
        subject = subject[len(prefix):]
    if req.signed_file_id:
        files = [str(req.signed_file_id)] + [str(f.signed_file_id or f.source_file_id) for f in req.files.all()]
    else:
        files = [str(i) for i in content.get("attachments", [])]
    approver = User.objects.get(id=decision.slot_user_id)
    for sender in (approver, req.requested_by):
        cc = [u for u in req.deliver_cc + [str(req.requested_by_id)] if u != str(sender.id) and u not in req.deliver_to]
        to = [u for u in req.deliver_to if u != str(sender.id)]
        if not to:
            continue
        try:
            with transaction.atomic():
                result = create_correspondence(
                    requester=sender, to_ids=to, cc_ids=list(dict.fromkeys(cc)), bcc_ids=[], priority="normal",
                    classification="normal", due_date=None, membership_id=None, client_ref=_uuid.uuid4(),
                    subject=subject or "خطاب معتمد", body=content.get("body") or "", attachment_ids=files, send=True,
                )
        except (ValidationError, PermissionDenied):
            continue
        req.delivered_correspondence = result.correspondence
        req.save(update_fields=["delivered_correspondence"])
        notify([req.requested_by_id], "approval_delivered", ref_type="correspondence", ref_id=result.correspondence.id,
               actor=sender)
        log(actor=sender, action="approval_delivered", target_type="approval_request", target_id=req.id,
            metadata={"correspondence_id": str(result.correspondence.id), "to": len(to), "cc": len(cc),
                      "from_requester": sender.id == req.requested_by_id})
        return
    notify([req.requested_by_id], "approval_delivery_failed", ref_type="approval_request", ref_id=req.id)
    log(actor=None, action="approval_delivery_failed", target_type="approval_request", target_id=req.id)


def _carry_over(req, step) -> bool:
    """Someone who already approved an earlier step of this request (e.g. the
    branch manager who is also the regional manager) is not asked again: their
    approval counts for this step (no second signature). Returns True when
    that completed the step (and the request advanced)."""
    earlier = {
        str(u) for u in req.decisions.filter(
            round=req.round, decision="approved", step__step_order__lt=step.step_order
        ).values_list("slot_user_id", flat=True)
    }
    decided = {str(u) for u in step.decisions.filter(round=req.round).values_list("slot_user_id", flat=True)}
    rows = []
    for a in step.approvers.select_related("user"):
        uid = str(a.user_id)
        if uid in earlier and uid not in decided:
            rows.append(ApprovalDecision.objects.create(
                request=req, step=step, slot_user_id=a.user_id, approver_id=a.user_id,
                decision="approved", content_hash=req.content_hash, round=req.round,
            ))
            _record(req, "carried", a.user, step.step_order)
    if not rows:
        return False
    if step.step_type == "all" and step.decisions.filter(decision="approved", round=req.round).count() < step.approvers.count():
        return False
    _advance(req, step, rows[-1])
    return True


REMIND_EVERY = timedelta(hours=1)


def remind(user, req) -> list[str]:
    """«تذكير بالتوقيع»: the executive (before their turn) tells the current
    step's approvers who have not decided yet. Once an hour per request."""
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if early_step(user, req) is None:
            raise PermissionDenied("Only the executive waiting on this request can send a reminder.")
        last = req.events.filter(kind="reminded").order_by("-created_at").first()
        if last is not None and timezone.now() - last.created_at < REMIND_EVERY:
            raise Conflict("أُرسل تذكير قبل أقل من ساعة.")
        step = current_step(req)
        decided = {str(u) for u in step.decisions.filter(round=req.round).values_list("slot_user_id", flat=True)}
        waiting = [str(a.user_id) for a in step.approvers.all() if str(a.user_id) not in decided]
        if not waiting:
            raise Conflict("لا أحد ينتظر توقيعه الآن.")
        _record(req, "reminded", user, step.step_order)
        notify(waiting, "approval_reminder", ref_type="approval_request", ref_id=req.id, actor=user)
    log(actor=user, action="approval_reminder_sent", target_type="approval_request", target_id=req.id,
        metadata={"step_order": step.step_order, "count": len(waiting)})
    return waiting


def can_withdraw(user, req) -> bool:
    """«سحب اعتمادي»: while the request is still pending, an approver may take
    their approval back if nobody else has approved in this round yet (their
    signature is the only one on the document). Rejected/returned/final
    requests are past that point."""
    if req.status != "pending":
        return False
    approved = list(req.decisions.filter(round=req.round, decision="approved").values_list("approver_id", flat=True))
    return bool(approved) and all(a == user.id for a in approved)


def withdraw_approval(user, req, *, note: str = "") -> ApprovalRequest:
    """The round restarts from step 1 on the original document (signatures
    removed); the withdrawn decisions and their verification codes stay
    recorded under the old round (verify/ reports them superseded)."""
    note = clean_note(note)
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if not can_withdraw(user, req):
            raise Conflict("لا يمكن سحب الاعتماد: الطلب ليس قيد الاعتماد أو اعتمده غيرك بعدك.")
        step_order = req.current_step_order
        _record(req, "withdrawn", user, step_order, note=note)
        ApprovalStepApprover.objects.filter(step__request=req).update(deferred_at=None)
        req.round += 1
        _reset_signatures(req)
        req.steps.update(status="waiting")
        req.steps.filter(step_order=1).update(status="active")
        req.current_step_order = 1
        req.save()
        _notify_step(req, 1)
    log(actor=user, action="approval_withdrawn", target_type="approval_request", target_id=req.id,
        metadata={"round": req.round, "note": bool(note)})
    return req


def last_reminder(req):
    last = req.events.filter(kind="reminded").order_by("-created_at").first()
    return last.created_at if last else None


# --- requester actions ---------------------------------------------------------------------------

def remove_approver(user, req, approver_id) -> dict:
    """The requester takes an approver who has not decided off a pending
    request (user decision 2026-11-21). For a filed request (طلب صرف…) whose
    correspondence exists only for the approval, the person also loses the
    request entirely: it leaves their inbox, search and notifications. On an
    ordinary correspondence they only stop being an approver — the mail the
    sender chose to send them stays."""
    from apps.messaging.models import ConversationMember
    from apps.notifications.models import Notification

    if req.requested_by_id != user.id:
        raise PermissionDenied("Only the requester can change the approvers.")
    approver_id = str(approver_id)
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if req.status != "pending":
            raise Conflict("الطلب ليس قيد الاعتماد.")
        decided = {str(d.step_id) for d in req.decisions.filter(slot_user_id=approver_id, round=req.round)}
        slots = [s for s in ApprovalStepApprover.objects.filter(step__request=req, user_id=approver_id).select_related("step")
                 if str(s.step_id) not in decided and s.step.status in ("active", "waiting")]
        if not slots:
            raise ValidationError({"approver_id": "ليس معتمدًا لم يقرر بعد في هذا الطلب."})
        for slot in slots:
            if slot.step.approvers.count() <= 1:
                raise ValidationError({"approver_id": f"آخر معتمد في الخطوة {slot.step.step_order} — ألغِ الطلب بدلًا من ذلك."})
        for slot in slots:
            slot.delete()
        step = current_step(req)
        approved = step.decisions.filter(decision="approved", round=req.round) if step is not None else None
        if (step is not None and step.status == "active" and step.step_type == "all"
                and approved.count() >= step.approvers.count()):
            last = approved.order_by("-decided_at").first()
            _advance(req, step, last)  # the others had already approved

        hidden = False
        if req.source_file_id and not decided:
            c = req.correspondence
            now = timezone.now()
            hidden = bool(CorrespondenceParticipant.objects.filter(
                correspondence=c, user_id=approver_id, kind__in=("to", "cc"), removed_at__isnull=True
            ).update(removed_at=now))
            ConversationMember.objects.filter(conversation_id=c.thread_id, user_id=approver_id,
                                              removed_at__isnull=True).update(removed_at=now)
            Notification.objects.filter(user_id=approver_id, ref_id__in=[req.id, c.id]).delete()
        else:
            Notification.objects.filter(user_id=approver_id, ref_id=req.id).delete()
    log(actor=user, action="approval_approver_removed", target_type="approval_request", target_id=req.id,
        metadata={"approver_id": approver_id, "slots": len(slots), "hidden": hidden})
    return {"removed": len(slots), "hidden": hidden}


def resubmit(user, req, *, note: str = "", data: bytes | None = None, filename: str = "",
             add_files=None, remove_ids=None, note_files=()) -> ApprovalRequest:
    """«تعديل وإعادة إرسال» a returned request (requester only).

    Without a new document the request goes back to the step that returned
    it: earlier approvals and signatures stay, only the returning decision is
    withdrawn. With a new document (signed requests) nobody has signed it yet,
    so a new round starts at step 1 and every approver signs the new file;
    the earlier round's decisions and verification codes stay recorded.

    Attachments (user decision 2026-12-07): adding or removing «للاطلاع»
    files, or removing an attachment, keeps the signatures; a new main file
    or a new «للتوقيع» file starts a new round.

    ``note_files`` ([(bytes, name, mime)], user decision 2026-12-29): files with the
    resubmission note — any request, signed or not — on the timeline row, read by
    whoever reads the request; they never touch the signatures."""
    from apps.correspondence.services import store_blob

    if req.requested_by_id != user.id:
        raise PermissionDenied("Only the requester can resubmit.")
    note = clean_note(note)
    note_files = [f for f in (note_files or []) if f[0]]
    if len(note_files) > COMMENT_MAX_FILES:
        raise ValidationError({"note_files": f"حتى {COMMENT_MAX_FILES} ملفات مع الملاحظة."})
    add_files = [(d, n or "", k if k in FILE_KINDS else "sign") for d, n, k in (add_files or [])]
    remove_ids = {str(i) for i in (remove_ids or [])}
    if (data or add_files or remove_ids) and not is_signed_request(req):
        raise ValidationError({"file": "استبدال الملف للطلبات المقدّمة بملف فقط."})
    uploads = ([(data, filename, "sign")] if data else []) + add_files
    if uploads:
        _clean_uploads(uploads)
    known = {str(i) for i in req.files.values_list("id", flat=True)}
    if remove_ids - known:
        raise ValidationError({"remove": "ملف غير موجود في هذا الطلب."})
    if req.files.count() - len(remove_ids) + len(add_files) + 1 > MAX_REQUEST_FILES:
        raise ValidationError({"file": f"حتى {MAX_REQUEST_FILES} ملفات في الطلب الواحد."})
    new_main = _store_pdf(user, data, filename) if data else None
    added = [(*_store_pdf(user, d, n), k) for d, n, k in add_files]
    new_file = bool(new_main) or any(k == "sign" for _, _, k in added)
    files_changed = bool(added or remove_ids)
    try:
        with transaction.atomic():
            req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
            if req.status != "returned":
                raise Conflict("لا يُعاد إرسال إلا طلب أُعيد للمراجعة.")
            # Reopened after a rejection: everyone decides again, from step 1.
            reopened = req.reopen_state == "approved"
            returning = None if reopened else (
                req.decisions.filter(decision="returned", round=req.round).select_related("step").first()
            )
            if returning is None and not reopened:
                raise Conflict("لا يوجد قرار إعادة لهذا الطلب.")
            ApprovalStepApprover.objects.filter(step__request=req).update(deferred_at=None)
            if remove_ids:
                req.files.filter(id__in=remove_ids).delete()
            if added:
                last = req.files.order_by("-position").values_list("position", flat=True).first()
                _add_files(req, added, start=(last if last is not None else -1) + 1)
            if new_main:
                req.source_file, req.page_count = new_main
            if new_file or reopened:
                req.round += 1
                _reset_signatures(req)
                start = 1
                req.steps.update(status="waiting")
            else:
                start = returning.step.step_order
                returning.delete()
                req.steps.filter(step_order__gt=start).update(status="waiting")
            req.steps.filter(step_order=start).update(status="active")
            req.status = "pending"
            req.decided_at = None
            req.current_step_order = start
            req.reopen_state = ""
            req.save()
            event = _record(req, "resubmitted_file" if new_file else "resubmitted", user, start, note=note)
            if note_files:
                event.files.set([store_blob(user, d, name=n, mime=m) for d, n, m in note_files])
            _notify_step(req, start)
    except IntegrityError:
        raise Conflict("يوجد طلب اعتماد قائم لهذه المراسلة.")
    log(actor=user, action="approval_resubmitted", target_type="approval_request", target_id=req.id,
        metadata={"new_file": new_file, "files_changed": files_changed, "added": len(added), "removed": len(remove_ids),
                  "step_order": start, "round": req.round, "note": bool(note), "reopened": reopened,
                  "note_files": len(note_files)})
    return req


# --- «طلب إعادة فتح» after a rejection (user decision 2026-12-29) ----------------------------------
#
# The requester asks, with the reason, within REOPEN_DAYS of the rejection; the
# executive approves or refuses. Approved: the request is «معاد للمراجعة» and
# the requester resubmits (note, new file) — a new round from step 1, the
# earlier round kept in the timeline. Refused: final for this rejection.

REOPEN_DAYS = 30


def reopen_deadline(req):
    return req.decided_at + timedelta(days=REOPEN_DAYS) if req.decided_at else None


def can_request_reopen(user, req) -> bool:
    deadline = reopen_deadline(req)
    return (
        req.status == "rejected" and req.requested_by_id == user.id and req.reopen_state == ""
        and not req.presigned_by_id and req.workflow_id is not None
        and deadline is not None and timezone.now() <= deadline
    )


def can_decide_reopen(user, req) -> bool:
    return (req.status == "rejected" and req.reopen_state == "pending"
            and user.id != req.requested_by_id and is_executive(user))


def request_reopen(user, req, *, reason: str) -> ApprovalRequest:
    reason = clean_note(reason)
    if not reason:
        raise ValidationError({"reason": "اكتب سبب طلب إعادة الفتح."})
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().select_related("correspondence").get(pk=req.pk)
        if not can_request_reopen(user, req):
            if req.requested_by_id != user.id:
                raise PermissionDenied("يطلب إعادة الفتح مقدّم الطلب فقط.")
            if req.reopen_state == "pending":
                raise Conflict("طلب إعادة الفتح بانتظار قرار المدير التنفيذي.")
            if req.reopen_state == "refused":
                raise Conflict("رُفض طلب إعادة الفتح من قبل — قدّم طلبًا جديدًا.")
            raise Conflict(f"إعادة الفتح للطلب المرفوض خلال {REOPEN_DAYS} يومًا من رفضه.")
        executives = [
            a.user for a in _executive_assignments().exclude(user=user).select_related("user")
        ]
        executives = list({u.id: u for u in executives}.values())
        if not executives:
            raise Conflict("لا يوجد مدير تنفيذي يقرر طلب إعادة الفتح.")
        req.reopen_state = "pending"
        req.reopen_requested_at = timezone.now()
        req.save(update_fields=["reopen_state", "reopen_requested_at"])
        _record(req, "reopen_requested", user, req.current_step_order or 1, note=reason)
        # Read access comes only from participation: the executive becomes a CC reader.
        for u in executives:
            _add_cc_reader(req, u)
        notify([u.id for u in executives], "approval_reopen_requested", ref_type="approval_request", ref_id=req.id,
               actor=user)
    log(actor=user, action="approval_reopen_requested", target_type="approval_request", target_id=req.id,
        metadata={"executives": len(executives)})
    return req


def decide_reopen(user, req, *, approve: bool, note: str = "") -> ApprovalRequest:
    note = clean_note(note)
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if not can_decide_reopen(user, req):
            if req.reopen_state != "pending" or req.status != "rejected":
                raise Conflict("لا يوجد طلب إعادة فتح بانتظار القرار.")
            raise PermissionDenied("يقرر إعادة الفتح المدير التنفيذي.")
        step_order = req.current_step_order or 1
        if approve:
            req.reopen_state = "approved"
            req.status = "returned"
            req.save(update_fields=["reopen_state", "status"])
            _record(req, "reopen_approved", user, step_order, note=note)
            # The requester resubmits; whoever rejected learns it is open again.
            rejecters = set(req.decisions.filter(decision="rejected", round=req.round).values_list("approver_id", flat=True))
            notify([req.requested_by_id], "approval_reopened", ref_type="approval_request", ref_id=req.id, actor=user)
            others = sorted(rejecters - {user.id, req.requested_by_id}, key=str)
            if others:
                notify(others, "approval_reopened", ref_type="approval_request", ref_id=req.id, actor=user)
        else:
            req.reopen_state = "refused"
            req.save(update_fields=["reopen_state"])
            _record(req, "reopen_refused", user, step_order, note=note)
            notify([req.requested_by_id], "approval_reopen_refused", ref_type="approval_request", ref_id=req.id,
                   actor=user)
    log(actor=user, action="approval_reopen_decided", target_type="approval_request", target_id=req.id,
        metadata={"approved": approve, "note": bool(note)})
    return req


def can_cancel(user, req) -> bool:
    """Before approval: the requester. Approved and not yet carried out
    (user decision 2026-12-23 — e.g. paid from another transfer): the requester,
    the executor or the executive, with the reason. Never once executed."""
    if req.status == "pending":
        return req.requested_by_id == user.id
    if req.status == "approved":
        return user.id in (req.requested_by_id, req.executor_id) or is_executive(user)
    return False


def cancel_request(user, req, *, note: str = "") -> ApprovalRequest:
    note = clean_note(note)
    with transaction.atomic():
        req = ApprovalRequest.objects.select_for_update().get(pk=req.pk)
        if req.status not in ("pending", "approved"):
            raise Conflict("الطلب لا يُلغى بعد تنفيذه أو إغلاقه.")
        if not can_cancel(user, req):
            raise PermissionDenied("يلغي الطلب المعتمد مقدّمه أو منفّذه أو المدير التنفيذي.")
        after = req.status == "approved"
        if after and not note:
            raise ValidationError({"note": "اكتب سبب إلغاء الطلب المعتمد."})
        req.steps.filter(status__in=["active", "waiting"]).update(status="cancelled")
        req.status = "cancelled"
        req.decided_at = timezone.now()
        req.save(update_fields=["status", "decided_at"])
        if after or note:
            _record(req, "cancelled", user, req.current_step_order or 1, note=note)
        if after:
            audience = set(_execution_audience(req, user))
            if req.executor_id and req.executor_id != user.id:
                audience.add(req.executor_id)
            notify(sorted(audience, key=str), "approval_cancelled", ref_type="approval_request", ref_id=req.id,
                   actor=user)
            notify_watchers(req, "approval_cancelled", actor=user)
    log(actor=user, action="approval_cancelled", target_type="approval_request", target_id=req.id,
        metadata={"after_approval": after, "note": bool(note)})
    return req


def complete_request(user, req) -> ApprovalRequest:
    if req.requested_by_id != user.id:
        raise PermissionDenied("Only the requester can complete.")
    if req.status != "approved":
        raise Conflict("لا يُكمل إلا طلب معتمد.")
    if req.executor_id:
        raise Conflict("هذا الطلب يُنفّذه المسؤول عن تنفيذه.")
    req.status = "completed"
    req.completed_at = timezone.now()
    req.save(update_fields=["status", "completed_at"])
    log(actor=user, action="approval_completed", target_type="approval_request", target_id=req.id)
    return req


# --- listings ------------------------------------------------------------------------------------

def pending_for(user) -> list[ApprovalRequest]:
    """Requests whose active step has a slot this user may fill now."""
    now = timezone.now()
    delegators = list(active_delegations(now).filter(delegate=user).values_list("delegator_id", flat=True))
    candidates = (
        ApprovalRequest.objects.filter(
            status="pending",
            steps__status="active",
            steps__approvers__user_id__in=[user.id, *delegators],
        )
        .select_related("correspondence", "requested_by")
        .distinct()
        .order_by("created_at")
    )
    items = [r for r in candidates if can_read(user, r.correspondence) and available_slot(user, r)]
    if is_executive(user):
        # Waiting for the direct manager — the executive sees it now too.
        seen = {r.id for r in items}
        early = (
            ApprovalRequest.objects.filter(status="pending", steps__status="waiting", steps__approvers__user=user)
            .exclude(id__in=seen).select_related("correspondence", "requested_by").distinct()
        )
        items += [r for r in early if can_read(user, r.correspondence) and early_step(user, r)]
        # «طلب إعادة فتح» of a rejected request: the executive decides it.
        reopen = (
            ApprovalRequest.objects.filter(status="rejected", reopen_state="pending")
            .exclude(requested_by=user).select_related("correspondence", "requested_by")
        )
        items += [r for r in reopen if can_read(user, r.correspondence)]
        items.sort(key=lambda r: r.created_at)
    return items
