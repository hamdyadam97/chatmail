"""URL routes for /api/v1/reminders/."""
from django.urls import path

from . import views

urlpatterns = [
    path("", views.ReminderListCreateView.as_view(), name="reminder-list"),
    path("<uuid:reminder_id>/", views.ReminderDetailView.as_view(), name="reminder-detail"),
    path("<uuid:reminder_id>/done/", views.DoneView.as_view(), name="reminder-done"),
    path("<uuid:reminder_id>/cancel/", views.CancelView.as_view(), name="reminder-cancel"),
]
