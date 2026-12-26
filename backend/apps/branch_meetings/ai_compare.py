"""«قارن بالذكاء الاصطناعي» (user decision of 2026-12-26): the executives and the
system administrators pick periods (weeks or months: this one against the one
before, or any months against each other) and branches (one, several, or all),
and get the numbers side by side with charts — the charts are always drawn from
our own numbers, computed here; the model only picks which charts tell the story
and writes the analysis.

What goes to the model is the same as «تحليل الأداء»: numbers only, each branch
under a code ([B1]…), no names. The dataset and the answer are stored sealed,
for the one who asked only; it runs in the background like the monthly one."""
import json
import logging
import threading
from datetime import date, timedelta

from django.conf import settings
from django.db import close_old_connections, connection
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log

from . import services as s
from . import weekly, wka
from .models import AiComparison, WkaMonth
from .wka_analysis import NOT_ENABLED, STALE, _failure, _named, ai_enabled

logger = logging.getLogger(__name__)

PURPOSE = "branch-ai-compare"
DATA_PURPOSE = "branch-ai-compare-data"
DAILY_LIMIT = 20
MAX_PERIODS = 6
MAX_BRANCHES = 40
MAX_CHARTS = 6

WEEK_METRICS = [
    ("score", "تقييم الأسبوع", "%"),
    ("meetings_rate", "نسبة انعقاد الاجتماعات", "%"),
    ("achievement", "نسبة إنجاز المطلوب", "%"),
    ("held", "اجتماعات انعقدت", "count"),
]
MONTH_METRICS = [
    ("score", "متوسط تقييم الأسابيع", "%"),
    ("meetings_rate", "نسبة انعقاد الاجتماعات", "%"),
    ("missed", "اجتماعات لم تنعقد", "count"),
    ("warnings", "إنذارات", "count"),
    ("head_absences", "غياب رؤساء الأقسام", "count"),
    ("wka_final", "WKA: التقييم النهائي", "%"),
    ("wka_departments", "WKA: تقييم الأقسام", "%"),
    ("wka_visit", "WKA: الزيارة الإشرافية", "%"),
]
SECTIONS = [("fin", "المالي"), ("trn", "التدريب"), ("mkt", "التسويق"), ("adm", "الإداري")]
CHART_KINDS = ("bars", "line", "change", "sections")


def _check(user) -> None:
    if not wka.can_analyze(user):
        raise PermissionDenied("المقارنة للمدير التنفيذي ومدير النظام.")


def metrics_of(kind) -> list[dict]:
    return [{"key": k, "label": label, "unit": unit} for k, label, unit in
            (WEEK_METRICS if kind == "weeks" else MONTH_METRICS)]


# --- the request ---------------------------------------------------------------------------------

def parse(kind, periods, branches, now=None) -> tuple[str, list[date], list[str] | None]:
    """Validated (kind, period starts oldest first, branch ids or None = all)."""
    if kind not in ("weeks", "months"):
        raise ValidationError({"kind": "اختار أسابيع أو شهور."})
    if isinstance(periods, str):
        periods = [p for p in periods.split(",") if p]
    if isinstance(branches, str):
        branches = [b for b in branches.split(",") if b]
    if not isinstance(periods, list) or not isinstance(branches or [], list):
        raise ValidationError({"periods": "الفترات غير صالحة."})
    today = s.local_today(now)
    out = set()
    for raw in periods[:MAX_PERIODS * 2]:
        try:
            d = date.fromisoformat(str(raw) if kind == "weeks" else f"{raw}-01")
        except ValueError:
            raise ValidationError({"periods": "الأسبوع بتاريخ YYYY-MM-DD والشهر بصيغة YYYY-MM."})
        d = weekly.week_of(d) if kind == "weeks" else s.month_start(d)
        if d > (weekly.week_of(today) if kind == "weeks" else s.month_start(today)):
            raise ValidationError({"periods": "لا تُقارن فترة لم تبدأ بعد."})
        out.add(d)
    if not out or len(out) > MAX_PERIODS:
        raise ValidationError({"periods": f"اختار من فترة إلى {MAX_PERIODS} فترات."})
    ids = sorted({str(b) for b in branches or []})
    if len(ids) > MAX_BRANCHES:
        raise ValidationError({"branches": f"أقصى عدد {MAX_BRANCHES} فرعًا."})
    if len(out) == 1 and len(ids) == 1:
        raise ValidationError({"periods": "فرع واحد يحتاج فترتين على الأقل للمقارنة."})
    return kind, sorted(out), ids or None


