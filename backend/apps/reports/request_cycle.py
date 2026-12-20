"""«تقرير دورة الطلبات» (user decision 2026-12-20): for a signable request
type (default «طلب صرف مصروفات») every request with its full lifecycle —
who approved at each step, who executed, who audited, and the done / not-done
state of every stage, with names and timestamps.

Unlike the aggregate reports in services.py this one carries names: it is the
on-screen consolidation of what the executive director and the system
administrator may already read request by request (they are CC on every
request as «مطّلعون»). Gate: central reports.view_metadata only, and every
view and export is audited. It never carries note text or content — statuses,
names and times only.

The audit stage counts only when actually reached (completed with an auditor);
a request still pending approval or awaiting execution is never «لم يدقق».
"""
import uuid
from io import BytesIO

from django.utils import timezone
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.approvals import services as approval_services
from apps.approvals.models import ApprovalRequest, ApprovalWorkflow
from apps.approvals.signing import FONT_PATH, _ar
from apps.authorization.services import has_permission
from apps.correspondence.services import correspondence_content
from apps.org.models import Branch
from apps.textsearch import normalize

from .services import parse_period

DEFAULT_TYPE_NAME = "طلب صرف مصروفات"
MAX_ROWS = 500
SCAN_CAP = 2000  # when searching by text, scan at most this many of the period

STATUS_LABELS = dict(ApprovalRequest.STATUSES)
DECISION_LABELS = {"approved": "اعتمد", "rejected": "رفض", "returned": "أعاد للمراجعة"}
EXECUTION_LABELS = {
    "none": "لم يبدأ التنفيذ",
    "waiting": "بانتظار التنفيذ",
    "blocked": "تعذّر التنفيذ",
    "executed": "تم التنفيذ",
}
AUDIT_LABELS = {
    "": "—",  # لم تصل إلى مرحلة التدقيق أصلًا
    "pending": "لم يدقق",  # وصلت للتدقيق ولم تُدقَّق بعد — تظهر تلقائيًا عند دخول المرحلة
    "flagged": "ملاحظة تدقيق — عند المنفّذ",
    "passed": "تم التدقيق — سليم",
    "auto": "تدقيق تلقائي",
}
# Timeline rows that are not the current round's decisions (those live in steps).
TIMELINE_KINDS = {
    "deferred": "تأجيل",
    "withdrawn": "سحب الاعتماد",
    "resubmitted": "إعادة إرسال",
    "resubmitted_file": "إعادة إرسال بملف جديد",
    "reminded": "تذكير بالتوقيع",
    "skipped": "تخطٍّ من المدير التنفيذي",
    "carried": "اعتماد سابق يُحتسب",
    "presigned": "رُفع موقّعًا مسبقًا",
    "disputed": "أفاد الموقّع أنه لم يوقّع",
    "executed": "تم التنفيذ",
    "not_executed": "تعذّر التنفيذ",
    "audit_passed": "تم التدقيق — سليم",
    "audit_flagged": "ملاحظة تدقيق",
    "audit_resent": "أُعيد للتدقيق",
    "audit_auto_passed": "تدقيق تلقائي — انتهت مهلة المدقق",
    "audit_reopened": "إعادة فتح التدقيق — فرصة جديدة للمدقق",
}


def require_access(user) -> None:
    """The report names employees across every branch — central viewers only."""
    if not has_permission(user, "reports.view_metadata", unit=None):
        raise PermissionDenied("التقرير متاح للمدير التنفيذي ومدير النظام فقط.")


def cycle_meta(user) -> dict:
    """The page's selectors: every signable type (hidden ones too) and the branches."""
    require_access(user)
    types = [
        {"id": str(w.id), "name": w.name, "is_active": w.is_active}
        for w in ApprovalWorkflow.objects.filter(signable=True).order_by("name", "created_at")
    ]
    branches = [
        {"id": str(b.id), "name": b.name, "institute": b.institute.name}
        for b in Branch.objects.filter(is_active=True).select_related("institute")
        .order_by("institute__name", "name")
    ]
    return {"types": types, "branches": branches, "default_type_name": DEFAULT_TYPE_NAME}


