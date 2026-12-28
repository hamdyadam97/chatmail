"""Trial meetings for «متابعة الفروع» — the local trial only, after seed_branch_demo.

This month's daily meetings of the three trial branches, day by day, through
the real services (start, check-in with the code, reports, follow-ups, close,
sweep), so every status shows: تم، ناقص، إثبات ضعيف، لم يُعقد، معفى، عن بُعد —
with the warnings, the weekly reports (submitted, late, not submitted), and
trainers, class visits and marketers for جدة and الدمام.

Today is left empty, and the meeting window then becomes the whole day, so
the trial user can start today's meeting and write the minutes at any time.

Nobody is notified. Copies the sqlite file first («…before-meetings.sqlite3»).
Runs once: does nothing when any meeting is already recorded. Refuses to run
with DEBUG off or on anything but a sqlite file — never on the server.
"""
import random
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction

from apps.accounts.models import User
from apps.authorization.models import Role, UserRoleAssignment
from apps.branch_meetings import class_visits, marketers, services as s, weekly
from apps.branch_meetings.models import BranchMeeting, BranchSite, ClassVisit, Marketer, MeetingLeave, Trainer
from apps.org.models import Branch, EmployeeMembership

# Per branch, the working days of the month in order (repeats when it ends).
# H تم · R عن بُعد وتم · A غياب رئيس قسم · O لم يُقفل المحضر · W إثبات ضعيف · M لم يُعقد · L إجازة المدير
PLAN = {
    "JED": "HHHHAHHHHRHHHWHHHHHHAHHHHHH",
    "RYD": "HHAHHMHHOHRHAHHHMHWHHAHHHHH",
    "DMM": "HMAWHMHLAHOMHWHAMHAHMHAWHHH",
}
MANAGERS = {"RYD": "manager", "JED": "manager2", "DMM": "manager3"}
HEADS = {  # department: (first, last) — demo employees who cannot sign in
    "JED": {"finance": ("سارة", "الحازمي"), "training": ("خالد", "الجهني"), "marketing": ("أمل", "باوزير"), "admin": ("نايف", "الثقفي")},
    "DMM": {"finance": ("هدى", "الخالدي"), "training": ("سعود", "الهاجري"), "marketing": ("مشعل", "الدوسري"), "admin": ("عهود", "المري")},
}
TITLES = {"finance": "رئيس القسم المالي", "training": "رئيس قسم التدريب", "marketing": "رئيس قسم التسويق", "admin": "رئيس القبول والتسجيل"}
TRAINERS = {"JED": ["أ. رائد الزبيدي", "أ. منال السلمي", "أ. فارس المالكي"], "DMM": ["أ. جواهر العجمي", "أ. ناصر القحطاني", "أ. ليلى الغانم"]}
MARKETERS = {"JED": ["عمر الحربي", "شهد الزهراني"], "DMM": ["راكان السبيعي", "غادة العمري"]}
NUMBERS = {"الإيرادات": (4000, 16000, 100), "إيرادات التسجيل": (2000, 9000, 100), "المصروفات": (500, 4000, 50),
           "أعداد المسجلين من المسوقين": (0, 6, 1), "أعداد المسجلين من المعهد": (1, 7, 1),
           "أعداد الطلبة المحالين للتدريب": (1, 8, 1), "عدد الزيارات الصباحية": (1, 5, 1), "عدد المسجلين": (0, 6, 1)}
