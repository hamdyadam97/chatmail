"""«تقرير دورة الطلبات» (user decision 2026-12-20): one row per request with
its whole lifecycle — who approved at each step and when, who executed, who
audited, and the done / not-done state of every stage. Central report viewers
(executive / sys_admin) only; every view and export is audited with counts
only — never a title or a note."""
import base64
import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from openpyxl import load_workbook

from apps.approvals.models import ApprovalRequest
from apps.audit.models import AuditLog

from .conftest import DEFAULT_PASSWORD
from .correspondence_utils import make_employee
from .messaging_utils import auth
from .test_signed_requests import API, _png, _scan, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _no_friday(monkeypatch):
    """These count the deadline in plain hours whatever today is; Fridays and
    holidays have their own tests (test_audit_working_hours.py)."""
    from apps.approvals import worktime

    monkeypatch.setattr(worktime, "FRIDAY", -1)

CYCLE_URL = "/api/v1/reports/request-cycle/"
CANARY = "CANARY-cycle-title-77zz"


@pytest.fixture
def setup(api_client, user_factory, org):  # noqa: F811
    h = org["h"]
    branch = org["emp"].memberships.first().branch
    acc = make_employee(user_factory, "cy_acc", branch)
    aud = make_employee(user_factory, "cy_aud", branch)
    h["cy_acc"], h["cy_aud"] = auth(api_client, "cy_acc"), auth(api_client, "cy_aud")
    wf_url = f"{API}workflows/{org['wf']['id']}/"
    r = api_client.patch(wf_url, {"executor_id": str(acc.id), "auditor_id": str(aud.id)},
                         format="json", **h["sr_admin"])
    assert r.status_code == 200, r.content
    return {**org, "acc": acc, "aud": aud, "wf_url": wf_url, "branch": branch}


