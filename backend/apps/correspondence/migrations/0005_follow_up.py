"""«للمراجعة»: a personal re-read highlight on the participant row."""
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("correspondence", "0004_reply_dismissed")]

    operations = [
        migrations.AddField(
            model_name="correspondenceparticipant",
            name="follow_up_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
    ]