def _user_ref(user) -> dict:
    return {"id": str(user.id), "full_name": user.shown_name, "username": user.username}


def _uuid(value, field: str) -> uuid.UUID | None:
    if not value:
        return None
    try:
        return uuid.UUID(str(value))
    except (ValueError, AttributeError, TypeError):
        raise ValidationError({field: "معرّف غير صالح."})


def _resolve_workflow(type_id):
    if type_id is None:
        return None
    workflow = ApprovalWorkflow.objects.filter(id=type_id, signable=True).first()
    if workflow is None:
        raise ValidationError({"type": "نوع طلب غير معروف."})
    return workflow


def _step_rows(req) -> list[dict]:
    steps = []
    for step in sorted(req.steps.all(), key=lambda s: s.step_order):
        decisions = [d for d in step.decisions.all() if d.round == req.round]
        by_slot = {str(d.slot_user_id): d for d in decisions}
        approvers = []
        for slot in step.approvers.all():
            d = by_slot.get(str(slot.user_id))
            approvers.append(
                {
                    "user": _user_ref(slot.user),
                    "decision": d.decision if d else None,
                    "decided_at": d.decided_at.isoformat() if d else None,
                    "delegated": bool(d and d.delegation_id),
                    "deferred_at": slot.deferred_at.isoformat() if slot.deferred_at else None,
                }
            )
        steps.append(
            {
                "step_order": step.step_order,
                "step_type": step.step_type,
                "status": step.status,
                "approvers": approvers,
            }
        )
    return steps


def _execution_state(req) -> dict:
    if req.status == "completed":
        state, at = "executed", req.completed_at
    elif req.status == "approved":
        state, at = ("blocked", req.execution_blocked_at) if req.execution_blocked_at else ("waiting", None)
    else:
        state, at = "none", None
    return {
        "executor": _user_ref(req.executor) if req.executor_id else None,
        "state": state,
        "at": at.isoformat() if at else None,
        "has_receipt": bool(req.execution_file_id),
    }


def _audit_state(req) -> dict:
    # «وصلت لمرحلة التدقيق» = نُفِّذت ويُدقِّقها مدقق (عند التنفيذ يصبح audit_state
    # «pending»). قبلها ليست «لم يدقق» — المرحلة الحالية اعتماد/تنفيذ، والتدقيق
    # لم يبدأ (user decision 2026-12-20: لا تُعدّ معاملة «لم يدقق» قبل بلوغها
    # مرحلة التدقيق فعليًا).
    reached = req.status == "completed" and req.auditor_id is not None
    return {
        "auditor": _user_ref(req.auditor) if req.auditor_id else None,
        "state": req.audit_state if reached else "",
        "reached": reached,
        "at": req.audited_at.isoformat() if req.audited_at else None,
        "auto": req.audit_auto if reached else False,
        "due_at": req.audit_due_at.isoformat() if req.audit_due_at else None,
    }


def _row(req, content, viewer) -> dict:
    c = req.correspondence
    membership = c.sender_membership
    branch = membership.branch if membership and membership.branch_id else None
    return {
        "id": str(req.id),
        "correspondence_id": str(c.id),
        "reference_number": c.reference_number,
        "title": (content or {}).get("subject") or None,
        "workflow_name": req.workflow.name if req.workflow_id else None,
        "requester": _user_ref(req.requested_by),
        "branch": branch.name if branch else None,
        "institute": membership.institute.name if membership and membership.institute_id else None,
        "created_at": req.created_at.isoformat(),
        "status": req.status,
        "decided_at": req.decided_at.isoformat() if req.decided_at else None,
        "completed_at": req.completed_at.isoformat() if req.completed_at else None,
        "round": req.round,
        "presigned": (
            {"by": _user_ref(req.presigned_by), "disputed_at": req.presigned_disputed_at.isoformat() if req.presigned_disputed_at else None}
            if req.presigned_by_id else None
        ),
        "delivered": bool(req.delivered_correspondence_id),
        "steps": _step_rows(req),
        "execution": _execution_state(req),
        "audit": _audit_state(req),
        # إعادة فتح «تدقيق تلقائي» من التقرير نفسه — للمركزي دون شرط قراءة الطلب.
        "can_reopen": approval_services.can_reopen_audit(viewer, req),
        "timeline": [
            {"kind": e.kind, "label": TIMELINE_KINDS[e.kind], "actor": _user_ref(e.actor),
             "step_order": e.step_order, "round": e.round, "created_at": e.created_at.isoformat()}
            for e in sorted(req.events.all(), key=lambda x: x.created_at)
            if e.kind in TIMELINE_KINDS
        ],
    }


