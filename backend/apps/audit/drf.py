"""DRF exception hook: record unauthorized access attempts (401/403) on
API endpoints in the audit log. Auth endpoints audit themselves (login
success/failure, MFA failures) so they are excluded here to avoid noise.
"""
import math

from rest_framework.exceptions import Throttled
from rest_framework.views import exception_handler as drf_exception_handler

from .services import log, request_context

_SKIP_PREFIXES = ("/api/v1/auth/",)


def _minutes_ar(n):
    if n == 1:
        return "دقيقة واحدة"
    if n == 2:
        return "دقيقتين"
    if 3 <= n <= 10:
        return f"{n} دقائق"
    return f"{n} دقيقة"


def throttled_message(wait):
    """Arabic text for a 429, with the wait rounded up to whole minutes."""
    if wait is None:
        return "محاولات كثيرة في وقت قصير. حاول مرة أخرى بعد قليل."
    minutes = max(1, math.ceil(wait / 60))
    return f"محاولات كثيرة في وقت قصير. حاول مرة أخرى بعد {_minutes_ar(minutes)}."


def exception_handler(exc, context):
    response = drf_exception_handler(exc, context)
    if response is not None and isinstance(exc, Throttled):
        # DRF's text is half English ("Expected available in N seconds").
        response.data = {"detail": throttled_message(exc.wait)}
    request = context.get("request")
    if (
        response is not None
        and response.status_code in (401, 403)
        and request is not None
        and request.path.startswith("/api/")
        and not request.path.startswith(_SKIP_PREFIXES)
    ):
        user = getattr(request, "user", None)
        actor = user if getattr(user, "is_authenticated", False) else None
        log(
            actor=actor,
            action="unauthorized_access_denied",
            target_type="api_endpoint",
            ip=request_context(request)["ip"],
            user_agent=request_context(request)["user_agent"],
            metadata={
                "path": request.path,
                "method": request.method,
                "status": response.status_code,
            },
        )
    return response