def _file(api_client, setup, title="صرف مستلزمات"):
    return api_client.post(f"{API}file-request/", {
        "workflow_id": setup["wf"]["id"], "title": title, "note": "ملاحظة اختبار",
        "file": SimpleUploadedFile("x.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **setup["h"]["sr_emp"])


def _sign_and_approve(api_client, setup, who, rid):
    api_client.put(f"{API}signature/",
                   {"image": "data:image/png;base64," + base64.b64encode(_png()).decode()},
                   format="json", **setup["h"][who])
    r = api_client.post(f"{API}{rid}/decide/",
                        {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1},
                        format="json", **setup["h"][who])
    assert r.status_code == 201, r.content


# --- access ---------------------------------------------------------------------------

def test_cycle_report_is_central_only(api_client, setup):
    h = setup["h"]
    for headers in (h["sr_emp"], h["sr_bm"], h["sr_out"]):
        assert api_client.get(f"{CYCLE_URL}meta/", **headers).status_code == 403
        assert api_client.get(CYCLE_URL, **headers).status_code == 403
        assert api_client.get(f"{CYCLE_URL}export/", **headers).status_code == 403
    assert api_client.get(f"{CYCLE_URL}meta/", **h["sr_exec"]).status_code == 200
    assert api_client.get(CYCLE_URL, **h["sr_exec"]).status_code == 200
    assert api_client.get(f"{CYCLE_URL}export/", **h["sr_admin"]).status_code == 200


def test_meta_lists_signable_types_branches_and_default(api_client, setup):
    meta = api_client.get(f"{CYCLE_URL}meta/", **setup["h"]["sr_exec"]).json()
    assert meta["default_type_name"] == "طلب صرف مصروفات"
    assert any(t["name"] == "طلب صرف" for t in meta["types"])
    assert any(b["name"] == setup["branch"].name for b in meta["branches"])


# --- content --------------------------------------------------------------------------

def test_full_lifecycle_row_names_every_actor(api_client, setup):
    h, s = setup["h"], setup
    rid = _file(api_client, s, title=CANARY).json()["id"]
    _sign_and_approve(api_client, s, "sr_bm", rid)
    _sign_and_approve(api_client, s, "sr_exec", rid)
    req = ApprovalRequest.objects.get(id=rid)
    assert req.status == "approved"
    assert api_client.post(f"{API}{rid}/execute/", {"note": "حُوّلت المبلغ"},
                           format="json", **h["cy_acc"]).json()["status"] == "completed"
    assert api_client.post(f"{API}{rid}/audit/", {"result": "passed"},
                           format="json", **h["cy_aud"]).status_code == 200

    rep = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}", **h["sr_exec"]).json()
    assert rep["summary"]["total"] == 1
    row = rep["rows"][0]
    assert row["id"] == rid and row["status"] == "completed"
    assert row["title"] and CANARY in row["title"]
    assert row["reference_number"]
    assert row["requester"]["username"] == "sr_emp"
    assert row["branch"] == s["branch"].name
    # both approval steps with the decider's name and time
    assert [st["step_order"] for st in row["steps"]] == [1, 2]
    by_step = {st["step_order"]: st for st in row["steps"]}
    bm_slot = by_step[1]["approvers"][0]
    assert bm_slot["user"]["username"] == "sr_bm" and bm_slot["decision"] == "approved" and bm_slot["decided_at"]
    ex_slot = by_step[2]["approvers"][0]
    assert ex_slot["user"]["username"] == "sr_exec" and ex_slot["decision"] == "approved"
    # execution and audit name their actors
    assert row["execution"]["state"] == "executed"
    assert row["execution"]["executor"]["username"] == "cy_acc" and row["execution"]["at"]
    assert row["audit"]["state"] == "passed"
    assert row["audit"]["auditor"]["username"] == "cy_aud" and row["audit"]["at"] and not row["audit"]["auto"]
    kinds = [e["kind"] for e in row["timeline"]]
    assert "executed" in kinds and "audit_passed" in kinds
    # summary counts mirror the row
    assert rep["summary"]["by_status"]["completed"] == 1
    assert rep["summary"]["execution"]["executed"] == 1
    assert rep["summary"]["audit"]["passed"] == 1


def test_filters_type_branch_status_dates_and_text(api_client, setup):
    from datetime import timedelta

    h, s = setup["h"], setup
    pending = _file(api_client, s, title="طلب أول").json()["id"]
    done = _file(api_client, s, title="طلب ثانٍ").json()["id"]
    _sign_and_approve(api_client, s, "sr_bm", done)
    _sign_and_approve(api_client, s, "sr_exec", done)

    both = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}", **h["sr_exec"]).json()
    assert both["summary"]["total"] == 2
    assert {r["id"] for r in both["rows"]} == {pending, done}

    only_pending = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&status=pending", **h["sr_exec"]).json()
    assert [r["id"] for r in only_pending["rows"]] == [pending]
    only_approved = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&status=approved", **h["sr_exec"]).json()
    assert [r["id"] for r in only_approved["rows"]] == [done]
    assert api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&status=nope", **h["sr_exec"]).status_code == 400

    by_branch = api_client.get(
        f"{CYCLE_URL}?type={s['wf']['id']}&branch={s['branch'].id}", **h["sr_exec"]).json()
    assert by_branch["summary"]["total"] == 2
    other_branch = api_client.get(
        f"{CYCLE_URL}?type={s['wf']['id']}&branch={s['out'].memberships.first().branch_id}",
        **h["sr_exec"]).json()
    assert other_branch["summary"]["total"] == 0

    needle = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&q=أول", **h["sr_exec"]).json()
    assert [r["id"] for r in needle["rows"]] == [pending]
    ref = ApprovalRequest.objects.get(id=done).correspondence.reference_number
    by_ref = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&q={ref}", **h["sr_exec"]).json()
    assert [r["id"] for r in by_ref["rows"]] == [done]

    future = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&from=2999-01-01", **h["sr_exec"])
    assert future.status_code == 400  # beyond the allowed range
    empty = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&from=2020-01-01&to=2020-01-31", **h["sr_exec"]).json()
    assert empty["summary"]["total"] == 0
    # و«إلى» قبل التقديم يُبقي الطلبات الأحدث خارجًا
    upto = (ApprovalRequest.objects.get(id=pending).created_at.date() - timedelta(days=1)).isoformat()
    early = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&to={upto}", **h["sr_exec"]).json()
    assert early["summary"]["total"] == 0


def test_execution_and_audit_filters(api_client, setup):
    h, s = setup["h"], setup
    waiting = _file(api_client, s, title="بانتظار التنفيذ").json()["id"]
    _sign_and_approve(api_client, s, "sr_bm", waiting)
    _sign_and_approve(api_client, s, "sr_exec", waiting)
    blocked = _file(api_client, s, title="تعذّر التنفيذ").json()["id"]
    _sign_and_approve(api_client, s, "sr_bm", blocked)
    _sign_and_approve(api_client, s, "sr_exec", blocked)
    assert api_client.post(f"{API}{blocked}/not-executed/", {"note": "لا رصيد"},
                           format="json", **h["cy_acc"]).status_code == 200
    plain = _file(api_client, s, title="عند المعتمدين").json()["id"]

    by_exec = lambda **kw: [r["id"] for r in api_client.get(
        f"{CYCLE_URL}?type={s['wf']['id']}&execution={kw['v']}", **h["sr_exec"]).json()["rows"]]
    assert set(by_exec(v="waiting")) == {waiting}
    assert set(by_exec(v="blocked")) == {blocked}
    assert set(by_exec(v="none")) == {plain}
    assert set(by_exec(v="executed")) == set()
    assert api_client.get(f"{CYCLE_URL}?execution=nope", **h["sr_exec"]).status_code == 400
    # الفلتران يجتمعان مع الحالة: معتمد + بانتظار التنفيذ = الطلب الوحيد، والمعلَّم «تعذّر» لا يدخل
    combo = api_client.get(
        f"{CYCLE_URL}?type={s['wf']['id']}&status=approved&execution=waiting", **h["sr_exec"]).json()
    assert [r["id"] for r in combo["rows"]] == [waiting]

    # طلب لم يبلغ التدقيق: سارته «—» وليس «لم يدقق»، ولا يظهر في أي فلتر تدقيق —
    # حتى وهو قيد الاعتماد أو معتمدًا بانتظار التنفيذ (السبب القديم للعلة).
    by_audit = lambda v: [r["id"] for r in api_client.get(
        f"{CYCLE_URL}?type={s['wf']['id']}&audit={v}", **h["sr_exec"]).json()["rows"]]
    all_rows = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}", **h["sr_exec"]).json()
    assert all(r["audit"]["reached"] is False and r["audit"]["state"] == "" for r in all_rows["rows"])
    for v in ("pending", "flagged", "passed", "auto"):
        assert by_audit(v) == [], v
    assert api_client.get(f"{CYCLE_URL}?audit=none", **h["sr_exec"]).status_code == 400  # لم تعد قيمة مقبولة
    assert api_client.get(f"{CYCLE_URL}?audit=nope", **h["sr_exec"]).status_code == 400

    # التنفيذ يدخل الطلب مرحلة التدقيق فتظهر حالته «لم يدقق» تلقائيًا
    assert api_client.post(f"{API}{waiting}/execute/", {}, format="json", **h["cy_acc"]).status_code == 200
    got = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&audit=pending", **h["sr_exec"]).json()
    assert [r["id"] for r in got["rows"]] == [waiting]
    row = got["rows"][0]
    assert row["audit"]["reached"] is True and row["audit"]["state"] == "pending"
    assert got["summary"]["audit"] == {"pending": 1, "flagged": 0, "passed": 0, "auto": 0}

    # «ملاحظة تدقيق» تخرجه من «لم يدقق» (عاد للمنفّذ)، ثم يعود إليها بإعادة الإرسال
    assert api_client.post(f"{API}{waiting}/audit/", {"result": "flagged", "note": "ناقص"},
                           format="json", **h["cy_aud"]).status_code == 200
    assert by_audit("flagged") == [waiting] and by_audit("pending") == []
    assert api_client.post(f"{API}{waiting}/audit-resend/", {"note": "أرفقته"},
                           format="json", **h["cy_acc"]).status_code == 200
    assert by_audit("pending") == [waiting] and by_audit("flagged") == []

    # «سليم» ينقله إلى «تم التدقيق» ويخلّ «لم يدقق» فارغًا
    assert api_client.post(f"{API}{waiting}/audit/", {"result": "passed"},
                           format="json", **h["cy_aud"]).status_code == 200
    assert by_audit("passed") == [waiting] and by_audit("pending") == []
    assert by_audit("auto") == []


