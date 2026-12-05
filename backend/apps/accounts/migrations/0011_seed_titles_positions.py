"""The starting lists of titles and positions (user decision 2026-12-05) and
everyone's shown name (no title yet → the name itself). Idempotent."""
from django.db import migrations

HONORIFICS = [("أ.", 10), ("د.", 20), ("أ.د.", 30), ("م.", 40)]
POSITIONS = [
    ("الوكيل العام", 10),
    ("المدير التنفيذي", 20),
    ("المدير الإقليمي", 30),
    ("مدير معهد", 40),
    ("مدير فرع", 50),
    ("مدير إدارة", 60),
    ("موظف", 70),
]


def forwards(apps, schema_editor):
    Honorific = apps.get_model("accounts", "Honorific")
    Position = apps.get_model("accounts", "Position")
    User = apps.get_model("accounts", "User")
    for name, order in HONORIFICS:
        Honorific.objects.get_or_create(name=name, defaults={"sort_order": order})
    for name, order in POSITIONS:
        Position.objects.get_or_create(name=name, defaults={"sort_order": order})
    for u in User.objects.filter(display_name="").only("id", "full_name", "first_name", "last_name", "username"):
        name = u.full_name or " ".join(p for p in (u.first_name, u.last_name) if p).strip() or u.username
        User.objects.filter(id=u.id).update(display_name=name)


class Migration(migrations.Migration):
    dependencies = [("accounts", "0010_titles_positions")]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