TEXTS = {
    "ملاحظات مالية": ["متابعة 4 طلاب متأخرين في السداد.", "تم إيداع متحصلات أمس في البنك."],
    "أعداد الحضور (في كل تخصص وكل ربع)": ["حاسب 22، موارد بشرية 18، إدارة مكتبية 15.", "حاسب 20، موارد بشرية 19، إدارة مكتبية 14."],
    "أعداد الغياب (في كل تخصص وكل ربع)": ["حاسب 3، موارد بشرية 2.", "حاسب 4، إدارة مكتبية 1."],
    "شكاوى الطلاب وحلولها": ["شكوى من تكييف قاعة 3، وتم إبلاغ الصيانة."],
    "ملاحظات على المدربين والعملية التدريبية": ["التزام جيد، ومدرب واحد تأخر 10 دقائق."],
    "نتائج الزيارات": ["زيارة مدرستين وشركة، واتفاق مبدئي على عرض تدريبي.", "زيارة جهة حكومية وتسليم ملف البرامج."],
    "التسويق عبر وسائل التواصل الاجتماعي": ["نشر إعلانين والرد على 12 استفسار."],
    "التسويق الميداني": ["توزيع مطويات في مجمع تجاري."],
    "المراجعون والشكاوى": ["7 مراجعين، ولا شكاوى مفتوحة."],
    "المعوقات": ["تأخر الرد من جهة خارجية.", "نقص في مطبوعات التسجيل."],
}
DECISIONS = ["تخصيص ساعة يوميًا لمتابعة المتأخرين في السداد.", "رفع تقارير الأقسام قبل الاجتماع بربع ساعة.",
             "زيادة الزيارات الصباحية إلى أربع زيارات يوميًا.", "مراجعة عقود الطلاب الناقصة قبل نهاية الأسبوع."]
ACTIONS = [("finance", "التواصل مع الطلاب المتأخرين في السداد"), ("training", "استكمال تقارير المدربين الناقصة"),
           ("marketing", "زيارة ثلاث مدارس وتسليم العروض"), ("admin", "استكمال توقيع عقود الطلاب الجدد"),
           ("training", "متابعة الطلاب كثيري الغياب"), ("marketing", "تجهيز إعلان الدورات القادمة")]
NOTES = ["أسبوع مستقر، وتحسّن في التحصيل. المتابعة مستمرة على الطلاب المتأخرين.",
         "تأخرت بعض تقارير التدريب، وتم التنبيه على رئيس القسم."]


