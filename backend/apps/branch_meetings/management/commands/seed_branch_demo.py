"""Trial data for «متابعة الفروع» — the local trial only (start-trial.ps1).

Three branches of الأهلي (الرياض، جدة، الدمام), each with its manager; the
Riyadh branch with its department heads and a witness; a regional manager of
the three, and an executive director. The daily meeting and WKA are enabled;
last month's and this month's WKA figures are filled through the services,
so «تحليل الأداء» has a month to compare with; Riyadh's figures for this
month are left half done for the tester to finish.

Demo accounts (password <Username>@12345, like seed_demo):
  manager    مدير فرع الرياض          finance    رئيس القسم المالي (الرياض)
  manager2   مدير فرع جدة             training   رئيس قسم التدريب (الرياض)
  manager3   مدير فرع الدمام          marketing  رئيس قسم التسويق (الرياض)
  regional   المدير الإقليمي          office     رئيس القبول والتسجيل (الرياض)
  executive  المدير التنفيذي          ahmed      شاهد الاجتماع (الرياض)

Runs once: a later run does nothing (so it never overwrites what was tried)
unless --force. Refuses to run when DEBUG is off — never on the server.
"""
import io
import random
from datetime import date, datetime, time, timedelta

from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.accounts.models import User
from apps.authorization.models import Role, UserRoleAssignment
from apps.branch_meetings import class_visits, marketers, services as s, visits, wka
from apps.branch_meetings import wka_spec as spec
from apps.branch_meetings.models import ClassVisit, Marketer, SupervisoryVisit, Trainer
from apps.org.models import Branch, EmployeeMembership, Institute

BRANCHES = [
    # code, name, city, (lat, lng), manager username, quality (1 = strong)
    ("RYD", "فرع الرياض", "الرياض", (24.7136, 46.6753), "manager", 0.78),
    ("JED", "فرع جدة", "جدة", (21.5433, 39.1728), "manager2", 0.9),
    ("DMM", "فرع الدمام", "الدمام", (26.4207, 50.0888), "manager3", 0.62),
]
USERS = [
    # username, first, last, job title, branch code
    ("manager2", "ياسر", "الغامدي", "مدير فرع جدة", "JED"),
    ("manager3", "فهد", "الزهراني", "مدير فرع الدمام", "DMM"),
    ("finance", "منى", "السبيعي", "رئيسة القسم المالي", "RYD"),
    ("training", "عبدالله", "المطيري", "رئيس قسم التدريب", "RYD"),
    ("marketing", "ريم", "العنزي", "رئيسة قسم التسويق", "RYD"),
    ("office", "سلطان", "القرني", "رئيس القبول والتسجيل", "RYD"),
    ("regional", "ماجد", "الشمري", "المدير الإقليمي", "RYD"),
    ("executive", "عبدالرحمن", "الراشد", "المدير التنفيذي", "RYD"),
]
TRAINERS = ["أ. سامي الحربي", "أ. هند الشهراني", "أ. وليد العمري", "أ. نوف البقمي"]
MARKETERS = ["تركي الدوسري", "لمى القحطاني", "بدر العتيبي"]


def _password(username: str) -> str:
    return username[:1].upper() + username[1:] + "@12345"


def _figures(rng, quality: float, cfg_lines, partial: bool) -> tuple[dict, dict]:
    """(values, targets) for one month: each line near `quality` of its mark."""
    values, targets, wholes = {}, {}, {}
    for ln in cfg_lines:
        if ln.kind not in spec.INPUT:
            continue
        q = max(0.2, min(1.15, rng.gauss(quality, 0.12)))
        if ln.kind in ("target", "low"):
            base = rng.choice([40, 60, 80, 120, 200]) * (1000 if ln.unit else 1)
            if ln.key.startswith(("div_", "prj_", "reg_", "sup_", "offers")):
                base = rng.choice([4, 6, 8, 10, 15])
            targets[ln.key] = base
            actual = base * (q if ln.kind == "target" else 2 - q)
            values[ln.key] = max(0, round(actual)) if base < 1000 else round(actual, -2)
        elif ln.kind == "std":
            values[ln.key] = max(0, round(ln.std * q))
        elif ln.kind == "score":
            values[ln.key] = max(0, min(ln.std, round(ln.std * q)))
        elif ln.kind == "late":
            values[ln.key] = max(0, round((1 - q) * 10))
        elif ln.kind in ("count", "info"):
            n = rng.randint(20, 120)
            values[ln.key] = n
            wholes[ln.key] = n
        elif ln.kind == "share":
            whole = values.get(ln.of)
            if whole is None:
                whole = values[ln.of] = rng.randint(20, 120)
            values[ln.key] = max(0, min(whole, round(whole * min(q, 1))))
    if partial:  # Riyadh, this month: the finance section only — the rest is for the tester
        keep = {ln.key for ln in cfg_lines if ln.key.startswith(("rev_", "net", "expenses", "salaries", "coll_",
                                                                   "close_", "emp_", "prog_"))}
        values = {k: v for k, v in values.items() if k in keep}
    return values, targets