def test_auto_row_can_be_reopened_from_the_report_without_reading_it(api_client, setup):
    """زر «إعادة فتح» في التقرير: مدير مركزي يعيد «تدقيق تلقائي» إلى «لم يدقق»
    حتى لو لا يملك قراءة الطلب نفسه (على الإنتاج المدير ليس مطّلعًا على كل طلب)."""
    from datetime import timedelta

    from django.utils import timezone

    from apps.approvals.services import expire_audits

    h, s = setup["h"], setup
    api_client.patch(s["wf_url"], {"allow_presigned": True, "audit_hours": 24},
                     format="json", **h["sr_admin"])
    r = api_client.post(f"{API}file-request/", {
        "workflow_id": s["wf"]["id"], "title": "صرف عهدة", "presigned_by": str(s["ex"].id),
        "file": SimpleUploadedFile("p.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["sr_emp"])
    rid = r.json()["id"]
    assert api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["cy_acc"]).status_code == 200
    ApprovalRequest.objects.filter(id=rid).update(audit_due_at=timezone.now() - timedelta(minutes=1))
    assert expire_audits()["closed"] == 1

    # المسؤول لا يملك قراءة الطلب أصلًا — لكن التقرير يسمح له بالإعادة
    assert api_client.get(f"{API}{rid}/", **h["sr_admin"]).status_code == 403
    # 2026-12-26: reopening is the system admin's alone — the executive sees the row, not the button.
    rep = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}", **h["sr_exec"]).json()
    assert rep["rows"][0]["audit"]["auto"] is True and rep["rows"][0]["can_reopen"] is False
    rep = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}", **h["sr_admin"]).json()
    assert rep["rows"][0]["audit"]["auto"] is True and rep["rows"][0]["can_reopen"] is True
    # غير المركزي (مدير فرع بـ«تحديد الأنواع» على فرعه فقط) ممنوع
    assert api_client.post(f"{API}{rid}/audit-reopen/", {}, format="json", **h["sr_bm"]).status_code == 403
    rr = api_client.post(f"{API}{rid}/audit-reopen/", {}, format="json", **h["sr_admin"])
    assert rr.status_code == 200 and rr.json() == {
        "id": rid, "audit_state": "pending", "audit_auto": False,
    }
    # يعود «لم يدقق» بالتقرير ويخرج من «تلقائي»، بمهلة جديدة كاملة
    start = timezone.now()
    rep2 = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}&audit=pending", **h["sr_exec"]).json()
    assert [x["id"] for x in rep2["rows"]] == [rid] and rep2["rows"][0]["can_reopen"] is False
    due = ApprovalRequest.objects.get(id=rid).audit_due_at
    assert timedelta(hours=23, minutes=59) < due - start < timedelta(hours=24, minutes=1)


