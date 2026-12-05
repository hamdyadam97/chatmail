"""URL routes for /api/v1/appointments/."""
from django.urls import path

from . import views

urlpatterns = [
    path("", views.AppointmentListCreateView.as_view(), name="appointment-list"),
    path("hosts/", views.HostListView.as_view(), name="appointment-hosts"),
    path("hosts/<uuid:host_id>/slots/", views.FreeSlotsView.as_view(), name="appointment-slots"),
    path("settings/", views.SettingsView.as_view(), name="appointment-settings"),
    path("settings/blocks/", views.BlockListView.as_view(), name="appointment-blocks"),
    path("settings/blocks/<uuid:block_id>/", views.BlockDetailView.as_view(), name="appointment-block"),
    path("<uuid:appt_id>/", views.AppointmentDetailView.as_view(), name="appointment-detail"),
    path("<uuid:appt_id>/<str:action>/", views.AppointmentActionView.as_view(), name="appointment-action"),
]
