"""The shared report fields agreed in the 2026-12-22 meeting minutes (user
decision): each department's daily report to the branch manager. The
administrators add or remove fields from «الإعدادات»; a department that already
has shared fields is left as it is."""
from django.db import migrations

N, T, Y = "number", "text", "yesno"

DEFAULTS = {
    "finance": [
        ("الإيرادات", N),
        ("إيرادات التسجيل", N),
        ("المصروفات", N),
        ("ملاحظات مالية", T),
    ],
    "training": [
        ("أعداد الحضور (في كل تخصص وكل ربع)", T),
        ("أعداد الغياب (في كل تخصص وكل ربع)", T),
        ("هل تمت الاختبارات؟", Y),
        ("نتائج الاختبارات", T),
        ("رسائل الإنذار للغائبين", T),
        ("شكاوى الطلاب وحلولها", T),
        ("التوجيهات التي تمت", T),
        ("ملاحظات على المدربين والعملية التدريبية", T),
        ("التزام المدربين بالمادة المقررة", Y),
        ("ما تم رصده على المدربين", T),
        ("التزام المدربين بالزي", Y),
        ("المخالفات", T),
    ],
    "admin": [
        ("أعداد المسجلين من المسوقين", N),
        ("أعداد المسجلين من المعهد", N),
        ("أعداد الطلبة المحالين للتدريب", N),
        ("إنزال السندات والعقود وتوقيعها من المدير", Y),
        ("الاحتفاظ بالملفات والعقود", Y),
        ("المراجعون والشكاوى", T),
    ],
    "marketing": [
        ("عدد الزيارات الصباحية", N),
        ("نتائج الزيارات", T),
        ("التسويق عبر وسائل التواصل الاجتماعي", T),
        ("التسويق للدورات الاحترافية", T),
        ("التسويق للبرنامج التطويري «مهاراتي»", T),
        ("التسويق الميداني", T),
        ("التسويق للغة", T),
        ("التسويق للقدرات", T),
        ("عدد المسجلين", N),
    ],
    "hr": [
        ("العقود الجديدة", T),
        ("العقود المطلوب إلغاؤها", T),
        ("القضايا ومواعيدها", T),
        ("طلبات الاستقدام", T),
        ("طلبات تجديد الإقامات", T),
        ("طلبات تغيير المهن", T),
        ("طلبات مراجعة البنك", T),
        ("عقود الاعتماد لدى المؤسسة", T),
        ("نقل الكفالات", T),
        ("حالة نطاقات", T),
    ],
}


def seed(apps, schema_editor):
    ReportField = apps.get_model("branch_meetings", "ReportField")
    for department, rows in DEFAULTS.items():
        if ReportField.objects.filter(department=department, branch__isnull=True).exists():
            continue
        for order, (label, kind) in enumerate([*rows, ("المعوقات", T)], start=1):
            ReportField.objects.create(department=department, branch=None, label=label, kind=kind, order=order)


class Migration(migrations.Migration):
    dependencies = [("branch_meetings", "0002_report_fields_quality")]

    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
