"""URL routes for /api/v1/task-orders/."""
from django.urls import path

from . import views

urlpatterns = [
    path("", views.ListCreateView.as_view(), name="task-order-list"),
    path("meta/", views.MetaView.as_view(), name="task-order-meta"),
    path("settings/", views.SettingsView.as_view(), name="task-order-settings"),
    path("<uuid:order_id>/", views.DetailView.as_view(), name="task-order-detail"),
    path("<uuid:order_id>/<str:action>/", views.ActionView.as_view(), name="task-order-action"),
]