# --- the numbers (ours, never the model's) -------------------------------------------------------

def _sites(user, ids):
    allowed = s.report_branch_ids(user)
    sites = [site for site in s.enabled_sites().order_by("branch__institute__name", "branch__name")
             if allowed is None or str(site.branch_id) in allowed]
    if ids is not None:
        sites = [site for site in sites if str(site.branch_id) in set(ids)]
        if len(sites) != len(ids):
            raise ValidationError({"branches": "فرع غير متاح في المقارنة."})
    return sites


def _wka_scores(user, branch, month, now):
    """The month's WKA scores if it exists and the viewer may read it — an old
    month that was never opened is not created here."""
    if not WkaMonth.objects.filter(branch=branch, month=month).exists():
        return None
    try:
        m = wka.get_month(user, branch_id=branch.id, month=month, now=now)
    except (PermissionDenied, ValidationError):
        return None
    return wka.scores(wka.evaluate(m, now))


def dataset(user, kind, periods, ids, now=None) -> dict:
    _check(user)
    now = now or s._now()
    sites = _sites(user, ids)
    if not sites:
        raise ValidationError({"branches": "لا توجد فروع مفعّلة للمقارنة."})
    wanted = {str(site.branch_id) for site in sites}
    values = {bid: {} for bid in wanted}
    sections = {bid: {} for bid in wanted}
    weeks_cache: dict[date, dict] = {}

    def week_rows(start):
        if start not in weeks_cache:
            weeks_cache[start] = {r["branch"]["id"]: r for r in weekly.overview(user, week=start, now=now)
                                  if r["branch"]["id"] in wanted}
        return weeks_cache[start]

    today = s.local_today(now)
    for p in periods:
        key = p.isoformat() if kind == "weeks" else p.strftime("%Y-%m")
        if kind == "weeks":
            rows = week_rows(p)
            for bid in wanted:
                r = rows.get(bid)
                values[bid][key] = {m: (r[m] if r else None) for m, _l, _u in WEEK_METRICS}
            continue
        month_rows = {r["branch"]["id"]: r for r in s.report(user, month=p, now=now) if r["branch"]["id"] in wanted}
        starts, d = [], weekly.week_of(p)
        while d < s.next_month(p) and d <= weekly.week_of(today):
            if d >= p:
                starts.append(d)
            d += timedelta(days=7)
        for site in sites:
            bid = str(site.branch_id)
            r = month_rows.get(bid)
            scores = [w[bid]["score"] for w in map(week_rows, starts) if bid in w and w[bid]["score"] is not None]
            sc = _wka_scores(user, site.branch, p, now)
            values[bid][key] = {
                "score": round(sum(scores) / len(scores), 1) if scores else None,
                "meetings_rate": r["rate"] if r else None,
                "missed": r["missed"] if r else None,
                "warnings": r["warnings"] if r else None,
                "head_absences": r["head_absences"] if r else None,
                "wka_final": sc and sc["final"],
                "wka_departments": sc and sc["departments"],
                "wka_visit": sc and sc["visit"],
            }
            sections[bid][key] = dict(sc["sections"]) if sc else None
    keys = [p.isoformat() if kind == "weeks" else p.strftime("%Y-%m") for p in periods]
    out = {
        "kind": kind,
        "periods": keys,
        "branches": [{"id": str(site.branch_id), "name": site.branch.name, "institute": site.branch.institute.name}
                     for site in sites],
        "metrics": metrics_of(kind),
        "sections": [{"key": k, "label": label} for k, label in SECTIONS],
        "values": values,
        "section_values": sections if kind == "months" else {},
        "trial": wka.config().trial,
    }
    out["default_charts"] = default_charts(out)
    return out