def _summary(rows) -> dict:
    by_status = {k: 0 for k, _ in ApprovalRequest.STATUSES}
    execution = {"executed": 0, "waiting": 0, "blocked": 0, "none": 0}
    audit = {"pending": 0, "flagged": 0, "passed": 0, "auto": 0}
    presigned = 0
    for row in rows:
        by_status[row["status"]] = by_status.get(row["status"], 0) + 1
        execution[row["execution"]["state"]] += 1
        # «التدقيق التلقائي» حالة مستقلة: ما أغلقه النظام بلا تدقيق بشري لا
        # يُحتسب ضمن «تم التدقيق» أبدًا — يُعدّ مرة واحدة تحت auto وحدها.
        if row["audit"]["reached"]:
            if row["audit"]["auto"]:
                audit["auto"] += 1
            elif row["audit"]["state"]:
                audit[row["audit"]["state"]] = audit.get(row["audit"]["state"], 0) + 1
        if row["presigned"]:
            presigned += 1
    return {"total": len(rows), "by_status": by_status, "execution": execution, "audit": audit, "presigned": presigned}


def build_cycle(*, user, type_id=None, date_from=None, date_to=None, branch_id=None, status="",
                 execution="", audit="", q="") -> dict:
    require_access(user)
    start, end = parse_period(date_from, date_to)
    workflow = _resolve_workflow(_uuid(type_id, "type"))
    branch_uuid = _uuid(branch_id, "branch")
    branch = None
    if branch_uuid:
        branch = Branch.objects.filter(id=branch_uuid, is_active=True).first()
        if branch is None:
            raise ValidationError({"branch": "فرع غير معروف."})
    if status and status not in dict(ApprovalRequest.STATUSES):
        raise ValidationError({"status": "حالة غير معروفة."})
    if execution and execution not in frozenset(EXECUTION_LABELS):
        raise ValidationError({"execution": "مرحلة تنفيذ غير معروفة."})
    if audit and audit not in {"pending", "flagged", "passed", "auto"}:
        raise ValidationError({"audit": "حالة تدقيق غير معروفة."})

    qs = (
        ApprovalRequest.objects.filter(created_at__range=(start, end))
        .select_related(
            "correspondence", "correspondence__sender_membership",
            "correspondence__sender_membership__branch", "correspondence__sender_membership__institute",
            "requested_by", "workflow", "executor", "auditor", "presigned_by",
        )
        .prefetch_related("steps__approvers__user", "steps__decisions", "events__actor")
        .order_by("-created_at")
    )
    if workflow is not None:
        qs = qs.filter(workflow=workflow)
    else:
        qs = qs.filter(workflow__name=DEFAULT_TYPE_NAME, workflow__signable=True)
    if branch_uuid:
        qs = qs.filter(correspondence__sender_membership__branch_id=branch_uuid)
    if status:
        qs = qs.filter(status=status)
    # مرحلة التنفيذ (كما يحسبها _execution_state — للبطاقات القابلة للضغط)
    if execution == "executed":
        qs = qs.filter(status="completed")
    elif execution == "waiting":
        qs = qs.filter(status="approved", execution_blocked_at__isnull=True)
    elif execution == "blocked":
        qs = qs.filter(status="approved", execution_blocked_at__isnull=False)
    elif execution == "none":
        qs = qs.exclude(status__in=["approved", "completed"])
    # حالة التدقيق — تخص المعاملات التي وصلت للتدقيق فعلًا (نُفِّذت ولها مدقق):
    # «pending» = لم يدقق (المرحلة الحالية تدقيق ولم يُنفَّذ)، «flagged» = ملاحظة
    # عند المنفّذ، «passed» = سليم بتدقيق بشري (الإغلاق التلقائي لا يُعدّ تدقيقًا
    # فعليًا ولا يدخل هنا أبدًا)، «auto» = أُغلق تلقائيًا بانتهاء المهلة.
    if audit:
        qs = qs.filter(status="completed", auditor__isnull=False)
        if audit == "auto":
            qs = qs.filter(audit_auto=True)
        elif audit == "passed":
            qs = qs.filter(audit_state="passed", audit_auto=False)
        else:
            qs = qs.filter(audit_state=audit)

    needle = normalize(" ".join((q or "").split()))
    truncated = False
    if needle:
        candidates = list(qs[: SCAN_CAP + 1])
        truncated = len(candidates) > SCAN_CAP
        matched = [
            r for r in candidates[:SCAN_CAP]
            if needle in normalize(correspondence_content(r.correspondence).get("subject") or "")
            or needle in normalize(r.correspondence.reference_number or "")
        ]
        if len(matched) > MAX_ROWS:
            matched, truncated = matched[:MAX_ROWS], True
    else:
        candidates = list(qs[: MAX_ROWS + 1])
        truncated = len(candidates) > MAX_ROWS
        matched = candidates[:MAX_ROWS]

    rows = [_row(r, correspondence_content(r.correspondence), user) for r in matched]
    return {
        "type": {"id": str(workflow.id) if workflow else None,
                 "name": workflow.name if workflow else DEFAULT_TYPE_NAME},
        "period": {"from": start.date().isoformat(), "to": end.date().isoformat()},
        "filters": {
            "status": status,
            "execution": execution,
            "audit": audit,
            "branch": branch.name if branch else "",
            "q": q or "",
        },
        "rows": rows,
        "truncated": truncated,
        "max_rows": MAX_ROWS,
        "summary": _summary(rows),
        "generated_at": timezone.now().isoformat(),
    }


