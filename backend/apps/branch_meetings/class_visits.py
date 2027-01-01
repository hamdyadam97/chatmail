"""«زيارات الفصول» (user decisions 2026-12-23, see models.Trainer / ClassVisit).

* Trainers are names only, kept per branch by its manager or training head.
* The manager or the training head visits a class and scores each item of the
  form (1–5); the visit's score is the total out of the maximum, in percent.
  The course, the students present and notes are optional. All of it is sealed.
* Each trainer needs `WkaConfig.class_target` visits a month (2 by default). The
  page suggests one trainer a day — the least visited so far, the tie broken by a
  daily shuffle — but any trainer may be visited («على ما تثق فيها»).
* The month's progress (visits counted up to the target, over trainers × target)
  is a line of WKA's training section; a branch without trainers leaves it out.
* Only the current month is written, and not once the month's WKA is signed.
  The executive director edits the form's items and the target.

Who reads: the branch's manager, training head and regional managers, the
executives, the executive's office and the system administrators — the same
people who open the branch's WKA, plus its training head.
"""
import hashlib
from datetime import date

from django.db import transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log

from . import services as s
from . import wka as w
from .models import ClassVisit, Trainer, WkaMonth

MAX = 5
MAX_NAME = 80
MAX_COURSE = 120
MAX_NOTES = 3000
MAX_ITEMS = 12
DEFAULT_RUBRIC = [
    {"key": "prep", "label": "التحضير وخطة المحاضرة"},
    {"key": "clarity", "label": "وضوح الشرح وتوصيل المعلومة"},
    {"key": "engage", "label": "إدارة القاعة وتفاعل الطلاب"},
    {"key": "time", "label": "الالتزام بالمواعيد ومدة المحاضرة"},
    {"key": "practice", "label": "التطبيق العملي واستخدام الوسائل"},
]
ROLES = {"manager": "مدير الفرع", "head": "رئيس قسم التدريب", "regional": "المدير الإقليمي",
         "executive": "المدير التنفيذي", "office": "مكتب المدير التنفيذي", "admin": "مدير النظام"}


# --- who ---------------------------------------------------------------------------------------------

def role_of(user, branch) -> str | None:
    if str(branch.id) in s.managed_branch_ids(user):
        return "manager"
    if "training" in s.headed_departments(user, branch):
        return "head"
    return w.opener_role(user, branch)


def can_write(user, branch) -> bool:
    return role_of(user, branch) in ("manager", "head")


def branches_for(user) -> list:
    out = []
    for site in s.enabled_sites().select_related("branch", "branch__institute").order_by(
            "branch__institute__name", "branch__name"):
        if role_of(user, site.branch) is not None:
            out.append(site.branch)
    return out


def get_branch(user, branch_id):
    for b in branches_for(user):
        if str(b.id) == str(branch_id):
            return b
    raise PermissionDenied("ليس لك متابعة زيارات الفصول في هذا الفرع.")


# --- the form ----------------------------------------------------------------------------------------

def rubric(cfg=None) -> list[dict]:
    cfg = cfg or w.config()
    items = [i for i in (cfg.class_rubric or []) if isinstance(i, dict) and i.get("key") and i.get("label")]
    return items or [dict(i) for i in DEFAULT_RUBRIC]


def target(cfg=None) -> int:
    return max(1, (cfg or w.config()).class_target or 2)