def _has(data, metric) -> bool:
    return any(v.get(metric) is not None for b in data["values"].values() for v in b.values())


def default_charts(data) -> list[dict]:
    """What the page shows before (or without) the model."""
    charts = []
    many = len(data["periods"]) > 1
    for metric in ("score", "wka_departments", "meetings_rate"):
        if not _has(data, metric):
            continue
        first = not charts and len(data["periods"]) >= 3 and metric != "held"
        charts.append({"kind": "line" if first else "bars", "metric": metric, "branch": "", "title": "",
                       "caption": ""})
        if many and len(data["branches"]) > 1 and len(charts) < 3:
            charts.append({"kind": "change", "metric": metric, "branch": "", "title": "", "caption": ""})
    if data["kind"] == "months" and len(data["branches"]) == 1 and _has(data, "wka_departments"):
        charts.append({"kind": "sections", "metric": "", "branch": data["branches"][0]["id"], "title": "", "caption": ""})
    return charts[:4]


# --- the model ------------------------------------------------------------------------------------

SYSTEM = (
    "أنت محلل أداء لمجموعة معاهد تدريب. تصلك أرقام فروع (كل فرع برمز مثل [B1]) في عدة فترات (أسابيع أو شهور) "
    "لتقارن بينها: الفترة بالفترة، والفرع بالفرع. «تقييم الأسبوع» درجة من 100 لانضباط اجتماعات الفرع اليومية "
    "وتقريره الأسبوعي. «WKA» تقييم شهري للفرع: النهائي = (تقييم الأقسام + الزيارة الإشرافية) ÷ 2، والأقسام "
    "أربعة: fin المالي، trn التدريب، mkt التسويق، adm الإداري. null = لا توجد بيانات.\n"
    "اكتب تحليلًا عربيًا فصيحًا بسيطًا ومباشرًا للمدير التنفيذي: ما الذي تغير بين الفترات، ومن تقدم ومن تراجع، "
    "وأين يجب التدخل. اعتمد على الأرقام الواردة فقط ولا تخترع أرقامًا أو أسبابًا، واذكر الرقم عند الاستشهاد به. "
    "اكتب رمز الفرع كما هو تمامًا مثل [B1] كلما ذكرته.\n"
    "واختر من 2 إلى 6 رسومات توضح أهم ما في المقارنة، والأرقام ترسمها الصفحة من البيانات نفسها: "
    "bars = المؤشر لكل فرع في كل فترة، line = اتجاه المؤشر عبر الفترات (3 فترات أو أكثر)، "
    "change = الفرق بين أول فترة وآخر فترة لكل فرع، sections = أقسام WKA لفرع واحد عبر الشهور (branch = رمزه). "
    "لكل رسم عنوان قصير وتعليق من جملة أو جملتين يقول ما الذي يظهره."
)


def schema(kind) -> dict:
    metrics = [k for k, _l, _u in (WEEK_METRICS if kind == "weeks" else MONTH_METRICS)] + [""]
    kinds = list(CHART_KINDS if kind == "months" else CHART_KINDS[:3])
    strs = {"type": "array", "items": {"type": "string"}}
    return {
        "type": "object",
        "properties": {
            "summary": {"type": "string", "description": "خلاصة المقارنة في 3–5 جمل"},
            "findings": {**strs, "description": "أهم الفروق بالأرقام"},
            "branches": {"type": "array", "items": {
                "type": "object",
                "properties": {"code": {"type": "string"}, "headline": {"type": "string"},
                               "points": strs, "actions": strs},
                "required": ["code", "headline", "points", "actions"],
                "additionalProperties": False,
            }},
            "recommendations": strs,
            "charts": {"type": "array", "items": {
                "type": "object",
                "properties": {"kind": {"type": "string", "enum": kinds}, "metric": {"type": "string", "enum": metrics},
                               "branch": {"type": "string"}, "title": {"type": "string"},
                               "caption": {"type": "string"}},
                "required": ["kind", "metric", "branch", "title", "caption"],
                "additionalProperties": False,
            }},
        },
        "required": ["summary", "findings", "branches", "recommendations", "charts"],
        "additionalProperties": False,
    }


