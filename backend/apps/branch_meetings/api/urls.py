"""URL routes for /api/v1/branch-meetings/."""
from django.urls import path

from . import views

urlpatterns = [
    path("meta/", views.MetaView.as_view(), name="branch-meeting-meta"),
    path("today/", views.TodayView.as_view(), name="branch-meeting-today"),
    path("start/", views.StartView.as_view(), name="branch-meeting-start"),
    path("report/", views.ReportView.as_view(), name="branch-meeting-report"),
    path("history/", views.HistoryView.as_view(), name="branch-meeting-history"),
    path("settings/", views.SettingsView.as_view(), name="branch-meeting-settings"),
    path("settings/leaves/", views.LeavesView.as_view(), name="branch-meeting-leaves"),
    path("settings/leaves/<uuid:leave_id>/", views.LeaveDetailView.as_view(), name="branch-meeting-leave"),
    path("settings/holidays/", views.HolidaysView.as_view(), name="branch-meeting-holidays"),
    path("settings/holidays/<uuid:holiday_id>/", views.HolidayDetailView.as_view(), name="branch-meeting-holiday"),
    path("actions/<uuid:action_id>/", views.MeetingActionView.as_view(), name="branch-meeting-action-item"),
    path("actions/<uuid:action_id>/task-order/", views.MeetingActionOrderView.as_view(), name="branch-meeting-action-order"),
    path("weekly/", views.WeeklyView.as_view(), name="branch-weekly"),
    path("weekly/overview/", views.WeeklyOverviewView.as_view(), name="branch-weekly-overview"),
    path("weekly/<uuid:report_id>/", views.WeeklyDetailView.as_view(), name="branch-weekly-detail"),
    path("weekly/<uuid:report_id>/submit/", views.WeeklySubmitView.as_view(), name="branch-weekly-submit"),
    path("wka/", views.WkaView.as_view(), name="branch-wka"),
    path("wka/overview/", views.WkaOverviewView.as_view(), name="branch-wka-overview"),
    path("wka/config/", views.WkaConfigView.as_view(), name="branch-wka-config"),
    path("wka/visits/<uuid:visit_id>/<str:action>/", views.WkaVisitActionView.as_view(), name="branch-wka-visit"),
    path("wka/<uuid:wka_id>/", views.WkaDetailView.as_view(), name="branch-wka-detail"),
    path("wka/<uuid:wka_id>/visits/", views.WkaVisitsView.as_view(), name="branch-wka-visits"),
    path("wka/<uuid:wka_id>/proofs/", views.WkaProofsView.as_view(), name="branch-wka-proofs"),
    path("wka/<uuid:wka_id>/proofs/<uuid:proof_id>/", views.WkaProofDetailView.as_view(), name="branch-wka-proof"),
    path("wka/<uuid:wka_id>/<str:action>/", views.WkaEditView.as_view(), name="branch-wka-edit"),
    path("fields/", views.FieldsView.as_view(), name="branch-meeting-fields"),
    path("fields/<uuid:field_id>/", views.FieldDetailView.as_view(), name="branch-meeting-field"),
    path("<uuid:meeting_id>/", views.DetailView.as_view(), name="branch-meeting-detail"),
    path("<uuid:meeting_id>/code/", views.CodeView.as_view(), name="branch-meeting-code"),
    path("<uuid:meeting_id>/<str:action>/", views.ActionView.as_view(), name="branch-meeting-action"),
]
