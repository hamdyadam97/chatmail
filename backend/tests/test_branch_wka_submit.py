"""«توقيع التعهد وتسليم التقييم» — WKA phase 3: after the month ends the branch
manager signs the template's pledge (password + saved signature); the signed
PDF goes in a correspondence to the executives (CC the regional managers); the
month is locked until an executive reopens it with a reason; each version is
kept; reminders on the 1st and five days before the window closes."""
import base64
import io
from datetime import date

import pytest
from pypdf import PdfReader

from apps.audit.models import AuditLog
from apps.branch_meetings import wka_submit
from apps.branch_meetings.models import BranchSite, WkaSubmission
from apps.correspondence.models import CorrespondenceParticipant
from apps.notifications.models import Notification

from .conftest import DEFAULT_PASSWORD
from .correspondence_utils import _blob_root  # noqa: F401 — sealed files land in a temp dir
from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka import WKA, _open, _put
from .test_signed_requests import _png

pytestmark = pytest.mark.django_db

JAN = date(2027, 1, 4)


def _sign_up(api_client, o, who="bm_mgr"):
    r = api_client.put("/api/v1/approvals/signature/", {"image": base64.b64encode(_png()).decode()}, format="json",
                       **o["h"][who])
    assert r.status_code == 200, r.content


def _post(api_client, o, who, wid, action, body):
    return api_client.post(f"{WKA}{wid}/{action}/", body, format="json", **o["h"][who])


def _pdf(api_client, o, who, file_id):
    r = api_client.get(f"/api/v1/attachments/{file_id}/", **o["h"][who])
    data = b"".join(r.streaming_content) if getattr(r, "streaming", False) else r.content
    return r.status_code, data


def test_sign_send_lock_and_reopen(api_client, org, clock):
    h = org["h"]
    wid = _open(api_client, org, "bm_exec").json()["id"]
    _put(api_client, org, "bm_exec", wid, "targets", {"rev_total": 100000})
    _put(api_client, org, "bm_mgr", wid, "values", {"rev_total": 80000})
    # Not before the month ends.
    body = api_client.get(f"{WKA}{wid}/", **h["bm_mgr"]).json()
    assert not body["can_submit"] and not body["month_over"] and not body["locked"]
    assert _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD}).status_code == 400
    clock["now"] = at(10, 0, day=JAN)
    body = api_client.get(f"{WKA}{wid}/", **h["bm_mgr"]).json()
    assert body["can_submit"] and org["mgr"].shown_name in body["pledge"] and "حجب المكافأة الشهرية" in body["pledge"]
    assert not api_client.get(f"{WKA}{wid}/", **h["bm_exec"]).json()["can_submit"]
    # Only the manager; the password; a saved signature.
    assert _post(api_client, org, "bm_exec", wid, "submit", {"password": DEFAULT_PASSWORD}).status_code == 403
    assert _post(api_client, org, "bm_mgr", wid, "submit", {"password": "wrong"}).status_code == 400
    r = _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD})
    assert r.status_code == 400 and "signature" in r.json()
    _sign_up(api_client, org)
    r = _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD})
    assert r.status_code == 200, r.content
    body = r.json()
    sub = body["submission"]
    assert body["locked"] and not body["can_submit"] and not body["can_edit"] and sub["version"] == 1
    assert sub["correspondence_id"] and sub["file"]["name"].endswith(".pdf")
    # The PDF: readable by the members, with the pledge and the manager's name.
    status, data = _pdf(api_client, org, "bm_rm", sub["file"]["id"])
    assert status == 200 and data[:4] == b"%PDF"
    assert len(PdfReader(io.BytesIO(data)).pages) >= 2
    assert _pdf(api_client, org, "bm_fin", sub["file"]["id"])[0] in (403, 404)
    # The correspondence: to the executive, CC the regional manager.
    kinds = dict(CorrespondenceParticipant.objects.filter(correspondence_id=sub["correspondence_id"])
                 .values_list("user__username", "kind"))
    assert kinds.get("bm_exec") == "to" and kinds.get("bm_rm") == "cc", kinds
    assert set(Notification.objects.filter(kind="branch_wka_submitted").values_list("user__username", flat=True)) \
        == {"bm_exec", "bm_rm"}
    # Locked for everyone.
    assert _put(api_client, org, "bm_mgr", wid, "values", {"rev_total": 90000}).status_code == 409
    assert _put(api_client, org, "bm_exec", wid, "targets", {"rev_total": 1}).status_code == 409
    assert _put(api_client, org, "bm_exec", wid, "off", ["adm_proj"]).status_code == 409
    assert _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD}).status_code == 409
    ex = api_client.get(f"{WKA}{wid}/", **h["bm_exec"]).json()
    assert ex["can_reopen"] and not ex["can_target"] and not ex["can_schedule"]
    assert api_client.get(f"{WKA}overview/", {"month": "2026-12"}, **h["bm_exec"]).json()["rows"][0]["submitted"]
    # Reopen: the executive, with a reason.
    assert _post(api_client, org, "bm_rm", wid, "reopen", {"reason": "x"}).status_code == 403
    assert _post(api_client, org, "bm_exec", wid, "reopen", {"reason": ""}).status_code == 400
    r = _post(api_client, org, "bm_exec", wid, "reopen", {"reason": "رقم الإيرادات محتاج مراجعة"})
    assert r.status_code == 200 and not r.json()["locked"]
    assert r.json()["submission"]["reopen_reason"].startswith("رقم الإيرادات")
    assert Notification.objects.filter(kind="branch_wka_reopened", user__username="bm_mgr").exists()
    assert _put(api_client, org, "bm_mgr", wid, "values", {"rev_total": 90000}).status_code == 200
    r = _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD})
    assert r.status_code == 200 and r.json()["submission"]["version"] == 2 and r.json()["versions"] == 2
    assert WkaSubmission.objects.filter(wka_id=wid).count() == 2
    first = WkaSubmission.objects.get(wka_id=wid, version=1)
    assert "الإيرادات".encode() not in bytes(first.reopen_enc)
    # Audit: numbers and flags only.
    meta = list(AuditLog.objects.filter(action__in=["branch_wka_submitted", "branch_wka_reopened"])
                .values_list("metadata", flat=True))
    assert len(meta) == 3 and all(set(m) <= {"version", "mailed", "to", "cc"} for m in meta)
    assert all(m.get("mailed", True) for m in meta)


