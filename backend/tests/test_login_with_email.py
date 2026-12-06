"""Login with the username or the work e-mail on our domain (user decision
2026-12-06): many people type their e-mail at the login screen."""
import pytest
from django.core.cache import cache

from apps.external_mail.models import ExternalMailbox

from .conftest import DEFAULT_PASSWORD, login

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _setup(settings):
    settings.EXTERNAL_MAIL_DOMAIN = "corp.test"
    cache.clear()


def test_username_or_work_email(api_client, user_factory):
    from rest_framework.test import APIClient

    user_factory("ahmed.kamal")
    assert login(APIClient(), "ahmed.kamal").status_code == 200
    assert login(APIClient(), "ahmed.kamal@corp.test").status_code == 200
    assert login(APIClient(), "  Ahmed.Kamal@CORP.test ").status_code == 200
    # wrong password stays the generic message
    bad = login(APIClient(), "ahmed.kamal@corp.test", "Wrong#Pass123")
    assert bad.status_code == 401 and "غير صحيحة" in str(bad.json())


def test_other_domains_are_refused_with_a_hint(api_client, user_factory):
    from rest_framework.test import APIClient

    user_factory("sara")
    r = login(APIClient(), "sara@gmail.com")
    assert r.status_code == 401 and "@corp.test" in str(r.json())


def test_renamed_mailbox_address_reaches_its_owner(api_client, user_factory):
    from rest_framework.test import APIClient

    u = user_factory("n.harbi")
    ExternalMailbox.objects.create(user=u, local_part="noura")
    assert login(APIClient(), "noura@corp.test").status_code == 200


def test_without_a_domain_only_the_username(api_client, user_factory, settings):
    from rest_framework.test import APIClient

    settings.EXTERNAL_MAIL_DOMAIN = ""
    user_factory("omar")
    assert login(APIClient(), "omar").status_code == 200
    r = login(APIClient(), "omar@corp.test")
    assert r.status_code == 401 and "اسم المستخدم" in str(r.json())


def test_throttle_counts_the_account_however_typed(api_client, user_factory):
    from apps.accounts.throttles import LoginUsernameThrottle

    u = user_factory("khaled")

    class Req:
        user = None

        def __init__(self, name):
            self.data = {"username": name}

    t = LoginUsernameThrottle()
    assert t.get_cache_key(Req("khaled"), None) == t.get_cache_key(Req("KHALED@corp.test"), None)
    assert f"u{u.id}" in t.get_cache_key(Req("khaled"), None)
    assert DEFAULT_PASSWORD  # imported helper stays used