class Command(BaseCommand):
    help = "Trial data for «متابعة الفروع» (branches, all roles, two months of WKA). DEBUG only."

    def add_arguments(self, parser):
        parser.add_argument("--force", action="store_true", help="Fill the figures again even if seeded.")

    def handle(self, *args, force=False, **options):
        if not settings.DEBUG:
            raise CommandError("Trial data only: refuses to run with DEBUG off.")
        if User.objects.filter(username="executive").exists() and not force:
            self.stdout.write("branch demo already seeded (use --force to fill the figures again).")
            return
        call_command("seed_demo", stdout=io.StringIO())
        institute = Institute.objects.get(code="AHL")
        branches = {}
        for code, name, city, _site, _mgr, _q in BRANCHES:
            branches[code], _ = Branch.objects.get_or_create(institute=institute, code=code,
                                                             defaults={"name": name, "city": city})
        users = {u.username: u for u in User.objects.filter(username__in=["manager", "ahmed", "admin"])}
        employee = Role.objects.get(code="employee")
        for username, first, last, title, code in USERS:
            u, created = User.objects.get_or_create(username=username, defaults={
                "first_name": first, "last_name": last, "full_name": f"{first} {last}",
                "is_active": True, "must_change_password": False})
            if created:
                u.set_password(_password(username))
                u.save(update_fields=["password"])
            if not u.memberships.filter(is_primary=True).exists():
                EmployeeMembership.objects.create(user=u, institute=institute, branch=branches[code], job_title=title,
                                                  is_primary=True, started_on=date(2024, 1, 1))
            UserRoleAssignment.objects.get_or_create(user=u, role=employee, institute=institute)
            users[username] = u

        def grant(username, role, branch=None):
            UserRoleAssignment.objects.get_or_create(user=users[username], role=Role.objects.get(code=role),
                                                     institute=institute if branch else None, branch=branch)

        for code, _n, _c, _site, mgr, _q in BRANCHES:
            grant(mgr, "branch_manager", branches[code])
            grant("regional", "regional_manager", branches[code])
        grant("executive", "executive")

        admin = users["admin"]
        ryd = branches["RYD"]
        s.save_settings(
            admin,
            sites={str(branches[c].id): {"enabled": True, "latitude": site[0], "longitude": site[1]}
                   for c, _n, _city, site, _m, _q in BRANCHES},
            heads={str(ryd.id): {"finance": str(users["finance"].id), "training": str(users["training"].id),
                                 "marketing": str(users["marketing"].id), "admin": str(users["office"].id)}},
            witnesses={str(ryd.id): [str(users["ahmed"].id)]},
        )

        today = s.local_today()
        this = s.month_start(today)
        last = s.month_start(this - timedelta(days=1))
        info, final = wka.model()
        lines = spec.lines(info, final)
        ex = users["executive"]
        for code, _n, _c, _site, mgr, quality in BRANCHES:
            branch = branches[code]
            for month, q, partial in ((last, quality - 0.06, False), (this, quality, code == "RYD")):
                rng = random.Random(f"{code}-{month:%Y-%m}")
                values, targets = _figures(rng, q, lines, partial)
                w = wka.get_month(ex, branch_id=branch.id, month=month)
                if wka.is_locked(w) or not wka.is_editable(w):
                    continue
                wka.save_targets(ex, w, targets)
                wka.save_values(users[mgr], w, values)
            # A supervisory visit last month for two of them (so «من غير زيارة» shows for the third).
            if code != "DMM":
                w = wka.get_month(ex, branch_id=branch.id, month=last)
                if not SupervisoryVisit.objects.filter(wka=w).exists() and wka.is_editable(w) and not wka.is_locked(w):
                    at = timezone.make_aware(datetime.combine(last + timedelta(days=14), time(11, 0)),
                                             timezone.get_current_timezone())
                    v = visits.schedule(ex, w, at=at, mode="in_person")
                    visits.record(ex, v, minutes="زيارة إشرافية تجريبية: مراجعة الفصول والسجلات والخزينة.",
                                  score=88 if code == "JED" else 80)

        # Riyadh: trainers and class visits by the training head; marketers and their figures.
        trainer = users["training"]
        if not Trainer.objects.filter(branch=ryd).exists():
            for name in TRAINERS:
                class_visits.add_trainer(trainer, ryd, name)
        if not ClassVisit.objects.filter(branch=ryd).exists():
            items = class_visits.rubric()
            rng = random.Random("RYD-classes")
            for i, t in enumerate(Trainer.objects.filter(branch=ryd, removed_at__isnull=True).order_by("created_at")[:3]):
                day = max(this, today - timedelta(days=3 + i * 4))
                class_visits.record(trainer, ryd, trainer_id=t.id, day=day.isoformat(),
                                    scores={x["key"]: rng.randint(3, 5) for x in items},
                                    course="دبلوم الحاسب", present=rng.randint(12, 25))
        mkt = users["marketing"]
        if not Marketer.objects.filter(branch=ryd).exists():
            for name in MARKETERS:
                marketers.add_marketer(mkt, ryd, name)
        keys = [m["key"] for m in marketers.metrics()]
        rng = random.Random("RYD-marketers")
        for m in Marketer.objects.filter(branch=ryd, removed_at__isnull=True):
            target = {k: (60000 if k == "revenue" else rng.choice([40, 60, 120, 200])) for k in keys}
            marketers.save_targets(users["manager"], m.id, f"{this:%Y-%m}", target)
            for week in marketers.open_weeks():
                if s.month_start(week) == this or s.month_start(week + timedelta(days=6)) == this:
                    marketers.save_week(mkt, m.id, week.isoformat(),
                                        {k: round(v / 4 * rng.uniform(0.5, 1.1)) for k, v in target.items()})
        self.stdout.write(self.style.SUCCESS(
            "Branch demo ready: manager, manager2, manager3, finance, training, marketing, office, regional, "
            "executive (password <Username>@12345)."))