def test_pdf_export_honors_the_active_filter(api_client, setup):
    """PDF = نفس صفوف الشاشة ونفس الفلاتر: الرقم المرجعي (لاتيني) يُستخرج من
    الملف ويميز الصفوف، والعنوان يعكس الفلتر، والتصدير يُدقَّق بصيغته."""
    import io

    from pypdf import PdfReader

    h, s = setup["h"], setup
    waiting = _file(api_client, s, title="بانتظار التنفيذ").json()["id"]
    _sign_and_approve(api_client, s, "sr_bm", waiting)
    _sign_and_approve(api_client, s, "sr_exec", waiting)
    plain = _file(api_client, s, title="عند المعتمدين").json()["id"]
    assert api_client.post(f"{API}{waiting}/execute/", {}, format="json", **h["cy_acc"]).status_code == 200

    def pdf_text(extra: str):
        res = api_client.get(f"{CYCLE_URL}export/pdf/?type={s['wf']['id']}{extra}", **h["sr_admin"])
        assert res.status_code == 200
        assert res["Content-Type"] == "application/pdf"
        body = b"".join(res.streaming_content) if hasattr(res, "streaming_content") else res.content
        assert body[:4] == b"%PDF" and body[-6:].startswith(b"%%EOF")
        text = "\n".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(body)).pages)
        return "".join(text.split())  # التفاف الأسطر قد يقطع الرقم المرجعي

    from apps.reports.request_cycle import cycle_title
    assert cycle_title({"filters": {"audit": "pending"}}) == "تقرير الطلبات التي لم تدقق"

    ref_waiting = ApprovalRequest.objects.get(id=waiting).correspondence.reference_number
    ref_plain = ApprovalRequest.objects.get(id=plain).correspondence.reference_number
    whole = pdf_text("")
    assert ref_waiting in whole and ref_plain in whole
    # فلتر «لم يدقق»: المنفَّذ-بانتظار-التدقيق فقط؛ وقيد الاعتماد لا يدخل التقرير
    filtered = pdf_text("&audit=pending")
    assert ref_waiting in filtered and ref_plain not in filtered
    exported = AuditLog.objects.filter(action="request_cycle_exported").last()
    assert exported.metadata["format"] == "pdf" and exported.metadata["rows"] == 1
    # تصدير Excel بقي مسجلًا بصيغته
    xlsx = api_client.get(f"{CYCLE_URL}export/?type={s['wf']['id']}", **h["sr_admin"])
    assert xlsx.status_code == 200
    assert AuditLog.objects.filter(action="request_cycle_exported").last().metadata["format"] == "xlsx"


