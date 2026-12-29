"""Approval workflow engine models per docs/phase1/04-erd.md §4.2 (ح).

Templates (``ApprovalWorkflow`` + ``ApprovalStep``) describe who approves;
a request snapshots them into ``ApprovalRequestStep`` + ``ApprovalStepApprover``
at creation time so later template edits never change a running request.

Every approver must already be a participant of the correspondence: they read
it like any recipient. The engine adds no read path of its own
(docs/phase1/05 §5.3).

``ApprovalDecision.content_hash`` records which content version was decided on
(SHA-256 of the content) — evidence, NOT a legally recognized signature.
"""
import uuid

from django.conf import settings
from django.db import models
from django.db.models import F, Q
from django.utils import timezone

STEP_TYPES = [
    ("all", "جميع معتمدي الخطوة"),
    ("any", "أي معتمد في الخطوة"),
]


class ApprovalWorkflow(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=200)
    institute = models.ForeignKey("org.Institute", on_delete=models.PROTECT, null=True, blank=True)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, null=True, blank=True)
    department = models.ForeignKey("org.Department", on_delete=models.PROTECT, null=True, blank=True)
    version = models.IntegerField(default=1)
    is_active = models.BooleanField(default=True)
    # A request type (expense, leave…): employees file it with a document from
    # «طلب جديد», and every approval stamps the approver's signature on it.
    signable = models.BooleanField(default=False)
    # «بعد الاعتماد يُنفّذه»: the employee who carries out an approved request
    # (e.g. the accountant who transfers an expense). None = nothing to execute.
    executor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    # «يقبل طلبات موقّعة مسبقًا» (user decision 2026-12-05): a request already
    # signed on paper goes straight to the executor; the named signer is told
    # and may answer «لم أوقّعه». Off unless the administrator turns it on.
    allow_presigned = models.BooleanField(default=False)
    # «بعد التنفيذ يدققه» (user decision 2026-12-06): once executed, the request
    # goes to this employee to audit. None = it ends at «منفَّذ».
    auditor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    # «مهلة التدقيق» (user decision 2026-12-11): hours the auditor has; past them
    # the audit closes by itself («تدقيق تلقائي»). None = no deadline.
    audit_hours = models.PositiveSmallIntegerField(null=True, blank=True)
    # «من يقدّمه» (user decision 2026-12-08): role codes allowed to file it
    # ("branch_manager", "regional_manager"); empty = every employee.
    FILER_ROLES = ("branch_manager", "regional_manager")
    filer_roles = models.JSONField(default=list, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="approval_workflows"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "approval_workflows"

    def __str__(self):
        return f"{self.name} v{self.version}"


class ApprovalObserver(models.Model):
    """«مطّلعون على كل الطلبات» (user decision 2026-12-06): e.g. the executive
    director. Every request filed from now on adds them as «نسخة للعلم» (a CC
    reader of the request's correspondence — participation, not a permission)
    unless they already take part in it (approver, signer, requester, executor)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    added_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "approval_observers"


class ApprovalStep(models.Model):
    """Template step. approver_selector: {"user": "<uuid>"} or
    {"role": "<role code>", "scope": "sender_institute|sender_branch|sender_department"}."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workflow = models.ForeignKey(ApprovalWorkflow, on_delete=models.CASCADE, related_name="steps")
    step_order = models.PositiveSmallIntegerField()
    step_type = models.CharField(max_length=8, choices=STEP_TYPES, default="all")
    approver_selectors = models.JSONField(default=list)
    timeout_hours = models.PositiveIntegerField(null=True, blank=True)

    class Meta:
        db_table = "approval_steps"
        constraints = [
            models.UniqueConstraint(fields=["workflow", "step_order"], name="uq_approval_step_order"),
            models.CheckConstraint(condition=Q(step_order__gte=1), name="ck_approval_step_order_pos"),
        ]


class ApprovalRequest(models.Model):
    STATUSES = [
        ("pending", "قيد الاعتماد"),
        ("approved", "معتمد"),
        ("rejected", "مرفوض"),
        ("returned", "معاد للمراجعة"),
        ("completed", "مكتمل"),
        ("cancelled", "ملغى"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workflow = models.ForeignKey(ApprovalWorkflow, on_delete=models.PROTECT, null=True, blank=True)
    workflow_version = models.IntegerField(null=True, blank=True)
    subject_type = models.CharField(max_length=32, default="correspondence")
    correspondence = models.ForeignKey(
        "correspondence.Correspondence", on_delete=models.PROTECT, related_name="approval_requests"
    )
    # SHA-256 of the correspondence's MLS ciphertext — the exact version reviewed.
    content_hash = models.BinaryField(max_length=32)
    status = models.CharField(max_length=16, choices=STATUSES, default="pending")
    current_step_order = models.PositiveSmallIntegerField(default=1)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="approval_requests"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    # Signed requests: the uploaded document (as PDF) and its latest signed copy.
    source_file = models.ForeignKey(
        "correspondence.StoredFile", on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    signed_file = models.ForeignKey(
        "correspondence.StoredFile", on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    signature_count = models.PositiveSmallIntegerField(default=0)
    # Pages of the document, and how many signatures each page already carries
    # ({"1": 2, "3": 1}) — every approver chooses the page they sign.
    page_count = models.PositiveSmallIntegerField(default=0)  # 0 = not counted yet (older requests)
    page_signatures = models.JSONField(default=dict, blank=True)
    # Where each stamped box sits: [{"page", "x", "y", "w", "h"}] in PDF points
    # from the page's top-left — a new signature may not cover an earlier one.
    signature_boxes = models.JSONField(default=list, blank=True)
    # Resubmitting a returned request with a new document starts a new round:
    # everyone signs the new file; the earlier round's decisions stay recorded.
    round = models.PositiveSmallIntegerField(default=1)
    # «يُرسل بعد الاعتماد إلى»: on final approval the (signed) letter goes to
    # these people from the final approver, the requester in CC.
    deliver_to = models.JSONField(default=list, blank=True)
    deliver_cc = models.JSONField(default=list, blank=True)
    # «نسخة للعلم» (chosen by the requester when filing): CC readers of the
    # request correspondence from the start — they follow it, never decide.
    watchers = models.JSONField(default=list, blank=True)
    delivered_correspondence = models.ForeignKey(
        "correspondence.Correspondence", on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    # Execution after approval (snapshot of the type's executor when filed):
    # approved = «بانتظار التنفيذ», completed = «منفَّذ» (completed_at), with an
    # optional receipt. «تعذّر التنفيذ» keeps it approved and marks it here.
    executor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    execution_file = models.ForeignKey(
        "correspondence.StoredFile", on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    execution_blocked_at = models.DateTimeField(null=True, blank=True)
    # Filed as already signed (outside the system), by whom per the requester —
    # no steps; it starts approved. If that person answers «لم أوقّعه» the
    # request stops (rejected) and this records when.
    presigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    presigned_disputed_at = models.DateTimeField(null=True, blank=True)
    # Audit after execution (the type's auditor when it was executed). The
    # status stays «completed»; audit_state: "" none, "pending" with the
    # auditor, "flagged" back with the executor to fix, "passed" «سليم».
    AUDIT_STATES = [("", "بلا تدقيق"), ("pending", "بانتظار التدقيق"), ("flagged", "ملاحظة تدقيق"), ("passed", "مدقَّق")]
    auditor = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    audit_state = models.CharField(max_length=8, choices=AUDIT_STATES, default="", blank=True)
    audited_at = models.DateTimeField(null=True, blank=True)
    # «مهلة التدقيق»: while pending, when it closes by itself; the reminder sent;
    # and whether «مدقَّق» came from the deadline («تدقيق تلقائي») not the auditor.
    audit_due_at = models.DateTimeField(null=True, blank=True)
    audit_reminded_at = models.DateTimeField(null=True, blank=True)
    audit_auto = models.BooleanField(default=False)
    # «طلب إعادة فتح» (user decision 2026-12-29): after a rejection the requester
    # asks within REOPEN_DAYS, the executive decides. "" none, "pending" asked,
    # "approved" reopened (status back to returned until resubmitted — then a
    # new round from step 1 and "" again), "refused" final for this rejection.
    REOPEN_STATES = [("", "—"), ("pending", "بانتظار قرار إعادة الفتح"), ("approved", "أُعيد فتحه"),
                     ("refused", "رُفضت إعادة الفتح")]
    reopen_state = models.CharField(max_length=8, choices=REOPEN_STATES, default="", blank=True)
    reopen_requested_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "approval_requests"
        constraints = [
            # At most one live request per correspondence.
            models.UniqueConstraint(
                fields=["correspondence"],
                condition=Q(status="pending"),
                name="uq_approval_one_pending_per_subject",
            ),
        ]
        indexes = [models.Index(fields=["status", "current_step_order"], name="idx_approval_status_step")]

    def __str__(self):
        return f"{self.correspondence_id}:{self.status}"


class ApprovalRequestFile(models.Model):
    """«طلب واحد بمرفقاته» (user decision 2026-12-07): the request's files
    beyond the main document (``ApprovalRequest.source_file``). «للتوقيع»
    files are signed by every approver like the main one (same decision, same
    verification code), each with its own signed copy; «للاطلاع» files are
    read only. The decision is one for the whole request."""

    KINDS = [("sign", "للتوقيع"), ("view", "للاطلاع فقط")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(ApprovalRequest, on_delete=models.CASCADE, related_name="files")
    position = models.PositiveSmallIntegerField(default=0)
    kind = models.CharField(max_length=4, choices=KINDS, default="sign")
    source_file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, related_name="+")
    signed_file = models.ForeignKey(
        "correspondence.StoredFile", on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    signature_count = models.PositiveSmallIntegerField(default=0)
    page_count = models.PositiveSmallIntegerField(default=0)
    page_signatures = models.JSONField(default=dict, blank=True)
    signature_boxes = models.JSONField(default=list, blank=True)

    class Meta:
        db_table = "approval_request_files"
        ordering = ["position", "id"]


class ApprovalRequestStep(models.Model):
    STATUSES = [
        ("waiting", "بالانتظار"),
        ("active", "جارية"),
        ("approved", "معتمدة"),
        ("rejected", "مرفوضة"),
        ("returned", "معادة"),
        ("cancelled", "ملغاة"),
        # The executive decided the request directly, before this step was reached.
        ("skipped", "تم تخطيها"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(ApprovalRequest, on_delete=models.CASCADE, related_name="steps")
    step_order = models.PositiveSmallIntegerField()
    step_type = models.CharField(max_length=8, choices=STEP_TYPES)
    status = models.CharField(max_length=16, choices=STATUSES, default="waiting")
    due_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "approval_request_steps"
        constraints = [
            models.UniqueConstraint(fields=["request", "step_order"], name="uq_request_step_order"),
        ]


class ApprovalStepApprover(models.Model):
    """One approver slot in a request step (snapshot)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    step = models.ForeignKey(ApprovalRequestStep, on_delete=models.CASCADE, related_name="approvers")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    # «تأجيل»: the approver keeps the request and decides later (cleared on decision).
    deferred_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "approval_step_approvers"
        constraints = [models.UniqueConstraint(fields=["step", "user"], name="uq_step_approver")]


class ApprovalDecision(models.Model):
    DECISIONS = [
        ("approved", "اعتماد"),
        ("rejected", "رفض"),
        ("returned", "إعادة"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(ApprovalRequest, on_delete=models.CASCADE, related_name="decisions")
    step = models.ForeignKey(ApprovalRequestStep, on_delete=models.CASCADE, related_name="decisions")
    # The slot this decision fills (the assigned approver) …
    slot_user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    # … and who actually decided (differs only under delegation).
    approver = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="approval_decisions"
    )
    delegation = models.ForeignKey(
        "ApprovalDelegation", on_delete=models.PROTECT, null=True, blank=True, related_name="decisions"
    )
    decision = models.CharField(max_length=16, choices=DECISIONS)
    content_hash = models.BinaryField(max_length=32)
    decided_at = models.DateTimeField(auto_now_add=True)
    # Signed requests: the code printed in the signature box (XXXX-XXXX) —
    # anyone in the system checks it at «التحقق من توقيع».
    verify_code = models.CharField(max_length=9, null=True, blank=True, unique=True)
    signed_page = models.PositiveSmallIntegerField(null=True, blank=True)
    round = models.PositiveSmallIntegerField(default=1)

    class Meta:
        db_table = "approval_decisions"
        constraints = [
            # Duplicate-approval guard: a slot is filled exactly once per round.
            models.UniqueConstraint(fields=["step", "slot_user", "round"], name="uq_decision_step_slot_round"),
            models.CheckConstraint(
                condition=Q(delegation__isnull=False) | Q(approver=F("slot_user")),
                name="ck_decision_self_or_delegated",
            ),
        ]


class ApprovalEvent(models.Model):
    """The request's timeline: every decision, deferral and resubmission, with
    the optional note (sealed, apps.vault purpose "approval-note", bound to
    the row). Notifications never carry the note (SEC-11)."""

    KINDS = [
        ("approved", "اعتماد"),
        ("rejected", "رفض"),
        ("returned", "إعادة للمراجعة"),
        ("deferred", "تأجيل"),
        ("resubmitted", "إعادة إرسال"),
        ("resubmitted_file", "إعادة إرسال بملف جديد"),
        ("skipped", "تخطٍّ من المدير التنفيذي"),
        # The same person approves a later step too: their earlier approval counts.
        ("carried", "اعتماد سابق يُحتسب"),
        # The executive reminded the earlier approvers to sign.
        ("reminded", "تذكير بالتوقيع"),
        # The only approver so far took their approval (and signature) back: the round restarts.
        ("withdrawn", "سحب الاعتماد"),
        # A comment or a reply to a note (user decision 2026-11-26): the note is the text.
        ("comment", "تعليق"),
        # After approval: the executor carried it out, or could not (with the reason).
        ("executed", "تم التنفيذ"),
        ("not_executed", "تعذّر التنفيذ"),
        # Cancelled (after approval: with the reason — e.g. paid from another transfer).
        ("cancelled", "إلغاء الطلب"),
        # Filed as already signed outside the system, and the named signer's «لم أوقّعه».
        ("presigned", "رُفع موقّعًا مسبقًا"),
        ("disputed", "أفاد الموقّع أنه لم يوقّع"),
        # Audit after execution: «سليم»، «ملاحظة تدقيق» (back to the executor), and the executor's resend.
        ("audit_passed", "تم التدقيق — سليم"),
        ("audit_flagged", "ملاحظة تدقيق"),
        ("audit_resent", "أُعيد للتدقيق"),
        # «مهلة التدقيق» passed: closed as audited by itself (actor = the auditor whose time ran out).
        ("audit_auto_passed", "تدقيق تلقائي — انتهت مهلة المدقق"),
        # A central manager re-opened the auto-closed audit: the auditor gets a fresh chance.
        ("audit_reopened", "إعادة فتح التدقيق — فرصة جديدة للمدقق"),
        # Execution receipt edits (only the receipt document; the request lifecycle never changes).
        ("receipt_replaced", "استبدال إيصال التنفيذ"),
        ("receipt_removed", "حذف إيصال التنفيذ"),
        ("receipt_correction_requested", "طلب تصحيح إيصال التنفيذ"),
        ("receipt_correction_approved", "اعتماد تصحيح إيصال التنفيذ"),
        ("receipt_correction_rejected", "رفض تصحيح إيصال التنفيذ"),
        # After a rejection: the requester asks to reopen (the reason is the note), the executive decides.
        ("reopen_requested", "طلب إعادة فتح"),
        ("reopen_approved", "موافقة على إعادة الفتح"),
        ("reopen_refused", "رفض إعادة الفتح"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(ApprovalRequest, on_delete=models.CASCADE, related_name="events")
    round = models.PositiveSmallIntegerField(default=1)
    step_order = models.PositiveSmallIntegerField()
    kind = models.CharField(max_length=32, choices=KINDS)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    # Delegated decisions: the approver whose slot was filled.
    on_behalf_of = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    note_enc = models.BinaryField(null=True, blank=True)
    # A comment answering another timeline row (a decision's note, or a comment).
    reply_to = models.ForeignKey("self", on_delete=models.CASCADE, null=True, blank=True, related_name="replies")
    # Files on a comment or reply (user decision 2026-12-29): whoever reads the request downloads them.
    files = models.ManyToManyField("correspondence.StoredFile", blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "approval_events"
        indexes = [models.Index(fields=["request", "created_at"], name="idx_approval_event_time")]


class ExecutionReceipt(models.Model):
    """Every execution-receipt version attached to a request. Old versions are
    closed (``superseded_at``), never deleted from the database or storage."""

    END_REASONS = [
        ("", "الإيصال الحالي"),
        ("removed", "حُذف قبل الاطلاع"),
        ("replaced", "استُبدل قبل الاطلاع"),
        ("corrected", "استُبدل بتصحيح معتمد"),
        ("audit_resend", "استُبدل عند إعادة التدقيق"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(ApprovalRequest, on_delete=models.CASCADE, related_name="execution_receipts")
    file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, related_name="+")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    # Set to the file's upload instant on new uploads so an auditor message sent
    # while the executor was uploading still counts as «بعد رفع الإيصال».
    created_at = models.DateTimeField(default=timezone.now)
    superseded_at = models.DateTimeField(null=True, blank=True)
    end_reason = models.CharField(max_length=16, choices=END_REASONS, default="", blank=True)
    ended_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )

    class Meta:
        db_table = "approval_execution_receipts"
        constraints = [
            models.UniqueConstraint(fields=["file"], name="uq_execution_receipt_file"),
            models.UniqueConstraint(
                fields=["request"], condition=Q(superseded_at__isnull=True), name="uq_execution_receipt_current"
            ),
        ]
        ordering = ["-created_at", "-id"]


class ExecutionReceiptView(models.Model):
    """A participant other than the uploader opened/previewed/downloaded the
    receipt. Recorded from the attachment download endpoint (web and mobile)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    receipt = models.ForeignKey(ExecutionReceipt, on_delete=models.CASCADE, related_name="views")
    viewer = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    first_viewed_at = models.DateTimeField(auto_now_add=True)
    last_viewed_at = models.DateTimeField(auto_now=True)
    views_count = models.PositiveIntegerField(default=1)

    class Meta:
        db_table = "approval_execution_receipt_views"
        constraints = [
            models.UniqueConstraint(fields=["receipt", "viewer"], name="uq_execution_receipt_viewer"),
        ]
        ordering = ["first_viewed_at", "id"]


class ExecutionReceiptCorrection(models.Model):
    """«طلب تصحيح الإيصال» once direct editing is locked. Either the request's
    auditor or a central executive decides independently; the first decision
    closes the request."""

    STATUSES = [("pending", "بانتظار المراجعة"), ("approved", "معتمد"), ("rejected", "مرفوض")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    request = models.ForeignKey(ApprovalRequest, on_delete=models.CASCADE, related_name="receipt_corrections")
    old_receipt = models.ForeignKey(ExecutionReceipt, on_delete=models.PROTECT, related_name="corrections")
    new_file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, related_name="+")
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    reason_enc = models.BinaryField()
    status = models.CharField(max_length=12, choices=STATUSES, default="pending")
    decided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+"
    )
    decision_note_enc = models.BinaryField(null=True, blank=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "approval_execution_receipt_corrections"
        constraints = [
            models.UniqueConstraint(
                fields=["request"], condition=Q(status="pending"), name="uq_receipt_correction_one_pending"
            ),
        ]
        ordering = ["-created_at", "-id"]


class ApprovalDelegation(models.Model):
    """Temporary delegation of approval authority. The delegate still needs
    to be a participant of a correspondence to act on it (content access is
    never delegated)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    delegator = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="delegations_given"
    )
    delegate = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="delegations_received"
    )
    starts_at = models.DateTimeField()
    ends_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "approval_delegations"
        constraints = [
            models.CheckConstraint(condition=Q(ends_at__gt=F("starts_at")), name="ck_delegation_window"),
            models.CheckConstraint(condition=~Q(delegator=F("delegate")), name="ck_delegation_not_self"),
        ]


class UserSignature(models.Model):
    """An approver's handwritten signature, drawn once and reused for signed
    requests. Sealed (apps.vault, purpose "signature", bound to the user)."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, primary_key=True, related_name="signature"
    )
    image_enc = models.BinaryField()
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "user_signatures"
