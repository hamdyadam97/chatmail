"""«معيار WKA» — a branch's monthly evaluation (user decisions of 2026-12-22;
the items and formulas are in wka_spec.py).

* The branch manager enters the month's figures, and attaches «كشف إثبات» per
  section. The executive director sets the targets («المتوقع») of every
  branch and month — a new month starts with the previous month's — and may
  mark an item «لا ينطبق» for a branch and month. The executive (or the
  «أنواع الطلبات» administrators) may change the model's standards and weights.
* The meetings, the weekly comprehensive reports and «تطبيق المحاضر السابقة»
  are computed from the system.
* While `WkaConfig.trial` is on, every score is shown as «تجريبي».
* Read access: `WkaMember` — the branch's managers, its regional managers and
  the executives, added when the month is opened (and, while it can still be
  edited, whoever took one of those roles since). Figures and targets are
  sealed; the audit log holds counts only.
"""
import secrets
from datetime import date, timedelta

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log
from apps.branch_audits.services import branch_manager_ids, executive_ids
from apps.org.models import Branch

from . import services as s
from . import wka_explain
from . import wka_spec as spec
from .models import BranchMeeting, MeetingAction, WeeklyReport, WkaConfig, WkaMember, WkaMonth, WkaProof, WkaSubmission
from .weekly import deadline, week_of

REF = "branch_wka"
MAX_PROOFS = 10
MAX_LATE_DAYS = 365
MAX_PROGRAMS = 40
MAX_LABEL = 120
MAX_OFFICE = 10


# --- settings --------------------------------------------------------------------------

def config() -> WkaConfig:
    cfg, _ = WkaConfig.objects.get_or_create(pk=1)
    return cfg


def programs(cfg=None) -> list[dict]:
    cfg = cfg or config()
    return cfg.programs if cfg.programs else list(spec.DEFAULT_PROGRAMS)


def model(cfg=None):
    cfg = cfg or config()
    return spec.tree(programs(cfg), cfg.overrides or {})


def can_configure(user) -> bool:
    return s.can_manage(user)


def office_ids(cfg=None) -> list[str]:
    """«مكتب المدير التنفيذي» (active accounts): they schedule visits and upload
    the minutes and the score on the executive's behalf."""
    from apps.accounts.models import User

    cfg = cfg or config()
    ids = [str(i) for i in (cfg.office or [])]
    if not ids:
        return []
    return sorted(str(u) for u in User.objects.filter(id__in=ids, is_active=True).values_list("id", flat=True))


def is_office(user) -> bool:
    return str(user.id) in set(office_ids())


def admin_ids() -> list[str]:
    """The system administrators (sys_admin): members of every month for «تحليل
    الأداء» (decision of 2026-12-23) — they read, they do not edit."""
    from apps.branch_audits.services import _active_roles

    return sorted({str(u) for u in _active_roles(role__code="sys_admin").values_list("user_id", flat=True)})


def is_admin(user) -> bool:
    return str(user.id) in set(admin_ids())


def can_analyze(user) -> bool:
    """«تحليل الأداء»: the executives and the system administrators."""
    return s.is_executive(user) or is_admin(user)


def can_visit(user) -> bool:
    """Schedules visits and records their minutes and score."""
    return s.is_executive(user) or is_office(user)


def _sync_office(cfg) -> None:
    """The months that can still change get the office as members (and lose
    whoever left it); closed months keep who read them."""
    today = s.local_today()
    keep = set(office_ids(cfg))
    for wka in WkaMonth.objects.filter(month__gte=s.month_start(s.month_start(today) - timedelta(days=1))):
        if not is_editable(wka):
            continue
        WkaMember.objects.filter(wka=wka, role="office").exclude(user_id__in=list(keep)).delete()
        _seed(wka)