# --- Excel ---------------------------------------------------------------------

HEADER_FILL = PatternFill("solid", fgColor="1E3A8A")
HEADER_FONT = Font(bold=True, color="FFFFFF")
SECTION_FONT = Font(bold=True, size=12)


def _put(ws, row, col, value, *, font=None, fill=None):
    cell = ws.cell(row=row, column=col)
    cell.value = value
    if isinstance(value, str):
        cell.data_type = "s"  # never a formula (CSV/formula injection)
    if font:
        cell.font = font
    if fill:
        cell.fill = fill
    cell.alignment = Alignment(horizontal="right" if isinstance(value, str) else "center", wrap_text=isinstance(value, str))
    return cell


def _sheet(wb, title, widths):
    ws = wb.create_sheet(title)
    ws.sheet_view.rightToLeft = True
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[chr(64 + i)].width = w
    return ws


def _fmt_time(value: str | None) -> str:
    return value[:16].replace("T", " ") if value else ""


def _steps_cell(row) -> str:
    parts = []
    multi = len(row["steps"]) > 1
    for step in row["steps"]:
        for slot in step["approvers"]:
            name = slot["user"]["full_name"]
            if slot["decision"]:
                label = DECISION_LABELS.get(slot["decision"], slot["decision"])
                if slot["delegated"]:
                    label += " (بالتفويض)"
                label += f" — {_fmt_time(slot['decided_at'])}"
            elif slot["deferred_at"]:
                label = "أجّل القرار"
            else:
                label = "بانتظار قراره"
            prefix = f"الخطوة {step['step_order']}: " if multi else ""
            if step["status"] == "skipped":
                label += " (الخطوة تُخطّي)"
            parts.append(f"{prefix}{name} — {label}")
    return " · ".join(parts) or "—"