class Command(BaseCommand):
    help = "This month's trial meetings, weekly reports, trainers and marketers. DEBUG and sqlite only; runs once."

    def handle(self, *args, **options):
        db = settings.DATABASES["default"]
        if not settings.DEBUG or connection.vendor != "sqlite":
            raise CommandError("Trial data only: needs DEBUG and a sqlite database.")
        if not User.objects.filter(username="executive").exists():
            raise CommandError("Run seed_branch_demo first.")
        if BranchMeeting.objects.exists():
            self.stdout.write("Meetings are already recorded: nothing changed.")
            return
        backup = self._backup(str(db["NAME"]))
        quiet = lambda *a, **k: None  # noqa: E731 — trial data tells nobody
        with mock.patch.object(s, "notify", quiet), mock.patch.object(weekly, "notify", quiet), transaction.atomic():
            self._seed()
        by = {k: BranchMeeting.objects.filter(status=k).count() for k, _ in BranchMeeting.STATUSES}
        self.stdout.write(self.style.SUCCESS(f"Meetings ready: {by}"))
        if backup:
            self.stdout.write(f"Copy of the database before this: {backup}")

    def _backup(self, name):
        src = Path(name)
        if not src.is_file():  # an in-memory test database
            return None
        dst = src.with_name(f"{src.stem}.before-meetings.sqlite3")
        a, b = sqlite3.connect(src), sqlite3.connect(dst)
        try:
            a.backup(b)
        finally:
            a.close()
            b.close()
        return dst

    def _seed(self):
        self.now = s._now()
        self.today = s.local_today(self.now)
        self.first = s.month_start(self.today)
        self.executive = User.objects.get(username="executive")
        self.branches = {code: Branch.objects.select_related("institute").get(institute__code="AHL", code=code) for code in PLAN}
        self.managers = {code: User.objects.get(username=name) for code, name in MANAGERS.items()}
        BranchSite.objects.filter(branch__in=self.branches.values()).update(enabled_since=self.first)
        self._heads()

        cfg = s.config()
        # Up to yesterday: today stays open for the trial user to try live.
        days = [self.first + timedelta(days=i) for i in range((self.today - self.first).days)]
        days = [d for d in days if s.is_working_day(d, cfg) and s.window(d, cfg)["close"] <= self.now]
        for n, day in enumerate(days):
            for code, plan in PLAN.items():
                kind = plan[n % len(plan)]
                if kind == "L":
                    MeetingLeave.objects.create(user=self.managers[code], start=day, end=day, created_by=self.executive)
                elif kind != "M":
                    self._meeting(code, day, kind, n)
            s.sweep(now=s.at_minutes(day, cfg.window_end + 1))  # «لم يُعقد» and «معفى»
            s.sweep(now=s.window(day, cfg)["close"])            # the minutes left open
        self._weekly()
        self._classes_and_marketers()
        # The whole day is the meeting window in the trial (00:00–23:58), so it can be tried any time.
        cfg.window_start, cfg.window_end, cfg.close_grace = 0, 1438, 1
        cfg.save(update_fields=["window_start", "window_end", "close_grace", "updated_at"])

    def _heads(self):
        role = Role.objects.get(code="employee")
        heads = {}
        for code, rows in HEADS.items():
            branch = self.branches[code]
            heads[str(branch.id)] = {}
            for dept, (first, last) in rows.items():
                u, created = User.objects.get_or_create(username=f"demo_{code.lower()}_{dept}", defaults={
                    "first_name": first, "last_name": last, "full_name": f"{first} {last}", "is_active": True,
                    "must_change_password": False})
                if created:
                    u.set_unusable_password()
                    u.save(update_fields=["password"])
                    EmployeeMembership.objects.create(user=u, institute=branch.institute, branch=branch, is_primary=True,
                                                      job_title=TITLES[dept], started_on=date(2024, 1, 1))
                    UserRoleAssignment.objects.get_or_create(user=u, role=role, institute=branch.institute)
                heads[str(branch.id)][dept] = str(u.id)
        s.save_settings(User.objects.get(username="admin"), heads=heads)  # assigning: the system admin only

    def _value(self, rng, field):
        if field.kind == "number":
            lo, hi, step = NUMBERS.get(field.label, (1, 10, 1))
            return str(rng.randrange(lo, hi + 1, step))
        if field.kind == "yesno":
            return "yes" if rng.random() < 0.85 else "no"
        chance = 0.2 if field.label == "المعوقات" else 0.5
        return rng.choice(TEXTS[field.label]) if field.label in TEXTS and rng.random() < chance else ""

    def _meeting(self, code, day, kind, n):
        rng = random.Random(f"{code}-{day}")
        branch, manager = self.branches[code], self.managers[code]
        site = s.site_of(branch)
        here = {"latitude": site.latitude, "longitude": site.longitude, "accuracy": 10}
        at = lambda minute: s.at_minutes(day, 9 * 60 + minute)  # noqa: E731
        where = {"mode": "remote", "reason": "visit"} if kind == "R" else {"mode": "in_branch", "location": here, "from_app": True}
        meeting = s.start(manager, branch_id=branch.id, now=at(5), **where)
        heads = {uid: depts for uid, depts in s.heads_of(branch).items() if uid != str(manager.id)}
        users = sorted(User.objects.filter(id__in=list(heads)), key=lambda u: heads[str(u.id)])
        if kind == "A":
            users.pop(rng.choice([1, 1, 2]))  # mostly the same department, so its warning shows
        fields = s.active_fields(branch)
        for i, user in enumerate(users):
            mode = {"mode": "in_branch", "location": here}
            if kind == "W" and i > 0:
                mode = {"mode": "remote", "reason": "work_task"}
            s.check_in(user, meeting, code=s.current_code(meeting, at(8))[0], from_app=True, now=at(8), **mode)
            for dept in heads[str(user.id)]:
                if rng.random() < 0.08:
                    continue  # a report not written that day
                s.write_item(user, meeting, dept, now=at(15), values={str(f.id): self._value(rng, f) for f in fields.get(dept, [])})
                if rng.random() < 0.85:
                    s.approve_item(manager, meeting, dept, now=at(30), note="استكمال النواقص قبل نهاية اليوم." if rng.random() < 0.15 else "")
        if n % 2 == 0:
            s.write_decisions(manager, meeting, DECISIONS[(n // 2) % len(DECISIONS)], now=at(35))
        if n % 2 == 0 or code == "RYD":
            dept, text = ACTIONS[n % len(ACTIONS)]
            action = weekly.add_action(manager, meeting, text=text, department=dept, now=at(36))
            done_at = at(0) + timedelta(days=rng.choice([1, 2, 3]), hours=4)
            if rng.random() < {"JED": 0.95, "RYD": 0.8, "DMM": 0.5}[code] and done_at < self.now:
                weekly.settle_action(manager, action.id, status="done", now=done_at)
        for user in users:
            s.confirm(user, meeting, now=at(45))
        if kind != "O":
            s.close(manager, meeting, now=at(50))

    def _weekly(self):
        """جدة على الميعاد، الرياض كذلك والأسبوع الحالي لسه، الدمام مرة متأخر ومرة لم يُسلّم."""
        start, k = weekly.week_of(self.first), 0
        while start <= self.today:
            for code, branch in self.branches.items():
                if not BranchMeeting.objects.filter(branch=branch, date__gte=start, date__lt=start + timedelta(days=7)).exists():
                    continue
                manager = self.managers[code]
                if not weekly.can_view(manager, branch, start):
                    continue
                report = weekly.get_report(manager, branch_id=branch.id, week=start)
                when = s.at_minutes(weekly.submit_from(start), 14 * 60)
                if code == "DMM":
                    when = s.at_minutes(weekly.deadline(start) + timedelta(days=2), 11 * 60) if k % 2 else None
                if when is None or when > self.now or (code == "RYD" and start == weekly.week_of(self.today)):
                    continue
                weekly.save_notes(manager, report, NOTES[k % len(NOTES)])
                weekly.submit(manager, report, now=when)
            start, k = start + timedelta(days=7), k + 1

    def _classes_and_marketers(self):
        items = class_visits.rubric()
        keys = [m["key"] for m in marketers.metrics()]
        for code in ("JED", "DMM"):
            branch, manager, rng = self.branches[code], self.managers[code], random.Random(f"{code}-people")
            if not Trainer.objects.filter(branch=branch).exists():
                people = [class_visits.add_trainer(manager, branch, name) for name in TRAINERS[code]]
                worked = list(BranchMeeting.objects.filter(branch=branch, date__gte=self.first, status__in=weekly.DONE_STATUSES)
                              .order_by("date").values_list("date", flat=True))
                count = min(len(worked), len(people) * 2 if code == "JED" else 3)
                if not class_visits.month_locked(branch, self.today) and not ClassVisit.objects.filter(branch=branch).exists():
                    for i, day in enumerate(sorted(rng.sample(worked, count))):
                        class_visits.record(manager, branch, trainer_id=people[i % len(people)].id, day=day.isoformat(),
                                            scores={x["key"]: rng.randint(3 if code == "JED" else 2, 5) for x in items},
                                            course=rng.choice(["دبلوم الحاسب", "دبلوم الموارد البشرية"]), present=rng.randint(10, 24))
            if not Marketer.objects.filter(branch=branch).exists():
                for name in MARKETERS[code]:
                    m = marketers.add_marketer(manager, branch, name)
                    target = {k: 48000 if k == "revenue" else rng.choice([40, 60, 80, 120]) for k in keys}
                    marketers.save_targets(manager, m.id, f"{self.first:%Y-%m}", target)
                    for week in marketers.open_weeks():
                        low = 0.75 if code == "JED" else 0.4
                        marketers.save_week(manager, m.id, week.isoformat(),
                                            {k: round(v / 4 * rng.uniform(low, low + 0.4)) for k, v in target.items()})