def save_config(actor, *, overrides=None, programs_=None, trial=None, office_=None) -> WkaConfig:
    """`overrides`: {key: number} for the keys `spec.tunable` lists;
    `programs_`: [{"key"?, "label"}] — a programme keeps its key (and so its
    figures) as long as it stays on the list."""
    if not can_configure(actor):
        raise PermissionDenied("للمدير التنفيذي والمسؤول فقط.")
    cfg = config()
    fields = []
    if overrides is not None:
        allowed = {t["key"]: t["what"] for t in spec.tunable(*spec.tree(programs(cfg)))}
        clean = {}
        for key, raw in overrides.items():
            if key not in allowed:
                raise ValidationError({"overrides": "بند غير معروف."})
            value = _number(raw, "overrides")
            if value is None:
                continue
            if allowed[key] == "weight" and not (0 <= value <= 100):
                raise ValidationError({"overrides": "الوزن بين 0 و100."})
            if allowed[key] == "std" and not (0 < value <= 100000):
                raise ValidationError({"overrides": "المعيار رقم أكبر من صفر."})
            clean[key] = {allowed[key]: value}
        cfg.overrides = clean
        fields.append("overrides")
    if programs_ is not None:
        if len(programs_) > MAX_PROGRAMS:
            raise ValidationError({"programs": f"حتى {MAX_PROGRAMS} برنامج."})
        known = {p["key"] for p in programs(cfg)}
        out, seen = [], set()
        for p in programs_:
            label = s._clean(str((p or {}).get("label", "")), MAX_LABEL)
            if not label:
                raise ValidationError({"programs": "اكتب اسم البرنامج."})
            key = str((p or {}).get("key") or "")
            if key not in known:
                key = "p" + secrets.token_hex(4)
            if key in seen or label in {o["label"] for o in out}:
                raise ValidationError({"programs": "البرنامج مكرر."})
            seen.add(key)
            out.append({"key": key, "label": label})
        if not out:
            raise ValidationError({"programs": "اترك برنامجًا واحدًا على الأقل — أو علّم البند «لا ينطبق»."})
        cfg.programs = out
        fields.append("programs")
    if trial is not None:
        cfg.trial = bool(trial)
        fields.append("trial")
    if office_ is not None:
        from apps.accounts.models import User

        ids = list(dict.fromkeys(str(i) for i in office_))
        if len(ids) > MAX_OFFICE:
            raise ValidationError({"office": f"حتى {MAX_OFFICE} أشخاص."})
        try:
            found = {str(u) for u in User.objects.filter(id__in=ids, is_active=True).values_list("id", flat=True)}
        except (ValueError, DjangoValidationError):
            found = set()
        if found != set(ids):
            raise ValidationError({"office": "اختر موظفين نشطين."})
        cfg.office = ids
        fields.append("office")
    if fields:
        cfg.save(update_fields=[*fields, "updated_at"])
    if office_ is not None:
        _sync_office(cfg)
    log(actor=actor, action="branch_wka_config", target_type="branch_wka_config", target_id=None,
        metadata={"overrides": len(cfg.overrides or {}), "programs": len(programs(cfg)), "trial": cfg.trial,
                  "office": len(cfg.office or [])})
    return cfg


# --- who --------------------------------------------------------------------------------------

def opener_role(user, branch) -> str | None:
    """Who may open (and so join) a branch's month — membership is what reads it."""
    if str(branch.id) in s.managed_branch_ids(user):
        return "manager"
    if str(branch.id) in s.regional_branch_ids(user):
        return "regional"
    if s.is_executive(user):
        return "executive"
    if is_office(user):
        return "office"
    if is_admin(user):
        return "admin"
    return None


def can_open_any(user) -> bool:
    if s.is_executive(user) or is_office(user) or is_admin(user):
        return True
    mine = s.managed_branch_ids(user) | s.regional_branch_ids(user)
    return bool(mine) and s.enabled_sites().filter(branch_id__in=list(mine)).exists()


def is_member(user, wka) -> bool:
    return WkaMember.objects.filter(wka=wka, user=user).exists()


def editable_until(month: date) -> date:
    """The last day figures may change: the end of the following month (the
    month closes within 30 working days)."""
    return s.next_month(s.next_month(month)) - timedelta(days=1)


def is_editable(wka, now=None) -> bool:
    return s.local_today(now) <= editable_until(wka.month)


def latest_submission(wka) -> WkaSubmission | None:
    return (WkaSubmission.objects.filter(wka=wka).select_related("file", "submitted_by", "reopened_by")
            .order_by("-version").first())


