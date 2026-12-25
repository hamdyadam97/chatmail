"""«أنواع الطلبات» and everything behind approvals.define — the request types,
«طلبات التدقيق» and «أوامر المهام» settings, the request observers, reopening
an auto-closed audit — for the system admin only (user decision 2026-12-26).
The executive keeps what was given to them by name (the daily meeting and WKA
settings check `is_executive` on their own)."""
from django.db import migrations

CODE = "approvals.define"
KEEP = "sys_admin"
REVERSE_TO = ["branch_manager", "regional_manager", "executive"]


def admin_only(apps, schema_editor):
    RolePermission = apps.get_model("authorization", "RolePermission")
    RolePermission.objects.filter(permission__code=CODE).exclude(role__code=KEEP).delete()


def restore(apps, schema_editor):
    Permission = apps.get_model("authorization", "Permission")
    Role = apps.get_model("authorization", "Role")
    RolePermission = apps.get_model("authorization", "RolePermission")
    perm = Permission.objects.filter(code=CODE).first()
    if perm is None:
        return
    for role in Role.objects.filter(code__in=REVERSE_TO):
        RolePermission.objects.get_or_create(role=role, permission=perm)


class Migration(migrations.Migration):
    dependencies = [("authorization", "0004_five_roles")]
    operations = [migrations.RunPython(admin_only, restore)]
