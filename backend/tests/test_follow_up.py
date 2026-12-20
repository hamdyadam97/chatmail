"""«للمراجعة» (user decision 2026-12-20): a personal re-read highlight — the
row stands out in the list and lands in the Review folder, WITHOUT touching
read_at or any unread/reply counter (explicitly NOT «mark as unread»)."""
import pytest

from apps.correspondence.models import CorrespondenceParticipant

from .correspondence_utils import compose, make_employee, office  # noqa: F401  (fixture)
from .messaging_utils import auth

pytestmark = pytest.mark.django_db

API = "/api/v1/correspondences/"


def _sent(api_client, office):  # noqa: F811
    res = compose(api_client, office["h_s"], to=[office["r1"]], cc=[office["r2"]],
                  subject="محضر اجتماع", send=True)
    assert res.status_code == 201, res.content
    return res.json()["id"]


def _flag(api_client, headers, cid, **flags):
    return api_client.post(f"{API}{cid}/flags/", flags, format="json", **headers)


def test_follow_up_highlights_without_touching_read_state(api_client, office):  # noqa: F811
    cid = _sent(api_client, office)
    h1 = office["h_r1"]

    # المستلم يقرأ أولًا (read_at يُسجَّل كأي رسالة)
    assert api_client.post(f"{API}{cid}/read/", {}, format="json", **h1).status_code == 204
    row = CorrespondenceParticipant.objects.get(correspondence_id=cid, user=office["r1"])
    assert row.read_at is not None
    counts = api_client.get(f"{API}counts/", **h1).json()
    assert counts["inbox_unread"] == 0 and counts["review"] == 0

    # «للمراجعة»: تظليل شخصي — read_at والعدّادات لا تتغير
    r = _flag(api_client, h1, cid, follow_up=True)
    assert r.status_code == 200 and r.json()["follow_up"] is True
    row.refresh_from_db()
    assert row.follow_up_at is not None and row.read_at is not None
    counts = api_client.get(f"{API}counts/", **h1).json()
    assert counts["inbox_unread"] == 0 and counts["review"] == 1

    # القائمة تحمل العلم للتظليل
    inbox = api_client.get(f"{API}?folder=inbox", **h1).json()
    item = next(i for i in inbox["results"] if i["id"] == cid)
    assert item["follow_up"] is True and item["read_at"] is not None

    # مجلد «للمراجعة» يجمعها ولا يجمع غيرها
    other = compose(api_client, office["h_s"], to=[office["r1"]], subject="أخرى", send=True)
    review = api_client.get(f"{API}?folder=review", **h1).json()
    assert [i["id"] for i in review["results"]] == [cid]

    # إزالة التظليل تخرجها من المجلد
    r = _flag(api_client, h1, cid, follow_up=False)
    assert r.status_code == 200 and r.json()["follow_up"] is False
    review = api_client.get(f"{API}?folder=review", **h1).json()
    assert review["results"] == []
    assert api_client.get(f"{API}counts/", **h1).json()["review"] == 0


def test_follow_up_is_per_participant_and_sender_can_flag(api_client, office):  # noqa: F811
    cid = _sent(api_client, office)
    # المرسل يعلّم صادره للمراجعة
    assert _flag(api_client, office["h_s"], cid, follow_up=True).json()["follow_up"] is True
    sent = api_client.get(f"{API}?folder=review", **office["h_s"]).json()
    assert [i["id"] for i in sent["results"]] == [cid]
    # وعلم المستقلين مستقل: r2 لم يعلّم شيئًا
    review_r2 = api_client.get(f"{API}?folder=review", **office["h_r2"]).json()
    assert review_r2["results"] == []
    # والمستلم يعلّم نسخته دون أن يرى علم المرسل في قائمته
    assert _flag(api_client, office["h_r1"], cid, follow_up=True).json()["follow_up"] is True
    inbox = api_client.get(f"{API}?folder=inbox", **office["h_r1"]).json()
    item = next(i for i in inbox["results"] if i["id"] == cid)
    assert item["follow_up"] is True


def test_follow_up_requires_participation(api_client, office, user_factory, branch_a):  # noqa: F811
    cid = _sent(api_client, office)
    make_employee(user_factory, "c_out2", branch_a)
    h = auth(api_client, "c_out2")
    assert _flag(api_client, h, cid, follow_up=True).status_code == 403