def is_locked(wka) -> bool:
    """Submitted with the signed pledge and not reopened: nothing changes."""
    return WkaSubmission.objects.filter(wka=wka, reopened_at__isnull=True).exists()


LOCKED = "التقييم مسلَّم بتوقيع التعهد — التعديل بعد ما المدير التنفيذي يعيد فتحه."


def _seed(wka) -> None:
    rows = [(uid, "manager") for uid in branch_manager_ids(wka.branch)]
    rows += [(uid, "regional") for uid in s.regional_ids(wka.branch)]
    rows += [(uid, "executive") for uid in executive_ids()]
    rows += [(uid, "office") for uid in office_ids()]
    rows += [(uid, "admin") for uid in admin_ids()]
    for uid, role in rows:
        WkaMember.objects.get_or_create(wka=wka, user_id=uid, defaults={"role": role})


def _ensure(branch, month: date, now=None) -> WkaMonth:
    month = s.month_start(month)
    wka = WkaMonth.objects.filter(branch=branch, month=month).first()
    if wka is None:
        prev = WkaMonth.objects.filter(branch=branch, month__lt=month).order_by("-month").first()
        try:
            with transaction.atomic():
                wka = WkaMonth(branch=branch, month=month)
                targets = targets_of(prev) if prev else {}
                if targets:
                    wka.targets_enc = vault.seal_json(targets, purpose="branch-wka-targets", owner=wka.id)
                wka.save(force_insert=True)
        except IntegrityError:
            wka = WkaMonth.objects.get(branch=branch, month=month)
    if is_editable(wka, now):
        _seed(wka)
    return wka


def get_month(user, *, wka_id=None, branch_id=None, month=None, now=None) -> WkaMonth:
    if wka_id:
        wka = WkaMonth.objects.select_related("branch", "branch__institute").filter(id=wka_id).first()
    else:
        branch = Branch.objects.filter(id=branch_id).select_related("institute").first() if branch_id else None
        if branch is None or month is None:
            raise ValidationError({"branch": "اختر الفرع والشهر."})
        month = s.month_start(month)
        wka = WkaMonth.objects.select_related("branch", "branch__institute").filter(branch=branch, month=month).first()
        if wka is None or is_editable(wka, now):
            if opener_role(user, branch) is None:
                raise PermissionDenied("تقييم الفرع لمديره ومديره الإقليمي والمدير التنفيذي.")
            if wka is None:
                site = s.site_of(branch)
                if site is None or not site.enabled:
                    raise ValidationError({"branch": "الفرع غير مفعّل في «متابعة الفروع»."})
                if month > s.next_month(s.local_today(now)):
                    raise ValidationError({"month": "لا يُفتح تقييم شهر بعد الشهر القادم."})
            wka = _ensure(branch, month, now)
    if wka is None or not is_member(user, wka):
        raise PermissionDenied("لست من المشاركين في تقييم هذا الفرع.")
    return wka


# --- the figures ---------------------------------------------------------------------------------

def _open(blob, purpose, owner) -> dict:
    data = s.open_json(blob, purpose, owner, {})
    return data if isinstance(data, dict) else {}


def values_of(wka) -> dict:
    return _open(wka.values_enc, "branch-wka-values", wka.id)


def targets_of(wka) -> dict:
    return _open(wka.targets_enc, "branch-wka-targets", wka.id)


def _number(raw, field):
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        raise ValidationError({field: "رقم غير صالح."})
    if isinstance(raw, (int, float)):
        value = float(raw)
    else:
        text = str(raw).translate(s._ARABIC_DIGITS).replace(",", "").replace("٬", "").strip()
        try:
            value = float(text)
        except ValueError:
            raise ValidationError({field: f"«{str(raw)[:20]}» ليس رقمًا."})
    if value != value or value < 0 or value > spec.MAX_VALUE:
        raise ValidationError({field: "الرقم يكون صفرًا أو أكبر."})
    return int(value) if value == int(value) else round(value, 2)