def _execution_cell(row) -> str:
    ex = row["execution"]
    name = ex["executor"]["full_name"] if ex["executor"] else "—"
    label = EXECUTION_LABELS[ex["state"]]
    if ex["state"] in ("executed", "blocked"):
        label = f"{label} — {_fmt_time(ex['at'])}"
    receipt = " — بإيصال" if ex["has_receipt"] else ""
    return f"{label} ({name}){receipt}" if ex["executor"] else label


def _audit_cell(row) -> str:
    au = row["audit"]
    if not au["reached"]:
        return "بلا تدقيق" if row["status"] == "completed" else "—"
    name = au["auditor"]["full_name"] if au["auditor"] else ""
    label = "تدقيق تلقائي — انتهت مهلة المدقق" if au["auto"] else AUDIT_LABELS.get(au["state"], au["state"])
    if au["state"] and au["at"]:
        label += f" — {_fmt_time(au['at'])}"
    return f"{label} ({name})".strip() if name else label


def _flags_cell(row) -> str:
    flags = []
    if row["presigned"]:
        flags.append(f"موقّع مسبقًا من {row['presigned']['by']['full_name']}"
                     + (" — أفاد أنه لم يوقّعه" if row["presigned"]["disputed_at"] else ""))
    if row["delivered"]:
        flags.append("أُرسل لأصحابه بعد الاعتماد")
    if row["round"] > 1:
        flags.append(f"الجولة {row['round']}")
    return " · ".join(flags)


def cycle_workbook(report: dict) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    s = report["summary"]

    ws = _sheet(wb, "ملخص", [34, 22])
    _put(ws, 1, 1, "نوع الطلب", font=HEADER_FONT, fill=HEADER_FILL)
    _put(ws, 1, 2, report["type"]["name"], font=HEADER_FONT, fill=HEADER_FILL)
    r = 2
    for label, value in [
        ("الفترة", f'{report["period"]["from"]} — {report["period"]["to"]}'),
        ("تاريخ الإنشاء", _fmt_time(report["generated_at"])),
        ("عدد الطلبات", s["total"]),
        *(("— " + STATUS_LABELS[k], v) for k, v in s["by_status"].items() if v),
        ("تم التنفيذ", s["execution"]["executed"]),
        ("بانتظار التنفيذ", s["execution"]["waiting"]),
        ("تعذّر التنفيذ", s["execution"]["blocked"]),
        ("تم التدقيق — سليم", s["audit"]["passed"]),
        ("تدقيق تلقائي", s["audit"]["auto"]),
        ("ملاحظات تدقيق مفتوحة", s["audit"]["flagged"]),
        ("لم يدقق (وصلت للتدقيق ولم تُدقَّق)", s["audit"]["pending"]),
        ("موقّع مسبقًا", s["presigned"]),
    ]:
        _put(ws, r, 1, label)
        _put(ws, r, 2, value)
        r += 1

    ws = _sheet(wb, "الطلبات", [18, 30, 18, 20, 20, 18, 14, 60, 34, 34, 30])
    headers = ["الرقم المرجعي", "العنوان", "مقدّم الطلب", "الفرع", "المعهد", "تاريخ التقديم", "الحالة",
               "خطوات الاعتماد (من قرر ومتى)", "التنفيذ", "التدقيق", "ملاحظات"]
    for col, label in enumerate(headers, start=1):
        _put(ws, 1, col, label, font=HEADER_FONT, fill=HEADER_FILL)
    for i, row in enumerate(report["rows"], start=2):
        values = [
            row["reference_number"] or "—",
            row["title"] or "—",
            row["requester"]["full_name"],
            row["branch"] or "—",
            row["institute"] or "—",
            _fmt_time(row["created_at"]),
            STATUS_LABELS.get(row["status"], row["status"]),
            _steps_cell(row),
            _execution_cell(row),
            _audit_cell(row),
            _flags_cell(row) or "—",
        ]
        for col, value in enumerate(values, start=1):
            _put(ws, i, col, value)

    out = BytesIO()
    wb.save(out)
    return out.getvalue()


# --- PDF -------------------------------------------------------------------------

