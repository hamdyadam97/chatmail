"""Add the institutes' request types with their approval paths (user decision
2026-12-08). Run once:

    manage.py seed_request_types [--by <admin username>] [--dry-run]

Approvers are roles relative to the requester's branch — no names here:
B = the requester's branch manager, R = the regional manager of that branch,
E = the executive director. The requester is never in their own path, so a
branch manager's types start at R and the regional manager's at E.

Idempotent: a type with the same name and the same «من يقدّمه» already there
(active or retired) is left as it is. Executor and auditor are set afterwards
from «أنواع الطلبات»."""

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.approvals.models import ApprovalStep, ApprovalWorkflow

SELECTORS = {
    "B": {"role": "branch_manager", "scope": "sender_branch"},
    "R": {"role": "regional_manager", "scope": "sender_branch"},
    "E": {"role": "executive", "scope": "central"},
}

EMPLOYEE: list[str] = []
BRANCH_MANAGER = ["branch_manager"]
REGIONAL = ["regional_manager"]

# (name, steps, who files it)
TYPES = [
    # 1. طلبات الموظفين
    ("طلب إجازة", "B", EMPLOYEE),
    ("طلب إذن انصراف", "B", EMPLOYEE),
    ("طلب تأخير عن الدوام", "B", EMPLOYEE),
    ("تعديل الحضور والانصراف", "B", EMPLOYEE),
    ("طلب تكليف بمهمة عمل", "B", EMPLOYEE),
    ("طلب انتداب", "BR", EMPLOYEE),
    ("طلب سلفة مالية", "BR", EMPLOYEE),
    ("طلب تعويض مصروفات", "BR", EMPLOYEE),
    ("طلب شهادة تعريف بالراتب", "B", EMPLOYEE),
    ("طلب شهادة خبرة", "BR", EMPLOYEE),
    ("طلب نقل إلى فرع آخر", "BRE", EMPLOYEE),
    ("طلب ترقية", "BRE", EMPLOYEE),
    ("طلب تدريب", "BR", EMPLOYEE),
    ("طلب شكوى إدارية", "BR", EMPLOYEE),
    ("طلب تظلم", "RE", EMPLOYEE),
    ("طلب إنهاء خدمة", "BRE", EMPLOYEE),
    # 2. طلبات مديري الفروع (مدير الفرع مقدّمها)
    ("طلب تعيين موظف", "RE", BRANCH_MANAGER),
    ("طلب توفير موظف", "R", BRANCH_MANAGER),
    ("طلب نقل موظف", "R", BRANCH_MANAGER),
    ("طلب إنهاء خدمات موظف", "RE", BRANCH_MANAGER),
    ("طلب توفير مدرب", "R", BRANCH_MANAGER),
    ("طلب شراء مستلزمات", "R", BRANCH_MANAGER),
    ("طلب صيانة", "R", BRANCH_MANAGER),
    ("طلب أجهزة ومعدات", "RE", BRANCH_MANAGER),
    ("طلب عهدة مالية", "R", BRANCH_MANAGER),
    ("طلب صرف مصروفات", "R", BRANCH_MANAGER),
    ("طلب زيادة ميزانية", "RE", BRANCH_MANAGER),
    ("طلب اعتماد ساعات إضافية", "R", BRANCH_MANAGER),
    ("طلب اعتماد مكافأة", "RE", BRANCH_MANAGER),
    ("طلب حملة تسويقية", "R", BRANCH_MANAGER),
    ("طلب اعتماد عرض أو خصم", "R", BRANCH_MANAGER),
    ("طلب افتتاح قسم جديد", "RE", BRANCH_MANAGER),
    ("طلب اعتماد فعالية", "R", BRANCH_MANAGER),
    ("طلب زيارة إشرافية", "R", BRANCH_MANAGER),
    # 3. طلبات المدير الإقليمي
    ("اعتماد تعيين مدير فرع", "E", REGIONAL),
    ("اعتماد ميزانية الفروع", "E", REGIONAL),
    ("طلب زيادة ميزانية", "E", REGIONAL),
    ("اعتماد مشتريات كبيرة", "E", REGIONAL),
    ("اعتماد مكافآت استثنائية", "E", REGIONAL),
    ("اعتماد خطة تشغيلية", "E", REGIONAL),
    ("اعتماد خطة تسويقية", "E", REGIONAL),
    ("طلب افتتاح فرع", "E", REGIONAL),
    ("طلب إغلاق أو دمج فرع", "E", REGIONAL),
    ("اعتماد مشروع جديد", "E", REGIONAL),
    ("طلب استثناء إداري", "E", REGIONAL),
    ("اعتماد نقل موظف بين المناطق", "E", REGIONAL),
    ("طلب تفويض صلاحيات", "E", REGIONAL),
]


class Command(BaseCommand):
    help = "Add the request types with their approval paths (skips the ones already there)."

    def add_arguments(self, parser):
        parser.add_argument("--by", help="username recorded as creator (default: the first system administrator)")
        parser.add_argument("--dry-run", action="store_true", help="list what would be added, add nothing")

    def handle(self, *args, by=None, dry_run=False, **options):
        from apps.accounts.models import User

        if by:
            creator = User.objects.filter(username=by, is_active=True).first()
        else:
            creator = (User.objects.filter(is_active=True, role_assignments__role__code="sys_admin")
                       .order_by("created_at").first())
        if creator is None:
            raise CommandError("لا يوجد مدير نظام نشط — حدده بـ --by <username>.")

        existing = {(w.name, tuple(sorted(w.filer_roles or []))) for w in ApprovalWorkflow.objects.filter(signable=True)}
        added = skipped = 0
        with transaction.atomic():
            for name, path, filers in TYPES:
                if (name, tuple(sorted(filers))) in existing:
                    skipped += 1
                    continue
                added += 1
                self.stdout.write(f"+ {name}: {' ← '.join(path)}")
                if dry_run:
                    continue
                w = ApprovalWorkflow.objects.create(
                    name=name, signable=True, filer_roles=list(filers), created_by=creator,
                )
                for i, code in enumerate(path, start=1):
                    ApprovalStep.objects.create(workflow=w, step_order=i, step_type="any",
                                                approver_selectors=[SELECTORS[code]])
        verb = "would add" if dry_run else "added"
        self.stdout.write(self.style.SUCCESS(f"{verb} {added}, already there {skipped}"))