def _check_window(user, wka, now, who: str) -> None:
    if not is_member(user, wka):
        raise PermissionDenied("لست من المشاركين في تقييم هذا الفرع.")
    if who == "manager" and str(user.id) not in set(branch_manager_ids(wka.branch)):
        raise PermissionDenied("مدير الفرع يُدخل أرقام التقييم.")
    if who == "executive" and not s.is_executive(user):
        raise PermissionDenied("المدير التنفيذي يحدد المستهدف وما لا ينطبق.")
    if not is_editable(wka, now):
        raise s.Conflict("انتهت مدة تعديل تقييم هذا الشهر.")
    if is_locked(wka):
        raise s.Conflict(LOCKED)


def save_values(user, wka, values: dict, now=None) -> WkaMonth:
    """The manager's figures, merged into what is saved (null clears one)."""
    now = now or s._now()
    _check_window(user, wka, now, "manager")
    info, final = model()
    inputs = {ln.key: ln for ln in spec.lines(info, final) if ln.kind in spec.INPUT}
    with transaction.atomic():
        wka = WkaMonth.objects.select_for_update().select_related("branch").get(pk=wka.pk)
        saved = values_of(wka)
        for key, raw in (values or {}).items():
            line = inputs.get(key)
            if line is None:
                raise ValidationError({"values": "بند غير معروف."})
            value = _number(raw, key)
            if value is not None and line.kind == "score" and value > line.std:
                raise ValidationError({key: f"«{line.label}» من {fmt(line.std)} بحد أقصى."})
            if value is not None and line.kind == "late" and value > MAX_LATE_DAYS:
                raise ValidationError({key: "أيام التأخير غير منطقية."})
            if value is None:
                saved.pop(key, None)
            else:
                saved[key] = value
        wka.values_enc = vault.seal_json(saved, purpose="branch-wka-values", owner=wka.id) if saved else None
        wka.values_at, wka.values_by = now, user
        wka.save(update_fields=["values_enc", "values_at", "values_by"])
    log(actor=user, action="branch_wka_values", target_type=REF, target_id=wka.id,
        metadata={"filled": len(saved), "changed": len(values or {})})
    return wka


def save_targets(user, wka, targets: dict, now=None) -> WkaMonth:
    now = now or s._now()
    _check_window(user, wka, now, "executive")
    info, final = model()
    keys = {ln.key for ln in spec.lines(final) if ln.kind in ("target", "low")}
    with transaction.atomic():
        wka = WkaMonth.objects.select_for_update().get(pk=wka.pk)
        saved = targets_of(wka)
        for key, raw in (targets or {}).items():
            if key not in keys:
                raise ValidationError({"targets": "بند غير معروف."})
            value = _number(raw, key)
            if value is None or value == 0:
                saved.pop(key, None)
            else:
                saved[key] = value
        wka.targets_enc = vault.seal_json(saved, purpose="branch-wka-targets", owner=wka.id) if saved else None
        wka.targets_at, wka.targets_by = now, user
        wka.save(update_fields=["targets_enc", "targets_at", "targets_by"])
    log(actor=user, action="branch_wka_targets", target_type=REF, target_id=wka.id,
        metadata={"set": len(saved), "changed": len(targets or {})})
    return wka


def save_off(user, wka, keys, now=None) -> WkaMonth:
    """Items that do not apply to this branch this month («لا ينطبق»)."""
    _check_window(user, wka, now, "executive")
    info, final = model()
    allowed = {n.key for n in spec.walk(final)} - {"final", "depts", "visit", "visit_score"}
    keys = list(dict.fromkeys(str(k) for k in (keys or [])))
    if any(k not in allowed for k in keys):
        raise ValidationError({"off": "بند غير معروف."})
    wka.off = keys
    wka.save(update_fields=["off"])
    log(actor=user, action="branch_wka_off", target_type=REF, target_id=wka.id, metadata={"count": len(keys)})
    return wka


def add_proofs(user, wka, section: str, files, now=None) -> list[WkaProof]:
    from apps.correspondence.services import store_blob

    _check_window(user, wka, now, "manager")
    if section not in spec.SECTIONS:
        raise ValidationError({"section": "قسم غير معروف."})
    files = [f for f in (files or []) if f[0]]
    if not files:
        raise ValidationError({"files": "اختر ملفًا."})
    if WkaProof.objects.filter(wka=wka, section=section).count() + len(files) > MAX_PROOFS:
        raise ValidationError({"files": f"حتى {MAX_PROOFS} ملفات لكل قسم."})
    out = []
    for data, name, mime in files:
        stored = store_blob(user, data, name=name, mime=mime)
        out.append(WkaProof.objects.create(wka=wka, section=section, file=stored, uploaded_by=user))
    log(actor=user, action="branch_wka_proof_added", target_type=REF, target_id=wka.id,
        metadata={"section": section, "files": len(out)})
    return out