HEAD_FILL = (31, 58, 104)
STRIPE = (243, 245, 249)
PDF_MARGIN = 10.0
LINE_H = 5.0


def _stage_label(row) -> str:
    """المرحلة الحالية (الحالة) — نفس تسميات شارات الواجهة."""
    ex, au = row["execution"], row["audit"]
    st = row["status"]
    if st == "pending":
        return "قيد الاعتماد"
    if st == "approved":
        if ex["executor"]:
            if row["presigned"]:
                return "عند المنفّذ مباشرة — موقّع ورقيًا"
            return "معتمد — تعذّر التنفيذ" if ex["state"] == "blocked" else "معتمد — بانتظار التنفيذ"
        return "معتمد"
    if st == "completed":
        if au["reached"]:
            if au["state"] == "pending":
                return "منفَّذ — لم يدقق"
            if au["state"] == "flagged":
                return "منفَّذ — ملاحظة تدقيق"
            return "منفَّذ — تدقيق تلقائي" if au["auto"] else "منفَّذ — مدقَّق"
        return "منفَّذ"
    return STATUS_LABELS.get(st, st)


def cycle_title(report: dict) -> str:
    """عنوان يعكس الفلتر النشط — «تقرير الطلبات التي لم تدقق»…"""
    f = report.get("filters") or {}
    if f.get("audit") == "pending":
        return "تقرير الطلبات التي لم تدقق"
    if f.get("audit") == "flagged":
        return "تقرير الطلبات ذات ملاحظات التدقيق"
    if f.get("audit") == "passed":
        return "تقرير الطلبات المدقَّقة"
    if f.get("audit") == "auto":
        return "تقرير طلبات التدقيق التلقائي"
    if f.get("execution"):
        return f'تقرير الطلبات — {EXECUTION_LABELS.get(f["execution"], f["execution"])}'
    if f.get("status"):
        return f'تقرير الطلبات — {STATUS_LABELS.get(f["status"], f["status"])}'
    return "تقرير دورة الطلبات"


def cycle_meta_lines(report: dict) -> list[str]:
    """سطر الوصف أسفل العنوان: النوع والفترة والفلاتر النشطة ووقت الاستخراج."""
    f = report.get("filters") or {}
    lines = [
        f'نوع الطلب: {report["type"]["name"]}',
        f'الفترة: {report["period"]["from"]} — {report["period"]["to"]}',
    ]
    bits = []
    if f.get("branch"):
        bits.append(f'الفرع: {f["branch"]}')
    if f.get("status"):
        bits.append(f'الحالة: {STATUS_LABELS.get(f["status"], f["status"])}')
    if f.get("execution"):
        bits.append(f'التنفيذ: {EXECUTION_LABELS.get(f["execution"], f["execution"])}')
    if f.get("audit"):
        bits.append(f'التدقيق: {AUDIT_LABELS.get(f["audit"], f["audit"])}')
    if bits:
        lines.append("الفلاتر: " + " · ".join(bits))
    if f.get("q"):
        lines.append(f'البحث: «{f["q"]}»')
    lines.append(f'تاريخ الاستخراج: {_fmt_time(report["generated_at"])}')
    if report["truncated"]:
        lines.append(f'تنبيه: النتائج أكثر من {report["max_rows"]} طلبًا — يعرض هذا التقرير أحدث {report["max_rows"]} منها فقط')
    return lines


