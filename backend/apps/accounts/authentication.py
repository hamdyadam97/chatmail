"""DRF authentication: Bearer JWT access tokens."""
from datetime import timedelta

from django.utils import timezone
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed, PermissionDenied

from .models import User
from .tokens import TokenError, decode_access_token

# An account still on its temporary password (must_change_password) reaches
# only these until it picks its own (user decision 2026-12-03) — the clients
# already lock the screen; the server now refuses the rest too.
PASSWORD_CHANGE_ALLOWED_PREFIXES = (
    "/api/v1/auth/",  # password change, logout, refresh, support, app version
    "/api/v1/notifications/push/",  # device push (un)registration — no content
)
PASSWORD_CHANGE_ALLOWED_EXACT = ("/api/v1/users/me/",)


def password_change_allows(path: str) -> bool:
    return path in PASSWORD_CHANGE_ALLOWED_EXACT or path.startswith(PASSWORD_CHANGE_ALLOWED_PREFIXES)


# «آخر نشاط»: one write per user per step at most, not one per request.
ACTIVITY_STEP = timedelta(minutes=15)


def touch_activity(user) -> None:
    now = timezone.now()
    if user.last_active_at is None or now - user.last_active_at >= ACTIVITY_STEP:
        User.objects.filter(id=user.id).update(last_active_at=now)
        user.last_active_at = now


class PasswordChangeRequired(PermissionDenied):
    default_detail = "غيّر كلمة المرور المؤقتة أولًا."
    default_code = "password_change_required"


class JWTAuthentication(BaseAuthentication):
    keyword = "Bearer"

    def authenticate_header(self, request):
        # Ensures DRF returns 401 (not 403) for AuthenticationFailed.
        return self.keyword

    def authenticate(self, request):
        header = request.META.get("HTTP_AUTHORIZATION", "")
        if not header.startswith(f"{self.keyword} "):
            return None
        token = header[len(self.keyword) + 1 :].strip()
        if not token:
            return None
        try:
            payload = decode_access_token(token)
        except TokenError:
            raise AuthenticationFailed("Invalid or expired access token.")
        try:
            user = User.objects.get(id=payload["sub"])
        except (User.DoesNotExist, KeyError):
            raise AuthenticationFailed("Unknown user.")
        if not user.is_active:
            raise AuthenticationFailed("User account is inactive.")
        if user.must_change_password and not password_change_allows(request.path):
            raise PasswordChangeRequired()
        touch_activity(user)
        return (user, payload)