def payload_for_model(data) -> tuple[dict, dict, dict]:
    """(what goes to the model, {code: name}, {code: branch id}) — numbers only."""
    names, ids, branches = {}, {}, []
    for i, b in enumerate(data["branches"], start=1):
        code = f"[B{i}]"
        names[code], ids[code] = b["name"], b["id"]
        entry = {"code": code, "values": data["values"][b["id"]]}
        if data["section_values"]:
            entry["wka_sections"] = data["section_values"][b["id"]]
        branches.append(entry)
    return {"compare": data["kind"], "periods": data["periods"], "trial_scores": data["trial"],
            "metrics": [{"key": m["key"], "label": m["label"], "unit": m["unit"]} for m in data["metrics"]],
            "branches": branches}, names, ids


def _call_model(body: dict, kind: str) -> dict:
    """One request to Claude; returns the parsed JSON. Kept apart so tests replace it."""
    import anthropic

    client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY, timeout=300.0, max_retries=2)
    response = client.beta.messages.create(
        model=settings.WKA_AI_MODEL,
        max_tokens=16000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "high", "format": {"type": "json_schema", "schema": schema(kind)}},
        system=SYSTEM,
        messages=[{"role": "user", "content": json.dumps(body, ensure_ascii=False)}],
    )
    if response.stop_reason == "refusal":
        raise RuntimeError("refusal")
    if response.stop_reason == "max_tokens":
        raise RuntimeError("max_tokens")
    text = next(b.text for b in response.content if b.type == "text")
    return json.loads(text)


def _code(raw) -> str:
    raw = str(raw or "").strip()
    return raw if raw.startswith("[") else f"[{raw}]"


def clean_charts(charts, data, ids) -> list[dict]:
    """Only charts the page can draw from the dataset; anything else dropped."""
    metrics = {m["key"] for m in data["metrics"]}
    many = len(data["periods"])
    out = []
    for c in charts or []:
        if not isinstance(c, dict) or c.get("kind") not in CHART_KINDS:
            continue
        kind, metric = c["kind"], str(c.get("metric") or "")
        branch = ""
        if kind == "sections":
            branch = ids.get(_code(c.get("branch")), "")
            if data["kind"] != "months" or not branch or not any(data["section_values"].get(branch, {}).values()):
                continue
            metric = ""
        elif metric not in metrics or not _has(data, metric):
            continue
        if kind == "line" and many < 3:
            kind = "bars"
        if kind == "change" and many < 2:
            continue
        out.append({"kind": kind, "metric": metric, "branch": branch,
                    "title": str(c.get("title") or "")[:200], "caption": str(c.get("caption") or "")[:600]})
        if len(out) >= MAX_CHARTS:
            break
    return out


def _clean(answer, data, names, ids) -> dict:
    def strs(x, limit=12):
        return [str(i)[:1000] for i in (x or []) if isinstance(i, str)][:limit]

    branches = []
    for b in (answer.get("branches") or [])[:MAX_BRANCHES]:
        if not isinstance(b, dict):
            continue
        code = _code(b.get("code"))
        branches.append({"branch": names.get(code, code), "branch_id": ids.get(code, ""),
                         "headline": str(b.get("headline", ""))[:600], "points": strs(b.get("points")),
                         "actions": strs(b.get("actions"))})
    charts = clean_charts(answer.get("charts"), data, ids)
    return _named({"summary": str(answer.get("summary", ""))[:3000], "findings": strs(answer.get("findings")),
                   "branches": branches, "recommendations": strs(answer.get("recommendations")),
                   "charts": charts}, names)


