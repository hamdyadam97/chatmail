"""URL routes for /api/v1/users/."""
from django.urls import path

from . import admin_views, titles_views, user_views

urlpatterns = [
    path("me/", user_views.MeView.as_view(), name="users-me"),
    path("me/profile/", user_views.MyProfileView.as_view(), name="users-me-profile"),
    path("", user_views.UserDirectoryView.as_view(), name="users-directory"),
    path("managed/", admin_views.ManagedUsersView.as_view(), name="users-managed"),
    path("managed/export/", admin_views.ManagedUsersExportView.as_view(), name="users-managed-export"),
    path("managed/export/pdf/", admin_views.ManagedUsersPdfView.as_view(), name="users-managed-export-pdf"),
    path("titles/<str:kind>/", titles_views.TitleListView.as_view(), name="users-titles"),
    path("titles/<str:kind>/<uuid:item_id>/", titles_views.TitleDetailView.as_view(), name="users-title-detail"),
    path("titles/<str:kind>/<uuid:item_id>/fill-unset/", titles_views.FillUnsetView.as_view(), name="users-title-fill"),
    path("managed/bulk-titles/", titles_views.BulkAssignView.as_view(), name="users-bulk-titles"),
    path("managed/bulk-department/", admin_views.BulkDepartmentView.as_view(), name="users-bulk-department"),
    path("import/", admin_views.EmployeeImportView.as_view(), name="users-import"),
    path("import/template/", admin_views.EmployeeImportTemplateView.as_view(), name="users-import-template"),
    path("<uuid:user_id>/memberships/", admin_views.MembershipsView.as_view(), name="user-memberships"),
    path(
        "<uuid:user_id>/memberships/<uuid:membership_id>/",
        admin_views.MembershipDetailView.as_view(),
        name="user-membership-detail",
    ),
    path("<uuid:user_id>/transfer/", admin_views.TransferView.as_view(), name="user-transfer"),
    path("<uuid:user_id>/revoke-sessions/", admin_views.RevokeSessionsView.as_view(), name="user-revoke-sessions"),
    path("<uuid:user_id>/", user_views.UserDetailView.as_view(), name="user-detail"),
    path("<uuid:user_id>/purge/", user_views.PurgeUserView.as_view(), name="user-purge"),
    path(
        "<uuid:user_id>/reset-password/",
        user_views.ResetPasswordView.as_view(),
        name="user-reset-password",
    ),
]
