"""«أرقام المسوقين» (2026-12-23, «كمل»; the figures proposed then, editable by the
executive director — see models.Marketer / MarketerWeek / MarketerTarget).

* Marketers are names only, kept per branch by its manager or marketing head.
* Each week (Saturday start) the manager or the marketing head enters each
  marketer's figures: calls, prospects, offers made, registered from the offers,
  outside visits, revenue collected. The current week and the one before are
  open; not once the month's WKA is signed.
* The branch manager sets each marketer's monthly targets (the executive may
  too); a week expects a quarter. A marketer's week score = the mean over the
  targeted figures of actual ÷ expected (up to 100); the month's = the weeks
  that start in it against the full target.
* A figure whose key is a WKA line (العروض المقدمة، المسجلون من العروض) shows the
  marketers' total of the month beside that line — a hint, the manager still
  enters WKA.

Who reads: the branch's manager, marketing head and regional managers, the
executives, the office and the system administrators. All figures and names are
sealed; the audit holds counts.
"""
from datetime import date, timedelta

from django.db import transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log

from . import services as s
from . import wka as w
from .models import Marketer, MarketerTarget, MarketerWeek, WkaMonth
from .weekly import week_of

MAX_NAME = 80
MAX_ITEMS = 12
MAX_VALUE = 1_000_000_000
DEFAULT_METRICS = [
    {"key": "calls", "label": "المكالمات"},
    {"key": "leads", "label": "العملاء المحتملين"},
    {"key": "offers", "label": "العروض المقدمة"},
    {"key": "offers_reg", "label": "المسجلون من العروض"},
    {"key": "visits", "label": "الزيارات الخارجية"},
    {"key": "revenue", "label": "الإيراد المحصّل"},
]
ROLES = {"manager": "مدير الفرع", "head": "رئيس قسم التسويق", "regional": "المدير الإقليمي",
         "executive": "المدير التنفيذي", "office": "مكتب المدير التنفيذي", "admin": "مدير النظام"}


# --- who ---------------------------------------------------------------------------------------------

def role_of(user, branch) -> str | None:
    if str(branch.id) in s.managed_branch_ids(user):
        return "manager"
    if "marketing" in s.headed_departments(user, branch):
        return "head"
    return w.opener_role(user, branch)


def can_write(user, branch) -> bool:
    return role_of(user, branch) in ("manager", "head")


def can_target(user, branch) -> bool:
    return role_of(user, branch) == "manager" or s.is_executive(user)


def branches_for(user) -> list:
    return [site.branch for site in s.enabled_sites().select_related("branch", "branch__institute")
            .order_by("branch__institute__name", "branch__name") if role_of(user, site.branch) is not None]


def get_branch(user, branch_id):
    for b in branches_for(user):
        if str(b.id) == str(branch_id):
            return b
    raise PermissionDenied("ليس لك متابعة أرقام المسوقين في هذا الفرع.")


# --- the figures -------------------------------------------------------------------------------------

def metrics(cfg=None) -> list[dict]:
    cfg = cfg or w.config()
    items = [i for i in (cfg.marketer_metrics or []) if isinstance(i, dict) and i.get("key") and i.get("label")]
    return items or [dict(i) for i in DEFAULT_METRICS]


def save_config(actor, *, items) -> list[dict]:
    if not w.can_configure(actor):
        raise PermissionDenied("أرقام المسوقين يحددها المدير التنفيذي.")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise ValidationError({"items": f"من رقم واحد إلى {MAX_ITEMS} رقمًا."})
    cfg = w.config()
    old = {i["key"] for i in metrics(cfg)}
    clean, seen = [], set()
    for n, raw in enumerate(items, 1):
        label = " ".join(str((raw or {}).get("label", "")).split())[:120] if isinstance(raw, dict) else ""
        if not label:
            raise ValidationError({"items": "كل رقم لازم له اسم."})
        key = str(raw.get("key") or "")
        if key not in old or key in seen:
            key = f"m{n}"
            while key in seen or key in old:
                key = f"{key}x"
        seen.add(key)
        clean.append({"key": key, "label": label})
    cfg.marketer_metrics = clean
    cfg.save()
    log(actor=actor, action="branch_marketer_metrics", target_type="branch_wka_config", target_id=None,
        metadata={"items": len(clean)})
    return clean


def name_of(m) -> str:
    return s.open_json(m.name_enc, "branch-marketer-name", m.id, {"name": ""}).get("name", "")


def _values(row) -> dict:
    data = s.open_json(row.values_enc, "branch-marketer-week", row.id, {}) if row else {}
    return data if isinstance(data, dict) else {}


def _targets(row) -> dict:
    data = s.open_json(row.targets_enc, "branch-marketer-target", row.id, {}) if row else {}
    return data if isinstance(data, dict) else {}