def remove_proof(user, wka, proof_id, now=None) -> None:
    _check_window(user, wka, now, "manager")
    proof = WkaProof.objects.filter(id=proof_id, wka=wka).first()
    if proof is None:
        raise ValidationError({"proof": "الملف غير موجود."})
    section = proof.section
    proof.delete()
    log(actor=user, action="branch_wka_proof_removed", target_type=REF, target_id=wka.id,
        metadata={"section": section})


def can_download_proof(user, stored_file) -> bool:
    """A «كشف إثبات», a signed report or a visit's minutes of a month: its members."""
    from .models import SupervisoryVisit

    return (WkaProof.objects.filter(file=stored_file, wka__members__user=user).exists()
            or WkaSubmission.objects.filter(file=stored_file, wka__members__user=user).exists()
            or SupervisoryVisit.objects.filter(minutes_file=stored_file, wka__members__user=user).exists())


# --- what the system computes ------------------------------------------------------------------

def _pct(done, total):
    return 100.0 * done / total if total else None


def autos(branch, month: date, now=None) -> dict:
    """{auto: (percentage or None, detail)} for the month so far."""
    now = now or s._now()
    first, nxt = s.month_start(month), s.next_month(month)
    today = s.local_today(now)
    out = {}
    site = s.site_of(branch)
    if site is not None:
        mm = s.month_meetings(site, first, now)
        out["meetings"] = (_pct(mm["done"], mm["counted"]),
                           f"{mm['done']} اجتماع من {mm['counted']} يوم عمل")
    else:
        out["meetings"] = (None, "الفرع غير مفعّل")
    # The weeks that start in the month: on time = 100, late = 50, missing past
    # its deadline = 0; a week not due yet is left out, and so is one without meetings.
    since = week_of(site.enabled_since) if site and site.enabled_since else first
    start = week_of(first)
    start = start if start >= first else start + timedelta(days=7)
    reports = {r.week_start: r for r in WeeklyReport.objects.filter(branch=branch, week_start__gte=first,
                                                                  week_start__lt=nxt)}
    scores, on_time, late, missing = [], 0, 0, 0
    while start < nxt:
        if start >= since and BranchMeeting.objects.filter(
                branch=branch, date__gte=start, date__lt=start + timedelta(days=7)).exists():
            r = reports.get(start)
            if r is not None and r.submitted_at is not None:
                scores.append(50.0 if r.late else 100.0)
                late += int(r.late)
                on_time += int(not r.late)
            elif today > deadline(start):
                scores.append(0.0)
                missing += 1
        start += timedelta(days=7)
    out["weekly"] = (sum(scores) / len(scores) if scores else None,
                     f"{on_time} في الميعاد، {late} متأخر، {missing} لم يُسلَّم")
    # Follow-ups written in the month's meetings, done by its end (dropped ones left out).
    end_at = s.at_minutes(nxt, 0)
    rows = [a for a in MeetingAction.objects.filter(branch=branch, meeting__date__gte=first, meeting__date__lt=nxt)
            if a.status != "dropped"]
    done = sum(1 for a in rows if a.status == "done" and a.done_at and a.done_at < end_at)
    out["follow_ups"] = (_pct(done, len(rows)), f"{done} توصية منفذة من {len(rows)}")
    return out


# --- scoring -----------------------------------------------------------------------------------------

def fmt(x) -> str:
    if x is None:
        return "—"
    x = float(x)
    return f"{int(x):,}" if x == int(x) else f"{x:,.2f}"