def test_a_scheduled_visit_blocks_and_the_window_closes(api_client, org, clock):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    api_client.post(f"{WKA}{wid}/visits/", {"at": at(10, 0, day=date(2026, 12, 28)).isoformat(), "mode": "in_person"},
                    format="json", **org["h"]["bm_exec"])
    _sign_up(api_client, org)
    clock["now"] = at(10, 0, day=JAN)
    body = api_client.get(f"{WKA}{wid}/", **org["h"]["bm_mgr"]).json()
    assert body["submit_blockers"]
    r = _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD})
    assert r.status_code == 400 and "زيارة" in str(r.json())
    vid = body["visits"][0]["id"]
    assert api_client.post(f"{WKA}visits/{vid}/record/", {"minutes": "تمت", "score": 75}, format="json",
                           **org["h"]["bm_exec"]).status_code == 200
    r = _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD})
    assert r.status_code == 200, r.content
    assert r.json()["visit"] == 75
    # The visit is locked too: no answer until reopened.
    assert api_client.post(f"{WKA}visits/{vid}/respond/", {}, format="json", **org["h"]["bm_mgr"]).status_code == 403
    # After the window (end of January): nothing more.
    clock["now"] = at(10, 0, day=date(2027, 2, 1))
    assert _post(api_client, org, "bm_exec", wid, "reopen", {"reason": "متأخر"}).status_code == 403


def test_reminders_on_the_first_and_before_close(api_client, org, clock):
    BranchSite.objects.filter(branch=org["branch"]).update(enabled_since=date(2026, 11, 1))
    assert wka_submit.sweep(at(8, 0, day=date(2027, 1, 1))) == 0  # before the morning window
    assert wka_submit.sweep(at(9, 30, day=date(2027, 1, 1))) == 1
    assert wka_submit.sweep(at(9, 31, day=date(2027, 1, 1))) == 0
    assert set(Notification.objects.filter(kind="branch_wka_due").values_list("user__username", flat=True)) == {"bm_mgr"}
    assert wka_submit.sweep(at(9, 30, day=date(2027, 1, 20))) == 0
    assert wka_submit.sweep(at(9, 30, day=date(2027, 1, 27))) == 1  # five days before the 31st
    assert wka_submit.sweep(at(9, 30, day=date(2027, 1, 28))) == 0
    # A submitted month is not reminded.
    _sign_up(api_client, org)
    clock["now"] = at(10, 0, day=date(2027, 2, 2))
    wid = _open(api_client, org, "bm_mgr", month="2027-01").json()["id"]
    assert _post(api_client, org, "bm_mgr", wid, "submit", {"password": DEFAULT_PASSWORD}).status_code == 200
    assert wka_submit.sweep(at(9, 30, day=date(2027, 2, 2))) == 0