def save_config(actor, *, items=None, target_=None) -> dict:
    if not w.can_configure(actor):
        raise PermissionDenied("نموذج زيارة الفصل يعدّله المدير التنفيذي.")
    cfg = w.config()
    if items is not None:
        if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
            raise ValidationError({"items": f"من بند واحد إلى {MAX_ITEMS} بندًا."})
        old = {i["key"] for i in rubric(cfg)}
        clean, seen = [], set()
        for n, raw in enumerate(items, 1):
            label = " ".join(str((raw or {}).get("label", "")).split())[:120] if isinstance(raw, dict) else ""
            if not label:
                raise ValidationError({"items": "كل بند لازم له اسم."})
            key = str(raw.get("key") or "")
            if key not in old or key in seen:
                key = f"c{n}"
                while key in seen or key in old:
                    key = f"{key}x"
            seen.add(key)
            clean.append({"key": key, "label": label})
        cfg.class_rubric = clean
    if target_ is not None:
        try:
            t = int(target_)
        except (TypeError, ValueError):
            raise ValidationError({"target": "عدد صحيح."})
        if not 1 <= t <= 10:
            raise ValidationError({"target": "من 1 إلى 10 زيارات في الشهر."})
        cfg.class_target = t
    cfg.save()
    log(actor=actor, action="branch_class_visit_form", target_type="branch_wka_config", target_id=None,
        metadata={"items": len(rubric(cfg)), "target": target(cfg)})
    return {"rubric": rubric(cfg), "target": target(cfg)}


# --- reading -----------------------------------------------------------------------------------------

def name_of(t) -> str:
    return s.open_json(t.name_enc, "branch-trainer-name", t.id, {"name": ""}).get("name", "")


def report_of(v) -> dict:
    data = s.open_json(v.report_enc, "branch-class-visit", v.id, {})
    return data if isinstance(data, dict) else {}


def _bounds(month: date):
    first, nxt = s.month_start(month), s.next_month(month)
    return first, nxt, s.at_minutes(first, 0), s.at_minutes(nxt, 0)


def trainers_in(branch, month: date) -> list[Trainer]:
    """The trainers on the list at some point of the month."""
    _first, _nxt, start, end = _bounds(month)
    return [t for t in Trainer.objects.filter(branch=branch, created_at__lt=end).order_by("created_at")
            if t.removed_at is None or t.removed_at >= start]


def _counts(branch, month: date) -> dict[str, int]:
    first, nxt, _s, _e = _bounds(month)
    out: dict[str, int] = {}
    for tid in ClassVisit.objects.filter(branch=branch, date__gte=first, date__lt=nxt).values_list("trainer_id", flat=True):
        out[str(tid)] = out.get(str(tid), 0) + 1
    return out


def month_progress(branch, month: date, cfg=None) -> tuple[float | None, str]:
    """WKA's line: visits counted up to the target, over trainers × target."""
    trainers = trainers_in(branch, month)
    if not trainers:
        return None, "لا مدربين مسجلين في زيارات الفصول"
    need = target(cfg)
    counts = _counts(branch, month)
    done = sum(min(counts.get(str(t.id), 0), need) for t in trainers)
    required = need * len(trainers)
    return done / required * 100, f"{done} زيارة من {required} مطلوبة ({len(trainers)} مدرب × {need})"


def suggestion(branch, day: date, trainers, counts, need) -> Trainer | None:
    """Today's trainer: the least visited this month, ties broken by a daily shuffle."""
    open_ = [t for t in trainers if t.removed_at is None and counts.get(str(t.id), 0) < need]
    if not open_:
        return None

    def shuffle(t):
        return hashlib.sha256(f"{branch.id}:{day.isoformat()}:{t.id}".encode()).hexdigest()

    return min(open_, key=lambda t: (counts.get(str(t.id), 0), shuffle(t)))


def month_locked(branch, month: date) -> bool:
    wka = WkaMonth.objects.filter(branch=branch, month=s.month_start(month)).first()
    return wka is not None and w.is_locked(wka)


def _writable_month(branch, day: date, now=None) -> None:
    today = s.local_today(now)
    if day > today:
        raise ValidationError({"date": "لا تسجَّل زيارة بتاريخ لم يأتِ بعد."})
    if s.month_start(day) != s.month_start(today):
        raise ValidationError({"date": "تُسجَّل زيارات الشهر الحالي فقط."})
    if month_locked(branch, day):
        raise ValidationError({"date": "تقييم WKA لهذا الشهر اتسلّم بالتعهد — لا تعديل على زياراته."})