def _line(ln, values, targets, off, auto) -> dict:
    out = {"key": ln.key, "label": ln.label, "kind": ln.kind, "weight": ln.weight, "unit": ln.unit,
           "value": values.get(ln.key), "target": targets.get(ln.key) if ln.kind in ("target", "low") else None,
           "std": ln.std, "of": ln.of or None, "whole": values.get(ln.of) if ln.kind == "share" else None,
           "pct": None, "status": "ok", "formula": ""}
    a = values.get(ln.key)
    if ln.kind in ("count", "info"):
        out["status"] = "info"
        return out
    if ln.key in off:
        out.update(status="off", formula="لا ينطبق على الفرع هذا الشهر")
        return out
    pct, formula = None, ""
    if ln.kind in ("target", "low"):
        t = targets.get(ln.key)
        if not t:
            out.update(status="no_target", formula="لم يُحدَّد المستهدف")
            return out
        if a is None:
            pct, formula = 0.0, f"لم يُدخل — المتوقع {fmt(t)}"
        elif ln.kind == "target":
            pct, formula = min(a / t, 1) * 100, f"الفعلي {fmt(a)} ÷ المتوقع {fmt(t)}"
        elif a <= t:
            pct, formula = 100.0, f"الفعلي {fmt(a)} في حدود المتوقع {fmt(t)}"
        else:
            pct, formula = t / a * 100, f"المتوقع {fmt(t)} ÷ الفعلي {fmt(a)}"
    elif ln.kind == "std":
        if a is None:
            pct, formula = 0.0, f"لم يُدخل — المعيار {fmt(ln.std)}"
        else:
            pct, formula = min(a / ln.std, 1) * 100, f"{fmt(a)} ÷ المعيار {fmt(ln.std)}"
    elif ln.kind == "share":
        whole = values.get(ln.of)
        if whole == 0:
            out.update(status="none", formula="لا يوجد (الإجمالي صفر)")
            return out
        if a is None or whole is None:
            pct, formula = 0.0, "لم يُدخل" if a is None else "لم يُدخل الإجمالي"
        else:
            pct, formula = min(a / whole, 1) * 100, f"{fmt(a)} من {fmt(whole)}"
    elif ln.kind == "score":
        if a is None:
            pct, formula = 0.0, f"لم يُدخل — من {fmt(ln.std)}"
        else:
            pct, formula = min(a, ln.std) / ln.std * 100, f"{fmt(a)} من {fmt(ln.std)}"
    elif ln.kind == "late":
        if a is None:
            pct, formula = 0.0, "لم يُدخل"
        else:
            pct, formula = max(0.0, 100 - ln.std * a), f"{fmt(a)} يوم تأخير × {fmt(ln.std)}% خصم"
    elif ln.kind == "auto":
        pct, formula = auto.get(ln.auto, (None, ""))
        if pct is None:
            out.update(status="none", formula=formula or "لا يوجد بعد")
            return out
    blank = ln.kind != "auto" and (a is None or ln.kind == "share" and values.get(ln.of) is None)
    out.update(pct=round(pct, 1), status="blank" if blank else "ok", formula=formula)
    return out


def _node(n, values, targets, off, auto) -> dict:
    kids = [(_line if isinstance(c, spec.Line) else _node)(c, values, targets, off, auto) for c in n.children]
    out = {"key": n.key, "label": n.label, "weight": n.weight, "note": n.note, "children": kids,
           "pct": None, "status": "ok", "formula": ""}
    if n.key in off:
        out.update(status="off", formula="لا ينطبق على الفرع هذا الشهر")
        return out
    counted = [k for k in kids if k["pct"] is not None and k["weight"] > 0]
    left = [k for k in kids if k["pct"] is None and k["weight"] > 0 and k.get("status") != "info"]
    if not counted:
        out.update(status="none", formula="لا توجد بنود محسوبة")
        return out
    total = sum(k["weight"] for k in counted)
    out["pct"] = round(sum(k["pct"] * k["weight"] for k in counted) / total, 1)
    same = len({k["weight"] for k in counted}) == 1
    formula = f"متوسط {len(counted)} بند" if same else f"متوسط مرجّح لـ {len(counted)} بند"
    if left:
        formula += f" (خارج الحساب {len(left)})"
    out["formula"] = formula
    return out


