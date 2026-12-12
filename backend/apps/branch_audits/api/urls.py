"""URL routes for /api/v1/branch-audits/."""
from django.urls import path

from . import views

urlpatterns = [
    path("", views.ListCreateView.as_view(), name="branch-audit-list"),
    path("meta/", views.MetaView.as_view(), name="branch-audit-meta"),
    path("settings/", views.SettingsView.as_view(), name="branch-audit-settings"),
    path("report/", views.ReportView.as_view(), name="branch-audit-report"),
    path("<uuid:req_id>/", views.DetailView.as_view(), name="branch-audit-detail"),
    path("<uuid:req_id>/<str:action>/", views.ActionView.as_view(), name="branch-audit-action"),
]