def _ref(u):
    return None if u is None else {"id": str(u.id), "full_name": u.shown_name, "username": u.username}


def visit_dict(v, viewer, names, now=None) -> dict:
    r = report_of(v)
    today = s.local_today(now)
    return {
        "id": str(v.id),
        "date": v.date.isoformat(),
        "trainer": {"id": str(v.trainer_id), "name": names.get(str(v.trainer_id), "")},
        "visitor": _ref(v.visitor),
        "scores": r.get("scores", []),
        "score": r.get("score"),
        "course": r.get("course", ""),
        "present": r.get("present"),
        "notes": r.get("notes", ""),
        "can_delete": (str(v.visitor_id) == str(viewer.id) and s.month_start(v.date) == s.month_start(today)
                       and not month_locked(v.branch, v.date)),
    }


def page(user, branch, month: date, now=None) -> dict:
    cfg = w.config()
    month = s.month_start(month)
    need = target(cfg)
    trainers = trainers_in(branch, month)
    names = {str(t.id): name_of(t) for t in trainers}
    for t in Trainer.objects.filter(branch=branch).exclude(id__in=[t.id for t in trainers]):
        names[str(t.id)] = name_of(t)
    first, nxt, _s, _e = _bounds(month)
    visits = list(ClassVisit.objects.filter(branch=branch, date__gte=first, date__lt=nxt)
                  .select_related("visitor", "branch").order_by("-date", "-created_at"))
    counts = _counts(branch, month)
    scored: dict[str, list[float]] = {}
    last: dict[str, str] = {}
    shown = [visit_dict(v, user, names, now) for v in visits]
    for v in shown:
        tid = v["trainer"]["id"]
        if isinstance(v["score"], (int, float)):
            scored.setdefault(tid, []).append(float(v["score"]))
        last.setdefault(tid, v["date"])
    today = s.local_today(now)
    current = month == s.month_start(today)
    pick = suggestion(branch, today, trainers, counts, need) if current else None
    pct, detail = month_progress(branch, month, cfg)
    role = role_of(user, branch)
    locked = month_locked(branch, month)
    return {
        "branch": {"id": str(branch.id), "name": branch.name, "institute": branch.institute.name},
        "month": month.strftime("%Y-%m"),
        "role": role,
        "role_label": ROLES.get(role or "", ""),
        "can_write": can_write(user, branch) and current and not locked,
        "can_edit_trainers": can_write(user, branch),
        "can_configure": w.can_configure(user),
        "locked": locked,
        "rubric": rubric(cfg),
        "max": MAX,
        "target": need,
        "today": today.isoformat(),
        "suggestion": None if pick is None else {"id": str(pick.id), "name": names[str(pick.id)]},
        "progress": {"pct": None if pct is None else round(pct, 1), "detail": detail},
        "trainers": [{
            "id": str(t.id),
            "name": names[str(t.id)],
            "removed": t.removed_at is not None,
            "visits": counts.get(str(t.id), 0),
            "avg": round(sum(scored[str(t.id)]) / len(scored[str(t.id)]), 1) if scored.get(str(t.id)) else None,
            "last": last.get(str(t.id)),
        } for t in trainers],
        "visits": shown,
    }


# --- writing -----------------------------------------------------------------------------------------

def _clean(text, limit) -> str:
    return str(text or "").strip()[:limit]


def add_trainer(user, branch, name: str) -> Trainer:
    if not can_write(user, branch):
        raise PermissionDenied("قائمة المدربين يعدّلها مدير الفرع أو رئيس قسم التدريب.")
    name = " ".join(_clean(name, MAX_NAME).split())
    if len(name) < 2:
        raise ValidationError({"name": "اكتب اسم المدرب."})
    active = [name_of(t) for t in Trainer.objects.filter(branch=branch, removed_at__isnull=True)]
    if name in active:
        raise ValidationError({"name": "المدرب ده موجود في القائمة."})
    if len(active) >= 200:
        raise ValidationError({"name": "القائمة وصلت 200 مدرب."})
    with transaction.atomic():
        t = Trainer(branch=branch, created_by=user, name_enc=b"", created_at=s._now())
        t.name_enc = vault.seal_json({"name": name}, purpose="branch-trainer-name", owner=t.id)
        t.save()
    log(actor=user, action="branch_trainer_added", target_type="branch", target_id=str(branch.id), metadata={})
    return t


