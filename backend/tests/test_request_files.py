"""Several files per request (user decision 2026-12-07): «طلب واحد بمرفقاته»
(one decision; every approver signs every «للتوقيع» file, «للاطلاع» files are
read only) or «كل ملف طلب منفصل» (one request per file in one go)."""
import base64
import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from pypdf import PdfReader

from apps.approvals.models import ApprovalRequest

from .conftest import DEFAULT_PASSWORD
from .test_signed_requests import API, _download, _png, _scan, org  # noqa: F401  (fixture)

pytestmark = pytest.mark.django_db


def _up(name):
    return SimpleUploadedFile(name, _scan(), content_type="image/jpeg")


def _file_many(api_client, org, names, kinds, **extra):
    return api_client.post(f"{API}file-request/", {
        "workflow_id": org["wf"]["id"], "title": "صرف مستلزمات", "note": "مرفقات",
        "files": [_up(n) for n in names], "kinds": kinds, **extra,
    }, format="multipart", **org["h"]["sr_emp"])


def _pdf_text(resp):
    raw = b"".join(resp.streaming_content) if hasattr(resp, "streaming_content") else resp.content
    return PdfReader(io.BytesIO(raw)).pages[0].extract_text()


def _sign_ready(api_client, h, *who):
    for w in who:
        api_client.put(f"{API}signature/", {"image": base64.b64encode(_png()).decode()}, format="json", **h[w])


def test_one_request_signs_every_sign_file(api_client, org):
    h = org["h"]
    # needs at least one «للتوقيع»
    bad = _file_many(api_client, org, ["a.jpg", "b.jpg"], ["view", "view"])
    assert bad.status_code == 400

    r = _file_many(api_client, org, ["invoice.jpg", "quote.jpg", "offer.jpg"], ["view", "sign", "sign"])
    assert r.status_code == 201, r.content
    req = r.json()
    # the first «للتوقيع» file is the main document; the others follow
    assert req["source_file"]["name"] == "quote.pdf"
    assert [(f["kind"], f["source_file"]["name"]) for f in req["files"]] == [("view", "invoice.pdf"), ("sign", "offer.pdf")]
    rid, offer = req["id"], req["files"][1]["id"]
    # approvers read every file (attached to the correspondence)
    for f in req["files"]:
        assert _download(api_client, h["sr_bm"], f["source_file"]["id"]).status_code == 200
        assert _download(api_client, h["sr_out"], f["source_file"]["id"]).status_code == 403

    _sign_ready(api_client, h, "sr_bm", "sr_exec")
    decide = lambda who, **b: api_client.post(f"{API}{rid}/decide/", {"decision": "approved", **b}, format="json", **h[who])
    # a page on every «للتوقيع» file is required
    assert decide("sr_bm", password=DEFAULT_PASSWORD, page=1).status_code == 400
    assert decide("sr_bm", password=DEFAULT_PASSWORD, page=1, files=[{"id": offer, "page": 3}]).status_code == 400
    one = decide("sr_bm", password=DEFAULT_PASSWORD, page=1, files=[{"id": offer, "page": 1, "x": 40, "y": 60}])
    assert one.status_code == 201, one.content
    two = decide("sr_exec", password=DEFAULT_PASSWORD, page=1, files=[{"id": offer, "page": 1}])
    assert two.status_code == 201, two.content
    done = two.json()
    assert done["status"] == "approved" and done["signature_count"] == 2
    view, sign = done["files"]
    assert view["signed_file"] is None and view["signature_count"] == 0
    assert sign["signature_count"] == 2 and sign["signature_boxes"][0]["x"] == 40
    ref = ApprovalRequest.objects.get(id=rid).correspondence.reference_number
    resp = _download(api_client, h["sr_emp"], sign["signed_file"]["id"])
    assert resp.status_code == 200 and _pdf_text(resp).count(ref) == 2
    assert _download(api_client, h["sr_out"], sign["signed_file"]["id"]).status_code == 403


def test_resubmit_view_file_keeps_signatures_sign_file_restarts(api_client, org):
    h = org["h"]
    req = _file_many(api_client, org, ["quote.jpg", "offer.jpg"], ["sign", "sign"]).json()
    rid, offer = req["id"], req["files"][0]["id"]
    _sign_ready(api_client, h, "sr_bm", "sr_exec")
    ok = api_client.post(f"{API}{rid}/decide/", {"decision": "approved", "password": DEFAULT_PASSWORD, "page": 1,
                                                 "files": [{"id": offer, "page": 1}]}, format="json", **h["sr_bm"])
    assert ok.status_code == 201, ok.content
    back = api_client.post(f"{API}{rid}/decide/", {"decision": "returned", "note": "عرض السعر الثاني ناقص ختم"},
                           format="json", **h["sr_exec"])
    assert back.status_code == 201 and back.json()["status"] == "returned"

    # adding a «للاطلاع» file: the branch manager's signatures stay, back to the executive
    again = api_client.post(f"{API}{rid}/resubmit/", {"note": "أضفت المستند", "files": [_up("stamp.jpg")],
                                                      "kinds": ["view"]}, format="multipart", **h["sr_emp"])
    assert again.status_code == 200, again.content
    r = again.json()
    assert r["status"] == "pending" and r["round"] == 1 and r["current_step_order"] == 2
    assert r["signature_count"] == 1 and r["files"][0]["signature_count"] == 1
    assert [f["kind"] for f in r["files"]] == ["sign", "view"]

    # returned again; now the «للتوقيع» attachment is replaced: a new round, nobody's signature left
    api_client.post(f"{API}{rid}/decide/", {"decision": "returned", "note": "استبدل العرض"}, format="json", **h["sr_exec"])
    again = api_client.post(f"{API}{rid}/resubmit/", {"files": [_up("offer2.jpg")], "kinds": ["sign"], "remove": [offer]},
                            format="multipart", **h["sr_emp"])
    assert again.status_code == 200, again.content
    r = again.json()
    assert r["round"] == 2 and r["current_step_order"] == 1 and r["signature_count"] == 0 and r["signed_file"] is None
    assert [(f["kind"], f["source_file"]["name"], f["signature_count"]) for f in r["files"]] == [
        ("view", "stamp.pdf", 0), ("sign", "offer2.pdf", 0)]
    # the new file (bound to no correspondence) is still readable by the approvers only
    assert _download(api_client, h["sr_bm"], r["files"][1]["source_file"]["id"]).status_code == 200
    assert _download(api_client, h["sr_out"], r["files"][1]["source_file"]["id"]).status_code == 403


def test_split_makes_one_request_per_file(api_client, org):
    h = org["h"]
    r = _file_many(api_client, org, ["a.jpg", "b.jpg"], [], mode="split", titles=["صرف أ", ""])
    assert r.status_code == 201, r.content
    reqs = r.json()["requests"]
    assert len(reqs) == 2 and len({x["correspondence"]["id"] for x in reqs}) == 2
    assert [x["title"] for x in reqs] == ["طلب صرف: صرف أ", "طلب صرف: صرف مستلزمات"]
    assert all(x["files"] == [] and x["status"] == "pending" for x in reqs)
    # each takes its own decision
    api_client.post(f"{API}{reqs[0]['id']}/decide/", {"decision": "rejected"}, format="json", **h["sr_bm"])
    statuses = {str(x.id): x.status for x in ApprovalRequest.objects.filter(id__in=[q["id"] for q in reqs])}
    assert statuses == {reqs[0]["id"]: "rejected", reqs[1]["id"]: "pending"}
