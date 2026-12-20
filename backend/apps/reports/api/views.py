"""/api/v1/reports/ — aggregate metadata reports and service health."""
from django.http import HttpResponse
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from apps.audit.services import log, request_context
from apps.authorization.services import has_permission

from .. import request_cycle, services
from ..export import build_workbook


class ReportThrottle(SimpleRateThrottle):
    scope = "reports"
    rate = "30/min"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": str(request.user.pk)}


class ReportView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReportThrottle]

    def get(self, request):
        return Response(_audited_report(request, "report_viewed"))


def _audited_report(request, action: str) -> dict:
    params = request.query_params
    unit = services.resolve_unit(params.get("unit_type", "all"), params.get("unit_id"))
    services.require_report_access(request.user, unit)
    start, end = services.parse_period(params.get("from"), params.get("to"))
    report = services.build_report(unit, start, end)
    # Metadata access by an administrator is itself audited (§5.6).
    log(
        actor=request.user,
        action=action,
        target_type=report["scope"]["type"],
        target_id=unit.id if unit else None,
        metadata={"from": report["period"]["from"], "to": report["period"]["to"]},
        **request_context(request),
    )
    return report


class ReportExportView(APIView):
    """The same aggregate report as an .xlsx file (same access, audited separately)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ReportThrottle]

    def get(self, request):
        report = _audited_report(request, "report_exported")
        response = HttpResponse(
            build_workbook(report),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        name = f'report-{report["period"]["from"]}-{report["period"]["to"]}.xlsx'
        response["Content-Disposition"] = f'attachment; filename="{name}"'
        response["Cache-Control"] = "no-store"
        return response


class ReportUnitsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(services.reportable_units(request.user))


class HealthView(APIView):
    """Service status — no org data at all; for report viewers and auditors."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not (services.reportable_units(request.user) or has_permission(request.user, "audit.view", unit=None)):
            raise PermissionDenied("reports.view_metadata or audit.view required.")
        return Response(services.health())


def _cycle_report(request):
    params = request.query_params
    return request_cycle.build_cycle(
        user=request.user,
        type_id=params.get("type"),
        date_from=params.get("from"),
        date_to=params.get("to"),
        branch_id=params.get("branch"),
        status=params.get("status", ""),
        execution=params.get("execution", ""),
        audit=params.get("audit", ""),
        q=params.get("q", ""),
    )


class RequestCycleMetaView(APIView):
    """The cycle report's selectors — central report viewers only."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(request_cycle.cycle_meta(request.user))


class RequestCycleView(APIView):
    """Per-request lifecycle (who did each step, when) — central report
    viewers only; every view is audited with counts only."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ReportThrottle]

    def get(self, request):
        report = _cycle_report(request)
        log(
            actor=request.user,
            action="request_cycle_viewed",
            target_type="request_cycle",
            target_id=report["type"]["id"],
            metadata={
                "type": report["type"]["name"],
                "from": report["period"]["from"],
                "to": report["period"]["to"],
                "rows": report["summary"]["total"],
                "truncated": report["truncated"],
            },
            **request_context(request),
        )
        return Response(report)


class RequestCycleExportView(APIView):
    """The same cycle report as an .xlsx file (same access, audited separately)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ReportThrottle]

    def get(self, request):
        report = _cycle_report(request)
        _log_cycle_export(request, report, "xlsx")
        response = HttpResponse(
            request_cycle.cycle_workbook(report),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        name = f'cycle-{report["type"]["name"]}-{report["period"]["from"]}-{report["period"]["to"]}.xlsx'
        response["Content-Disposition"] = f'attachment; filename="{name}"'
        response["Cache-Control"] = "no-store"
        return response


class RequestCyclePdfView(APIView):
    """The same cycle report as a printable .pdf (same rows and filters, RTL)."""

    permission_classes = [IsAuthenticated]
    throttle_classes = [ReportThrottle]

    def get(self, request):
        report = _cycle_report(request)
        _log_cycle_export(request, report, "pdf")
        response = HttpResponse(request_cycle.cycle_pdf(report), content_type="application/pdf")
        name = f'تقرير-دورة-الطلبات-{report["period"]["from"]}-{report["period"]["to"]}.pdf'
        response["Content-Disposition"] = f'attachment; filename="{name}"'
        response["Cache-Control"] = "no-store"
        return response


def _log_cycle_export(request, report: dict, fmt: str) -> None:
    log(
        actor=request.user,
        action="request_cycle_exported",
        target_type="request_cycle",
        target_id=report["type"]["id"],
        metadata={
            "type": report["type"]["name"],
            "from": report["period"]["from"],
            "to": report["period"]["to"],
            "rows": report["summary"]["total"],
            "truncated": report["truncated"],
            "format": fmt,
        },
        **request_context(request),
    )