def remove_trainer(user, trainer_id, now=None) -> Trainer:
    t = Trainer.objects.select_related("branch").filter(id=trainer_id, removed_at__isnull=True).first()
    if t is None or role_of(user, t.branch) is None:
        raise PermissionDenied("المدرب غير موجود.")
    if not can_write(user, t.branch):
        raise PermissionDenied("قائمة المدربين يعدّلها مدير الفرع أو رئيس قسم التدريب.")
    t.removed_at = now or s._now()
    t.removed_by = user
    t.save(update_fields=["removed_at", "removed_by"])
    log(actor=user, action="branch_trainer_removed", target_type="branch", target_id=str(t.branch_id), metadata={})
    return t


def record(user, branch, *, trainer_id, day, scores, course="", present=None, notes="", now=None) -> ClassVisit:
    if not can_write(user, branch):
        raise PermissionDenied("زيارة الفصل يسجّلها مدير الفرع أو رئيس قسم التدريب.")
    try:
        day = date.fromisoformat(str(day))
    except ValueError:
        raise ValidationError({"date": "تاريخ غير صحيح."})
    _writable_month(branch, day, now)
    trainer = Trainer.objects.filter(id=trainer_id, branch=branch, removed_at__isnull=True).first() if trainer_id else None
    if trainer is None:
        raise ValidationError({"trainer": "اختار مدرب من القائمة."})
    items = rubric()
    if not isinstance(scores, dict):
        raise ValidationError({"scores": "قيّم كل بنود النموذج."})
    out = []
    for i in items:
        raw = scores.get(i["key"])
        try:
            n = int(raw)
        except (TypeError, ValueError):
            raise ValidationError({"scores": f"قيّم «{i['label']}» من 1 إلى {MAX}."})
        if not 1 <= n <= MAX:
            raise ValidationError({"scores": f"قيّم «{i['label']}» من 1 إلى {MAX}."})
        out.append({"key": i["key"], "label": i["label"], "score": n, "max": MAX})
    if present in ("", None):
        present = None
    else:
        try:
            present = int(present)
        except (TypeError, ValueError):
            raise ValidationError({"present": "عدد صحيح."})
        if not 0 <= present <= 1000:
            raise ValidationError({"present": "عدد غير منطقي."})
    score = round(sum(x["score"] for x in out) / (MAX * len(out)) * 100, 1)
    with transaction.atomic():
        v = ClassVisit(branch=branch, trainer=trainer, date=day, visitor=user, report_enc=b"")
        v.report_enc = vault.seal_json({"scores": out, "score": score, "course": _clean(course, MAX_COURSE),
                                        "present": present, "notes": _clean(notes, MAX_NOTES)},
                                       purpose="branch-class-visit", owner=v.id)
        v.save()
    log(actor=user, action="branch_class_visit", target_type="branch", target_id=str(branch.id),
        metadata={"items": len(out), "notes": bool(_clean(notes, MAX_NOTES))})
    return v


def delete_visit(user, visit_id, now=None) -> None:
    v = ClassVisit.objects.select_related("branch").filter(id=visit_id).first()
    if v is None or role_of(user, v.branch) is None:
        raise PermissionDenied("الزيارة غير موجودة.")
    if str(v.visitor_id) != str(user.id):
        raise PermissionDenied("يحذف الزيارة اللي سجّلها بس.")
    _writable_month(v.branch, v.date, now)
    branch_id = str(v.branch_id)
    v.delete()
    log(actor=user, action="branch_class_visit_deleted", target_type="branch", target_id=branch_id, metadata={})