def evaluate(wka, now=None) -> dict:
    info, final = model()
    values, targets, off = values_of(wka), targets_of(wka), set(wka.off or [])
    from .class_visits import month_progress
    from .visits import month_score

    auto = autos(wka.branch, wka.month, now)
    auto["visit"] = month_score(wka)
    auto["class_visits"] = month_progress(wka.branch, wka.month)
    result = {"info": _node(info, values, targets, off, auto), "final": _node(final, values, targets, off, auto)}
    wka_explain.annotate(result)
    return result


def scores(result) -> dict:
    final = result["final"]
    depts = next(c for c in final["children"] if c["key"] == "depts")
    visit = next(c for c in final["children"] if c["key"] == "visit")
    return {
        "final": final["pct"],
        "departments": depts["pct"],
        "visit": visit["pct"],
        "sections": {c["key"]: c["pct"] for c in depts["children"]},
    }


def _filled(result) -> tuple[int, int]:
    """(figures entered, figures expected) among the scored inputs that apply."""
    def walk(node):
        for c in node.get("children", []):
            if "children" in c:
                if c.get("status") != "off":
                    yield from walk(c)
            else:
                yield c
    lines = [ln for ln in walk(result["final"]) if ln["kind"] in ("target", "low", "std", "share", "score", "late")
             and ln["status"] not in ("off", "no_target", "none")]
    return sum(1 for ln in lines if ln["status"] == "ok"), len(lines)


def _marketers_total(wka) -> dict:
    """«أرقام المسوقين»: their month total beside the WKA lines of the same key."""
    from .marketers import month_totals

    keys = {n.key for n in spec.walk(model()[1])}
    return {k: v for k, v in month_totals(wka.branch, wka.month).items() if k in keys}


def payload(wka, viewer, now=None) -> dict:
    from apps.correspondence.services import file_meta

    from . import visits, wka_submit

    cfg = config()
    result = evaluate(wka, now)
    managers = set(branch_manager_ids(wka.branch))
    editable = is_editable(wka, now)
    proofs: dict[str, list] = {k: [] for k in spec.SECTIONS}
    for p in WkaProof.objects.filter(wka=wka).select_related("file").order_by("created_at"):
        proofs.setdefault(p.section, []).append({**file_meta(p.file), "proof_id": str(p.id)})
    filled, expected = _filled(result)
    return {
        "id": str(wka.id),
        "branch": {"id": str(wka.branch.id), "name": wka.branch.name, "institute": wka.branch.institute.name},
        "month": wka.month.strftime("%Y-%m"),
        "trial": cfg.trial,
        **scores(result),
        "no_visit": next(c for c in result["final"]["children"] if c["key"] == "visit")["pct"] is None,
        "visits": visits.month_visits(wka, viewer, now),
        "can_schedule": visits.can_schedule(viewer, wka, now),
        "info": result["info"],
        "tree": result["final"],
        "explain": wka_explain.explain(result),
        "marketers": _marketers_total(wka),
        "proofs": proofs,
        "filled": filled,
        "expected": expected,
        "editable_until": editable_until(wka.month).isoformat(),
        "can_edit": editable and str(viewer.id) in managers and not is_locked(wka),
        "can_target": editable and s.is_executive(viewer) and not is_locked(wka),
        **wka_submit.payload_part(wka, viewer, now),
        "values_at": wka.values_at.isoformat() if wka.values_at else None,
        "targets_at": wka.targets_at.isoformat() if wka.targets_at else None,
    }


def overview(user, *, month: date, now=None) -> list[dict]:
    """The branches the viewer may open, for the month: the scores only."""
    month = s.month_start(month)
    rows = []
    for site in s.enabled_sites().order_by("branch__institute__name", "branch__name"):
        b = site.branch
        if opener_role(user, b) is None:
            continue
        try:
            wka = get_month(user, branch_id=b.id, month=month, now=now)
        except PermissionDenied:
            continue  # a closed month they were not part of
        result = evaluate(wka, now)
        filled, expected = _filled(result)
        rows.append({
            "branch": {"id": str(b.id), "name": b.name, "institute": b.institute.name},
            "wka_id": str(wka.id),
            **scores(result),
            "filled": filled,
            "expected": expected,
            "submitted": is_locked(wka),
        })
    rows.sort(key=lambda r: (r["departments"] is None, -(r["departments"] or 0)))
    return rows