def test_default_type_picks_the_expense_workflow_by_name(api_client, setup):
    h, s = setup["h"], setup
    mine = _file(api_client, s).json()["id"]
    default_wf = api_client.post(f"{API}workflows/", {
        "name": "طلب صرف مصروفات", "signable": True,
        "steps": [{"type": "any", "approver_selectors": [{"role": "executive", "scope": "central"}]}],
    }, format="json", **h["sr_admin"])
    assert default_wf.status_code == 201, default_wf.content
    other = api_client.post(f"{API}file-request/", {
        "workflow_id": default_wf.json()["id"], "title": "مصروفات مكتب",
        "file": SimpleUploadedFile("y.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["sr_emp"])
    assert other.status_code == 201, other.content
    other_id = other.json()["id"]

    rep = api_client.get(CYCLE_URL, **h["sr_exec"]).json()
    assert rep["type"]["name"] == "طلب صرف مصروفات"
    assert [r["id"] for r in rep["rows"]] == [other_id] and mine not in [r["id"] for r in rep["rows"]]


def test_presigned_and_auto_audit_rows(api_client, setup):
    """«التدقيق التلقائي» حالة مستقلة: ما أغلقه النظام بلا تدقيق بشري لا
    يدخل «تم التدقيق» لا في الإحصاء ولا في الفلتر، ويظهر بفلتر مستقل، وسجل
    التدقيق يحمل actor=None ليثبت أن الإغلاق من النظام."""
    from datetime import timedelta

    from django.utils import timezone

    from apps.approvals.services import expire_audits

    h, s = setup["h"], setup
    api_client.patch(s["wf_url"], {"allow_presigned": True, "audit_hours": 24},
                     format="json", **h["sr_admin"])
    # طلب أُغلق تلقائيًا: موقّع مسبقًا ← نُفِّذ ← انتهت مهلة المدقق
    r = api_client.post(f"{API}file-request/", {
        "workflow_id": s["wf"]["id"], "title": "صرف عهد", "presigned_by": str(s["ex"].id),
        "file": SimpleUploadedFile("p.jpg", _scan(), content_type="image/jpeg"),
    }, format="multipart", **h["sr_emp"])
    assert r.status_code == 201, r.content
    rid = r.json()["id"]
    assert api_client.post(f"{API}{rid}/execute/", {}, format="json", **h["cy_acc"]).status_code == 200
    ApprovalRequest.objects.filter(id=rid).update(audit_due_at=timezone.now() - timedelta(minutes=1))
    assert expire_audits()["closed"] == 1
    # وطلب دقّقه المدقق فعلًا في النوع نفسه
    hid = _file(api_client, s, title="صرف مدقق يدويًا").json()["id"]
    _sign_and_approve(api_client, s, "sr_bm", hid)
    _sign_and_approve(api_client, s, "sr_exec", hid)
    assert api_client.post(f"{API}{hid}/execute/", {}, format="json", **h["cy_acc"]).status_code == 200
    assert api_client.post(f"{API}{hid}/audit/", {"result": "passed"},
                           format="json", **h["cy_aud"]).status_code == 200

    rep = api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}", **h["sr_exec"]).json()
    by_id = {row["id"]: row for row in rep["rows"]}
    auto_row, human_row = by_id[rid], by_id[hid]
    assert auto_row["presigned"]["by"]["username"] == "sr_exec"
    assert auto_row["execution"]["state"] == "executed" and auto_row["execution"]["executor"]["username"] == "cy_acc"
    assert auto_row["audit"]["state"] == "passed" and auto_row["audit"]["auto"] and auto_row["audit"]["auditor"]["username"] == "cy_aud"
    assert "audit_auto_passed" in [e["kind"] for e in auto_row["timeline"]]
    assert human_row["audit"]["state"] == "passed" and not human_row["audit"]["auto"]
    # الإحصاء: التلقائي مرة واحدة تحت auto وحدها، و«تم التدقيق» للبشري فقط
    assert rep["summary"]["presigned"] == 1
    assert rep["summary"]["audit"] == {"pending": 0, "flagged": 0, "passed": 1, "auto": 1}

    # الفلاتر الثلاثة منفصلة بلا تداخل
    by_audit = lambda v: [r["id"] for r in api_client.get(
        f"{CYCLE_URL}?type={s['wf']['id']}&audit={v}", **h["sr_exec"]).json()["rows"]]
    assert by_audit("auto") == [rid]
    assert by_audit("passed") == [hid]
    assert by_audit("pending") == []

    # سجل الإغلاق التلقائي بفاعل «النظام» (actor=None)، واليدوي بفاعل المدقق
    auto_log = AuditLog.objects.get(action="approval_audit_auto_passed")
    assert auto_log.actor is None and str(auto_log.target_id) == rid
    human_log = AuditLog.objects.get(action="approval_audit_passed")
    assert human_log.actor.username == "cy_aud" and str(human_log.target_id) == hid

    # Excel: عمود التدقيق يسمي التلقائي «تدقيق تلقائي» ولا يخلطه بـ«تم التدقيق»
    res = api_client.get(f"{CYCLE_URL}export/?type={s['wf']['id']}", **h["sr_admin"])
    assert res.status_code == 200
    wb = load_workbook(io.BytesIO(b"".join(res.streaming_content) if hasattr(res, "streaming_content") else res.content))
    sheet = wb["الطلبات"]
    cells = {}
    for row_i in range(2, sheet.max_row + 1):
        cells[sheet.cell(row=row_i, column=1).value] = str(sheet.cell(row=row_i, column=10).value)
    ref_auto = ApprovalRequest.objects.get(id=rid).correspondence.reference_number
    ref_human = ApprovalRequest.objects.get(id=hid).correspondence.reference_number
    assert "تدقيق تلقائي" in cells[ref_auto] and "تم التدقيق — سليم" not in cells[ref_auto]
    assert "تم التدقيق — سليم" in cells[ref_human] and "تدقيق تلقائي" not in cells[ref_human]


# --- audit trail of the report itself ---------------------------------------------------

def test_view_and_export_are_audited_with_counts_only(api_client, setup):
    h, s = setup["h"], setup
    rid = _file(api_client, s, title=CANARY).json()["id"]
    _sign_and_approve(api_client, s, "sr_bm", rid)
    api_client.get(f"{CYCLE_URL}?type={s['wf']['id']}", **h["sr_exec"])
    viewed = AuditLog.objects.get(action="request_cycle_viewed")
    assert viewed.actor.username == "sr_exec"
    assert viewed.metadata["rows"] == 1 and viewed.metadata["type"] == "طلب صرف"
    assert CANARY not in str(viewed.metadata)

    res = api_client.get(f"{CYCLE_URL}export/?type={s['wf']['id']}", **h["sr_admin"])
    assert res.status_code == 200
    assert res["Content-Type"] == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    exported = AuditLog.objects.get(action="request_cycle_exported")
    assert exported.metadata["rows"] == 1 and CANARY not in str(exported.metadata)

    wb = load_workbook(io.BytesIO(b"".join(res.streaming_content) if hasattr(res, "streaming_content") else res.content))
    assert wb.sheetnames == ["ملخص", "الطلبات"]
    sheet = wb["الطلبات"]
    assert sheet.cell(row=1, column=1).value == "الرقم المرجعي"
    row_values = " | ".join(str(sheet.cell(row=2, column=c).value) for c in range(1, 12))
    # every stage names its actor by the displayed name
    assert setup["bm"].shown_name in row_values
    assert setup["ex"].shown_name in row_values
    assert setup["acc"].shown_name in row_values  # executor column
    flat = io.BytesIO()
    wb.save(flat)