def cycle_pdf(report: dict) -> bytes:
    """نسخة PDF من التقرير المعروض — نفس الصفوف والفلاتر بالضبط. A4 عرضي، RTL،
    عناوين الأعمدة تتكرر في كل صفحة، ترقيم الصفحات، والإجمالي في آخر التقرير."""
    from fpdf import FPDF

    pdf = FPDF(unit="mm", format="A4", orientation="L")
    pdf.set_auto_page_break(False)
    pdf.set_margins(PDF_MARGIN, PDF_MARGIN, PDF_MARGIN)
    pdf.add_font("Amiri", fname=str(FONT_PATH))
    usable = pdf.w - 2 * PDF_MARGIN
    header = ["الرقم المرجعي", "العنوان", "مقدّم الطلب", "الفرع", "تاريخ التقديم",
              "المرحلة (الحالة)", "خطوات الاعتماد", "التنفيذ", "التدقيق"]
    widths = [27, 38, 24, 20, 22, 26, 56, 32, 32]
    scale = usable / sum(widths)
    widths = [w * scale for w in widths]
    bottom = pdf.h - PDF_MARGIN - 7

    def cell_lines(text, w):
        # يُشكَّل النص مرة واحدة هنا؛ أسطره الجاهزة تُرسم كما هي — إعادة
        # التشكيل عند الرسم (bidi مرة ثانية) كانت تقلب النص وتفك اتصاله.
        return pdf.multi_cell(w - 2, LINE_H, _ar(text), align="R", dry_run=True, output="LINES")

    def draw_row(values, *, fill=None):
        line_sets = [cell_lines(v, w) for v, w in zip(values, widths)]
        height = max(len(ls) for ls in line_sets) * LINE_H + 1.6
        if pdf.get_y() + height > bottom:
            return None
        y = pdf.get_y()
        x = pdf.w - PDF_MARGIN
        for (value, w), lines in zip(zip(values, widths), line_sets):
            x -= w
            if fill:
                pdf.set_fill_color(*fill)
                pdf.rect(x, y, w, height, style="F")
            for k, line in enumerate(lines):
                pdf.set_xy(x, y + k * LINE_H)
                pdf.cell(w, LINE_H, line, align="R")
        pdf.set_draw_color(225, 228, 235)
        pdf.line(PDF_MARGIN, y + height, pdf.w - PDF_MARGIN, y + height)
        pdf.set_xy(PDF_MARGIN, y + height)
        return height

    def header_row():
        pdf.set_font("Amiri", size=9)
        pdf.set_text_color(255, 255, 255)
        draw_row(header, fill=HEAD_FILL)
        pdf.set_text_color(25, 25, 25)

    def new_page(first=False):
        pdf.add_page()
        if first:
            pdf.set_font("Amiri", size=15)
            pdf.cell(usable, 9, _ar(cycle_title(report)), align="R", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Amiri", size=9)
            pdf.set_text_color(90, 90, 90)
            for line in cycle_meta_lines(report):
                pdf.cell(usable, 5.2, _ar(line), align="R", new_x="LMARGIN", new_y="NEXT")
            pdf.set_text_color(25, 25, 25)
            pdf.ln(2)
        header_row()

    def row_values(row):
        return [
            row["reference_number"] or "—",
            row["title"] or "—",
            row["requester"]["full_name"],
            row["branch"] or "—",
            _fmt_time(row["created_at"]),
            _stage_label(row),
            _steps_cell(row),
            _execution_cell(row),
            _audit_cell(row),
        ]

    new_page(first=True)
    for i, row in enumerate(report["rows"]):
        values = row_values(row)
        pdf.set_font("Amiri", size=9)
        stripe = STRIPE if i % 2 else None
        if draw_row(values, fill=stripe) is None:  # لا يتسع السطر هنا — صفحة جديدة
            new_page()
            pdf.set_font("Amiri", size=9)
            draw_row(values, fill=stripe)

    pdf.ln(3)
    pdf.set_font("Amiri", size=11)
    total_line = f'إجمالي عدد الطلبات في هذا التقرير: {len(report["rows"])}'
    if report["truncated"]:
        total_line += f' (مقصوصة عند أحدث {report["max_rows"]} — توجد نتائج أكثر)'
    pdf.cell(usable, 7, _ar(total_line), align="R", new_x="LMARGIN", new_y="NEXT")

    total_pages = pdf.page_no()
    pdf.set_font("Amiri", size=8)
    pdf.set_text_color(120, 120, 120)
    for n in range(1, total_pages + 1):
        pdf.page = n
        pdf.set_xy(PDF_MARGIN, pdf.h - PDF_MARGIN - 4)
        pdf.cell(usable, 4, _ar(f"صفحة {n} من {total_pages}"), align="C")
    return bytes(pdf.output())