def _run(row_id, data, body, names, ids) -> None:
    row = AiComparison.objects.get(id=row_id)
    try:
        answer = _clean(_call_model(body, data["kind"]), data, names, ids)
        row.result_enc = vault.seal_json(answer, purpose=PURPOSE, owner=row.id)
        row.status, row.error = "done", ""
    except Exception as exc:  # noqa: BLE001 — any failure ends as «تعذر» with a fixed message
        logger.warning("ai comparison %s failed: %s", row_id, type(exc).__name__)
        row.status, row.error = "failed", _failure(exc)
    row.finished_at = timezone.now()
    row.save(update_fields=["result_enc", "status", "error", "finished_at"])
    log(actor=row.requested_by, action="branch_ai_comparison", target_type="branch_ai_comparison", target_id=row.id,
        metadata={"kind": row.kind, "branches": row.branches, "periods": len(row.periods), "ok": row.status == "done"})


def _thread(*args) -> None:
    close_old_connections()
    try:
        _run(*args)
    finally:
        connection.close()


def start(user, kind, periods, branches, now=None) -> AiComparison:
    _check(user)
    if not ai_enabled():
        raise s.Conflict(NOT_ENABLED)
    kind, starts, ids = parse(kind, periods, branches, now)
    mine = AiComparison.objects.filter(requested_by=user)
    if mine.filter(status="pending", created_at__gt=timezone.now() - STALE).exists():
        raise s.Conflict("فيه مقارنة شغالة دلوقتي — استنى لما تخلص.")
    if mine.filter(created_at__gt=timezone.now() - timedelta(days=1)).count() >= DAILY_LIMIT:
        raise s.Conflict(f"حد المقارنة {DAILY_LIMIT} مرة في اليوم.")
    data = dataset(user, kind, starts, ids, now)
    body, names, codes = payload_for_model(data)
    row = AiComparison.objects.create(requested_by=user, kind=kind, periods=data["periods"],
                                      branches=len(names), model=settings.WKA_AI_MODEL)
    row.dataset_enc = vault.seal_json(data, purpose=DATA_PURPOSE, owner=row.id)
    row.save(update_fields=["dataset_enc"])
    if settings.WKA_AI_SYNC:
        _run(row.id, data, body, names, codes)
    else:
        threading.Thread(target=_thread, args=(row.id, data, body, names, codes), daemon=True).start()
    row.refresh_from_db()
    return row


def get(user, row_id) -> AiComparison:
    _check(user)
    row = AiComparison.objects.filter(id=row_id, requested_by=user).first()
    if row is None:
        raise PermissionDenied("المقارنة غير موجودة.")
    return row


def as_dict(row, full=True) -> dict:
    status = row.status
    if status == "pending" and row.created_at < timezone.now() - STALE:
        status = "failed"
    out = {
        "id": str(row.id),
        "kind": row.kind,
        "periods": row.periods,
        "branches": row.branches,
        "status": status,
        "error": row.error or ("انقطعت المقارنة — حاول مرة أخرى." if status == "failed" else ""),
        "model": row.model,
        "created_at": row.created_at.isoformat(),
        "finished_at": row.finished_at.isoformat() if row.finished_at else None,
    }
    if full:
        data = s.open_json(row.dataset_enc, DATA_PURPOSE, row.id, {}) if row.dataset_enc else {}
        result = s.open_json(row.result_enc, PURPOSE, row.id, {}) if status == "done" and row.result_enc else None
        out["data"] = data if isinstance(data, dict) and data else None
        out["result"] = result if isinstance(result, dict) else None
    return out


def mine(user) -> list[dict]:
    _check(user)
    return [as_dict(r, full=False) for r in AiComparison.objects.filter(requested_by=user).order_by("-created_at")[:10]]