def marketers_in(branch, start: date, end: date) -> list[Marketer]:
    start_at, end_at = s.at_minutes(start, 0), s.at_minutes(end, 0)
    return [m for m in Marketer.objects.filter(branch=branch, created_at__lt=end_at).order_by("created_at")
            if m.removed_at is None or m.removed_at >= start_at]


def _score(actual: dict, target: dict, keys, share: float) -> float | None:
    parts = []
    for k in keys:
        t = target.get(k)
        if isinstance(t, (int, float)) and t > 0:
            a = actual.get(k)
            parts.append(min((a if isinstance(a, (int, float)) else 0) / (t * share), 1) * 100)
    return round(sum(parts) / len(parts), 1) if parts else None


def _month_weeks(month: date) -> list[date]:
    first, nxt = s.month_start(month), s.next_month(month)
    start = week_of(first)
    start = start if start >= first else start + timedelta(days=7)
    out = []
    while start < nxt:
        out.append(start)
        start += timedelta(days=7)
    return out


def _sum(rows: list[dict], keys) -> dict:
    out = {}
    for k in keys:
        vals = [r.get(k) for r in rows if isinstance(r.get(k), (int, float))]
        out[k] = round(sum(vals), 2) if vals else None
    return out


def month_totals(branch, month: date) -> dict:
    """{metric: the marketers' total over the weeks that start in the month}."""
    keys = [m["key"] for m in metrics()]
    weeks = _month_weeks(month)
    rows = [_values(r) for r in MarketerWeek.objects.filter(marketer__branch=branch, week_start__in=weeks)]
    return {k: v for k, v in _sum(rows, keys).items() if v is not None}


def locked(branch, day: date) -> bool:
    wka = WkaMonth.objects.filter(branch=branch, month=s.month_start(day)).first()
    return wka is not None and w.is_locked(wka)


def open_weeks(now=None) -> list[date]:
    this = week_of(s.local_today(now))
    return [this, this - timedelta(days=7)]


def page(user, branch, week: date, now=None) -> dict:
    cfg = w.config()
    items = metrics(cfg)
    keys = [i["key"] for i in items]
    start = week_of(week)
    month = s.month_start(start)
    weeks = _month_weeks(month)
    # Up to the end of the week too: the month's last week runs into the next month.
    people = marketers_in(branch, min(weeks[0], start) if weeks else start,
                          max(s.next_month(month), start + timedelta(days=7)))
    ids = [m.id for m in people]
    week_rows = {(r.marketer_id, r.week_start): r for r in MarketerWeek.objects.filter(
        marketer_id__in=ids, week_start__in=set(weeks) | {start})}
    targets = {r.marketer_id: _targets(r) for r in MarketerTarget.objects.filter(marketer_id__in=ids, month=month)}
    role = role_of(user, branch)
    writable = can_write(user, branch) and start in open_weeks(now) and not locked(branch, start)
    rows = []
    for m in people:
        mine = _values(week_rows.get((m.id, start)))
        month_rows = [_values(week_rows.get((m.id, wk))) for wk in weeks]
        month_sum = _sum(month_rows, keys)
        target = targets.get(m.id, {})
        rows.append({
            "id": str(m.id),
            "name": name_of(m),
            "removed": m.removed_at is not None,
            "week": {k: mine.get(k) for k in keys},
            "month": month_sum,
            "target": {k: target.get(k) for k in keys},
            "week_score": _score(mine, target, keys, 0.25),
            "month_score": _score(month_sum, target, keys, 1.0),
        })
    wka_keys = {n.key for n in w.spec.walk(w.model(cfg)[1])}
    return {
        "branch": {"id": str(branch.id), "name": branch.name, "institute": branch.institute.name},
        "week_start": start.isoformat(),
        "week_end": (start + timedelta(days=6)).isoformat(),
        "month": month.strftime("%Y-%m"),
        "weeks_in_month": len(weeks),
        "role": role,
        "role_label": ROLES.get(role or "", ""),
        "can_write": writable,
        "can_edit_marketers": can_write(user, branch),
        "can_target": can_target(user, branch) and not locked(branch, month),
        "can_configure": w.can_configure(user),
        "locked": locked(branch, start),
        "metrics": [{**i, "wka": i["key"] in wka_keys} for i in items],
        "marketers": rows,
        "totals": {"week": _sum([r["week"] for r in rows], keys), "month": _sum([r["month"] for r in rows], keys)},
    }


# --- writing -----------------------------------------------------------------------------------------

def _number(raw, label):
    if raw in (None, ""):
        return None
    try:
        n = float(str(raw).replace(",", ""))
    except ValueError:
        raise ValidationError({"values": f"«{label}» رقم."})
    if n < 0 or n > MAX_VALUE:
        raise ValidationError({"values": f"«{label}» رقم غير منطقي."})
    return int(n) if n == int(n) else round(n, 2)


def _clean_figures(values) -> dict:
    if not isinstance(values, dict):
        raise ValidationError({"values": "قيم غير صالحة."})
    out = {}
    for i in metrics():
        n = _number(values.get(i["key"]), i["label"])
        if n is not None:
            out[i["key"]] = n
    return out


