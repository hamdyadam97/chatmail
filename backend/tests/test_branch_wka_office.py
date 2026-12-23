"""«مكتب المدير التنفيذي» (user decision 2026-12-23): the executive doesn't type
the visit minutes himself — the people of his office (WkaConfig.office) may
schedule visits and upload the minutes (a file — a PDF or photos joined into
one PDF — or typed) and the score on his behalf. The score counts at once and
an executive may correct it, even after the manager's answer (the manager is
then asked again). The office reads WKA months as members, nothing more."""
import io
from datetime import date

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from pypdf import PdfReader

from apps.branch_meetings.models import WkaMember
from apps.notifications.models import Notification

from .correspondence_utils import _blob_root, make_employee  # noqa: F401
from .messaging_utils import auth
from .test_branch_meetings import API, at, clock, org  # noqa: F401 — the shared fixtures
from .test_branch_wka import WKA, _open
from .test_signed_requests import _png

pytestmark = pytest.mark.django_db


@pytest.fixture
def sec(api_client, user_factory, branch_a, org):
    u = make_employee(user_factory, "bm_sec", branch_a)
    org["h"]["bm_sec"] = auth(api_client, "bm_sec")
    return u


def _office(api_client, o, ids, who="bm_exec"):
    return api_client.put(f"{WKA}config/", {"office": ids}, format="json", **o["h"][who])


def _record(api_client, o, who, vid, *, score, minutes="", files=()):
    data = {"score": str(score), "minutes": minutes}
    if files:
        data["file"] = list(files)
    return api_client.post(f"{WKA}visits/{vid}/record/", data, format="multipart", **o["h"][who])


def _pdf_upload(name="محضر.pdf"):
    from fpdf import FPDF

    pdf = FPDF()
    pdf.add_page()
    return SimpleUploadedFile(name, bytes(pdf.output()), content_type="application/pdf")


def test_the_office_schedules_and_uploads_the_minutes(api_client, org, clock, sec):
    h = org["h"]
    wid = _open(api_client, org, "bm_exec").json()["id"]
    assert not api_client.get(f"{API}meta/", **h["bm_sec"]).json()["can_wka"]
    assert api_client.get(f"{WKA}{wid}/", **h["bm_sec"]).status_code == 403
    # Only the executive (or the administrators) name the office; active accounts only.
    assert _office(api_client, org, [str(sec.id)], who="bm_mgr").status_code == 403
    assert _office(api_client, org, ["not-a-user"]).status_code == 400
    r = _office(api_client, org, [str(sec.id)])
    assert r.status_code == 200 and [u["username"] for u in r.json()["office"]] == ["bm_sec"]
    # The open month got them as a member; the icon and the tab show.
    assert WkaMember.objects.filter(wka_id=wid, user=sec, role="office").exists()
    meta = api_client.get(f"{API}meta/", **h["bm_sec"]).json()
    assert meta["has_any"] and meta["can_wka"] and not meta["can_wka_config"]
    body = api_client.get(f"{WKA}{wid}/", **h["bm_sec"]).json()
    assert body["can_schedule"] and not body["can_target"] and not body["can_edit"]
    # They schedule a visit and, from its day, upload the minutes (two files ⇒ one PDF) and the score.
    r = api_client.post(f"{WKA}{wid}/visits/", {"at": at(10, 0).isoformat(), "mode": "in_person"}, format="json",
                        **h["bm_sec"])
    assert r.status_code == 201, r.content
    vid = r.json()["visits"][0]["id"]
    assert _record(api_client, org, "bm_sec", vid, score=80).status_code == 400  # no minutes at all
    png = SimpleUploadedFile("صفحة 2.png", _png(), content_type="image/png")
    r = _record(api_client, org, "bm_sec", vid, score="٨٠", files=[_pdf_upload(), png])
    assert r.status_code == 200, r.content
    v = r.json()["visits"][0]
    assert v["status"] == "recorded" and v["score"] == 80 and v["on_behalf"] and v["minutes"] == ""
    assert v["minutes_file"]["name"] == "محضر الزيارة الإشرافية (2 ملفات).pdf"
    assert r.json()["visit"] == 80
    assert set(Notification.objects.filter(kind="branch_visit_logged").values_list("user__username", flat=True)) \
        == {"bm_exec"}
    assert set(Notification.objects.filter(kind="branch_visit_recorded").values_list("user__username", flat=True)) \
        == {"bm_mgr"}
    # The minutes file: the month's members download it, others don't.
    got = api_client.get(f"/api/v1/attachments/{v['minutes_file']['id']}/", **h["bm_mgr"])
    data = b"".join(got.streaming_content) if getattr(got, "streaming", False) else got.content
    assert got.status_code == 200 and len(PdfReader(io.BytesIO(data)).pages) == 2
    assert api_client.get(f"/api/v1/attachments/{v['minutes_file']['id']}/", **h["bm_fin"]).status_code in (403, 404)
    # A new score without a new file keeps the uploaded minutes.
    r = _record(api_client, org, "bm_sec", vid, score=82)
    assert r.status_code == 200 and r.json()["visits"][0]["minutes_file"]["id"] == v["minutes_file"]["id"]
    # The manager confirms ⇒ whoever scheduled and recorded it is told; the office can't change it now.
    assert api_client.post(f"{WKA}visits/{vid}/respond/", {}, format="json", **h["bm_mgr"]).status_code == 200
    assert Notification.objects.filter(kind="branch_visit_answered", user__username="bm_sec").exists()
    assert _record(api_client, org, "bm_sec", vid, score=90).status_code == 403
    r = _record(api_client, org, "bm_exec", vid, score=75, minutes="تصحيح المدير التنفيذي")
    assert r.status_code == 200 and r.json()["visits"][0]["response"] == "" and r.json()["visit"] == 75
    assert not r.json()["visits"][0]["on_behalf"]


def test_leaving_the_office(api_client, org, clock, sec):
    wid = _open(api_client, org, "bm_exec").json()["id"]
    _office(api_client, org, [str(sec.id)])
    assert api_client.get(f"{WKA}{wid}/", **org["h"]["bm_sec"]).status_code == 200
    assert _office(api_client, org, []).status_code == 200
    assert not WkaMember.objects.filter(wka_id=wid, user=sec).exists()
    assert api_client.get(f"{WKA}{wid}/", **org["h"]["bm_sec"]).status_code == 403
    assert not api_client.get(f"{API}meta/", **org["h"]["bm_sec"]).json()["can_wka"]
    # A month opened later doesn't include them either.
    assert api_client.get(WKA, {"branch": str(org["branch"].id), "month": "2027-01"}, **org["h"]["bm_sec"]).status_code == 403
    assert date(2026, 12, 23) == clock["now"].date()