def _marketer(user, marketer_id) -> Marketer:
    m = Marketer.objects.select_related("branch", "branch__institute").filter(id=marketer_id).first() if marketer_id else None
    if m is None or role_of(user, m.branch) is None:
        raise PermissionDenied("المسوّق غير موجود.")
    return m


def add_marketer(user, branch, name: str) -> Marketer:
    if not can_write(user, branch):
        raise PermissionDenied("قائمة المسوقين يعدّلها مدير الفرع أو رئيس قسم التسويق.")
    name = " ".join(str(name or "").strip()[:MAX_NAME].split())
    if len(name) < 2:
        raise ValidationError({"name": "اكتب اسم المسوّق."})
    active = [name_of(m) for m in Marketer.objects.filter(branch=branch, removed_at__isnull=True)]
    if name in active:
        raise ValidationError({"name": "المسوّق ده موجود في القائمة."})
    if len(active) >= 100:
        raise ValidationError({"name": "القائمة وصلت 100 مسوّق."})
    with transaction.atomic():
        m = Marketer(branch=branch, created_by=user, name_enc=b"", created_at=s._now())
        m.name_enc = vault.seal_json({"name": name}, purpose="branch-marketer-name", owner=m.id)
        m.save()
    log(actor=user, action="branch_marketer_added", target_type="branch", target_id=str(branch.id), metadata={})
    return m


def remove_marketer(user, marketer_id, now=None) -> Marketer:
    m = _marketer(user, marketer_id)
    if not can_write(user, m.branch):
        raise PermissionDenied("قائمة المسوقين يعدّلها مدير الفرع أو رئيس قسم التسويق.")
    if m.removed_at is None:
        m.removed_at = now or s._now()
        m.removed_by = user
        m.save(update_fields=["removed_at", "removed_by"])
        log(actor=user, action="branch_marketer_removed", target_type="branch", target_id=str(m.branch_id), metadata={})
    return m


def save_week(user, marketer_id, week, values, now=None) -> Marketer:
    m = _marketer(user, marketer_id)
    if not can_write(user, m.branch):
        raise PermissionDenied("أرقام المسوقين يدخلها مدير الفرع أو رئيس قسم التسويق.")
    try:
        start = week_of(date.fromisoformat(str(week)))
    except ValueError:
        raise ValidationError({"week": "تاريخ غير صحيح."})
    if start not in open_weeks(now):
        raise ValidationError({"week": "الأرقام تتدخل للأسبوع الحالي واللي قبله بس."})
    if locked(m.branch, start):
        raise ValidationError({"week": "تقييم WKA للشهر ده اتسلّم بالتعهد."})
    if m.removed_at is not None:
        raise ValidationError({"marketer": "المسوّق اتشال من القائمة."})
    clean = _clean_figures(values)
    with transaction.atomic():
        row = MarketerWeek.objects.filter(marketer=m, week_start=start).first()
        if row is None:
            row = MarketerWeek(marketer=m, week_start=start, updated_by=user, values_enc=b"")
        row.values_enc = vault.seal_json(clean, purpose="branch-marketer-week", owner=row.id)
        row.updated_by = user
        row.save()
    log(actor=user, action="branch_marketer_week", target_type="branch", target_id=str(m.branch_id),
        metadata={"filled": len(clean)})
    return m


def save_targets(user, marketer_id, month, targets) -> Marketer:
    m = _marketer(user, marketer_id)
    if not can_target(user, m.branch):
        raise PermissionDenied("مستهدف المسوّق يحدده مدير الفرع أو المدير التنفيذي.")
    try:
        first = s.month_start(date.fromisoformat(f"{month}-01"))
    except ValueError:
        raise ValidationError({"month": "الشهر بصيغة YYYY-MM."})
    this = s.month_start(s.local_today())
    # The month of a week still open for figures counts too: on the first days of a month the current week
    # can start in the previous one (weeks start on Saturday), and its page shows that month.
    allowed = {this, s.next_month(this)} | {s.month_start(wk) for wk in open_weeks()}
    if first not in allowed:
        raise ValidationError({"month": "المستهدف للشهر الحالي أو الجاي بس."})
    if locked(m.branch, first):
        raise ValidationError({"month": "تقييم WKA للشهر ده اتسلّم بالتعهد."})
    clean = _clean_figures(targets)
    with transaction.atomic():
        row = MarketerTarget.objects.filter(marketer=m, month=first).first()
        if row is None:
            row = MarketerTarget(marketer=m, month=first, set_by=user, targets_enc=b"")
        row.targets_enc = vault.seal_json(clean, purpose="branch-marketer-target", owner=row.id)
        row.set_by = user
        row.save()
    log(actor=user, action="branch_marketer_target", target_type="branch", target_id=str(m.branch_id),
        metadata={"filled": len(clean)})
    return m
