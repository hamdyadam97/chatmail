"""«تحليل الأداء» (user decision of 2026-12-23): for the executives and the system
administrators, every branch of a month beside its previous months — is it up
or down, what dropped and what rose (by «الخصم من النهائي»), what has stayed
weak, the visits, the ranking — computed here from the WKA months the viewer is
a member of (read access stays participation).

«حلّل بالذكاء الاصطناعي» sends the same analysis to Claude — percentages and
item names only, each branch under a code ([B1]…), no names, amounts or text —
and stores the written answer sealed, for the one who asked only. It runs in a
background thread (the request returns at once; the page polls)."""
import json
import logging
import re
import threading
from datetime import timedelta

from django.conf import settings
from django.db import close_old_connections, connection, transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log

from . import services as s
from . import wka
from .models import WkaAnalysis, WkaMonth

logger = logging.getLogger(__name__)

HISTORY = 3          # months before the analysed one
STEP = 1.0           # a change under one point is «ثابت»
WEAK = 60.0          # below this three months running = «ضعيف مستمر»
TOP = 3
STALE = timedelta(minutes=10)   # a pending analysis older than this died with its process
DAILY_LIMIT = 20
PURPOSE = "branch-wka-ai"
NOT_ENABLED = "التحليل بالذكاء الاصطناعي غير مفعّل على الخادم (يحتاج مفتاح Claude)."


def _check(user) -> None:
    if not wka.can_analyze(user):
        raise PermissionDenied("تحليل الأداء للمدير التنفيذي ومدير النظام.")


def _months_back(month, n):
    out, m = [], month
    for _ in range(n):
        m = s.month_start(m - timedelta(days=1))
        out.append(m)
    return out


def _leaves(result) -> dict:
    """{line key: (label, where, pct, loss)} for the scored lines that count."""
    out = {}

    def go(node, path):
        for c in node.get("children", []):
            if "children" in c:
                go(c, path + [c["label"]])
            elif c["pct"] is not None and c["kind"] not in ("count", "info"):
                where = "، ".join(p for p in path if p != "تقييم الأقسام")
                label = "الزيارة الإشرافية" if c["key"] == "visit_score" else c["label"]
                out[c["key"]] = (label, where, c["pct"], c.get("loss") or 0.0)

    go(result["final"], [])
    return out


def _delta(a, b):
    return None if a is None or b is None else round(a - b, 1)


def _trend(d) -> str:
    if d is None:
        return "new"
    return "up" if d >= STEP else "down" if d <= -STEP else "flat"


def _avg(xs):
    xs = [x for x in xs if x is not None]
    return round(sum(xs) / len(xs), 1) if xs else None


def analyse(user, month, now=None) -> dict:
    _check(user)
    month = s.month_start(month)
    back = _months_back(month, HISTORY)
    # The analysed month: the branches the viewer may open (opened — and joined — like the overview).
    current = []
    for site in s.enabled_sites().order_by("branch__institute__name", "branch__name"):
        if wka.opener_role(user, site.branch) is None:
            continue
        try:
            current.append(wka.get_month(user, branch_id=site.branch.id, month=month, now=now))
        except (PermissionDenied, ValidationError):
            continue
    past = {(m.branch_id, m.month): m for m in WkaMonth.objects.filter(
        branch_id__in=[c.branch_id for c in current], month__in=back, members__user=user).select_related("branch")}

    rows = []
    for m in current:
        res = wka.evaluate(m, now)
        sc = wka.scores(res)
        history = []
        for pm in back:
            prev = past.get((m.branch_id, pm))
            if prev is None:
                history.append(None)
                continue
            pres = wka.evaluate(prev, now)
            history.append((pm, pres, wka.scores(pres)))
        last = history[0]
        psc = last[2] if last else None
        leaves = _leaves(res)
        drops, rises = [], []
        if last:
            before = _leaves(last[1])
            for key, (label, where, pct, loss) in leaves.items():
                if key not in before:
                    continue
                change = loss - before[key][3]
                row = {"key": key, "label": label, "where": where, "pct": pct, "prev_pct": before[key][2],
                       "change": round(change, 2)}
                if change >= 0.05:
                    drops.append(row)
                elif change <= -0.05:
                    rises.append(row)
            drops.sort(key=lambda r: -r["change"])
            rises.sort(key=lambda r: r["change"])
        weak = []
        if all(history[:2]):
            older = [_leaves(h[1]) for h in history[:2]]
            for key, (label, where, pct, _loss) in leaves.items():
                if key == "visit_score":
                    continue
                if pct < WEAK and all(key in o and o[key][2] < WEAK for o in older):
                    weak.append({"key": key, "label": label, "where": where, "pct": pct})
        streak = 0
        for item in [(month, res, sc)] + history:
            if item is None or item[2]["visit"] is not None:
                break
            streak += 1
        filled, expected = wka._filled(res)
        rows.append({
            "branch": {"id": str(m.branch.id), "name": m.branch.name, "institute": m.branch.institute.name},
            "wka_id": str(m.id),
            **sc,
            "submitted": wka.is_locked(m),
            "filled": filled,
            "expected": expected,
            "prev": None if not psc else {"month": last[0].strftime("%Y-%m"), "final": psc["final"],
                                         "departments": psc["departments"], "visit": psc["visit"],
                                         "sections": psc["sections"]},
            "avg": {"final": _avg([h[2]["final"] for h in history if h]),
                    "departments": _avg([h[2]["departments"] for h in history if h]),
                    "months": sum(1 for h in history if h)},
            "delta": {"final": _delta(sc["final"], psc and psc["final"]),
                      "departments": _delta(sc["departments"], psc and psc["departments"]),
                      "sections": {k: _delta(v, psc and psc["sections"].get(k)) for k, v in sc["sections"].items()}},
            "trend": _trend(_delta(sc["departments"], psc and psc["departments"])),
            "drops": drops[:TOP],
            "rises": rises[:TOP],
            "weak": weak,
            "no_visit_months": streak,
            "reasons": _reasons(res),
        })
    _rank(rows, "departments", "rank")
    _rank(rows, None, "prev_rank")
    rows.sort(key=lambda r: (r["rank"] is None, r["rank"] or 0))
    scored = [r for r in rows if r["departments"] is not None]
    return {
        "month": month.strftime("%Y-%m"),
        "trial": wka.config().trial,
        "totals": {
            "branches": len(rows),
            "final": _avg([r["final"] for r in rows]),
            "departments": _avg([r["departments"] for r in rows]),
            "up": sum(1 for r in rows if r["trend"] == "up"),
            "down": sum(1 for r in rows if r["trend"] == "down"),
            "flat": sum(1 for r in rows if r["trend"] == "flat"),
            "no_visit": sum(1 for r in rows if r["visit"] is None),
            "submitted": sum(1 for r in rows if r["submitted"]),
            "best": scored[0]["branch"]["name"] if scored else None,
            "worst": scored[-1]["branch"]["name"] if len(scored) > 1 else None,
        },
        "rows": rows,
    }


def _reasons(result):
    from .wka_explain import reasons

    return [{"label": r["label"], "where": r["path"], "pct": r["pct"], "loss": r["loss"]} for r in reasons(result, 5)]


def _rank(rows, key, field):
    """Ranks by the departments' score (the fair comparison: a visit is not every month)."""
    if key:
        vals = {id(r): r[key] for r in rows}
    else:
        vals = {id(r): (r["prev"] or {}).get("departments") for r in rows}
    order = sorted((v, id(r)) for r in rows if (v := vals[id(r)]) is not None)
    order.reverse()
    places = {rid: i + 1 for i, (_v, rid) in enumerate(order)}
    for r in rows:
        r[field] = places.get(id(r))


# --- «حلّل بالذكاء الاصطناعي» ------------------------------------------------------------------

SYSTEM = (
    "أنت محلل أداء لمجموعة معاهد تدريب. تصلك نتائج «معيار WKA» الشهرية لعدة فروع، كل فرع برمز مثل [B1]. "
    "التقييم النهائي = (تقييم الأقسام + الزيارة الإشرافية من المدير التنفيذي) ÷ 2، ولو لا توجد زيارة فالنهائي = "
    "تقييم الأقسام. الأقسام أربعة: المالي، التدريب، التسويق، الإداري والموارد البشرية. "
    "«الخصم» = النقاط التي فقدها التقييم النهائي بسبب البند، و«تغير الخصم» = الفرق عن الشهر السابق "
    "(موجب = البند ساء). المقارنة العادلة بين الفروع على تقييم الأقسام.\n"
    "اكتب تحليلًا عربيًا فصيحًا بسيطًا ومباشرًا للمدير التنفيذي: ما الذي تحسن وما الذي ساء ولماذا، وأين يجب "
    "التدخل. اعتمد على الأرقام الواردة فقط ولا تخترع أرقامًا أو أسبابًا خارجها، واذكر الرقم عند الاستشهاد به. "
    "اكتب رمز الفرع كما هو تمامًا بين القوسين المربعين مثل [B1] كلما ذكرته، ولا تخمّن أسماء الفروع."
)

SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string", "description": "ملخص الشهر في 3–5 جمل"},
        "branches": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "code": {"type": "string"},
                    "headline": {"type": "string", "description": "جملة واحدة: حال الفرع مقارنة بالشهر السابق"},
                    "points": {"type": "array", "items": {"type": "string"}},
                    "actions": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["code", "headline", "points", "actions"],
                "additionalProperties": False,
            },
        },
        "recommendations": {"type": "array", "items": {"type": "string"}},
        "watch": {"type": "array", "items": {"type": "string"}, "description": "مخاطر تحتاج متابعة الشهر القادم"},
    },
    "required": ["summary", "branches", "recommendations", "watch"],
    "additionalProperties": False,
}


def ai_enabled() -> bool:
    return bool(settings.ANTHROPIC_API_KEY)


def payload_for_model(data) -> tuple[dict, dict]:
    """(what goes to the model, {code: branch name}). Percentages and item names
    only — no branch, institute or person names, no amounts, no text."""
    codes, branches = {}, []
    for i, r in enumerate(data["rows"], start=1):
        code = f"[B{i}]"
        codes[code] = r["branch"]["name"]
        branches.append({
            "code": code,
            "final": r["final"], "departments": r["departments"], "visit": r["visit"],
            "sections": r["sections"],
            "previous": None if not r["prev"] else {k: r["prev"][k] for k in ("final", "departments", "visit",
                                                                               "sections")},
            "average_of_previous_months": r["avg"],
            "change": r["delta"],
            "rank": r["rank"], "previous_rank": r["prev_rank"],
            "submitted_signed": r["submitted"],
            "figures_entered": f"{r['filled']}/{r['expected']}",
            "months_without_visit": r["no_visit_months"],
            "biggest_losses": [{"item": x["label"], "section": x["where"], "pct": x["pct"], "loss": x["loss"]}
                               for x in r["reasons"]],
            "got_worse": [{"item": x["label"], "section": x["where"], "pct": x["pct"], "previous_pct": x["prev_pct"],
                           "loss_change": x["change"]} for x in r["drops"]],
            "got_better": [{"item": x["label"], "section": x["where"], "pct": x["pct"], "previous_pct": x["prev_pct"],
                            "loss_change": x["change"]} for x in r["rises"]],
            "weak_three_months": [{"item": x["label"], "section": x["where"], "pct": x["pct"]} for x in r["weak"]],
        })
    return {"month": data["month"], "trial_scores": data["trial"], "totals": {
        k: v for k, v in data["totals"].items() if k not in ("best", "worst")}, "branches": branches}, codes


def _call_model(body: dict) -> dict:
    """One request to Claude; returns the parsed JSON. Kept apart so tests replace it."""
    import anthropic

    client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY, timeout=300.0, max_retries=2)
    response = client.beta.messages.create(
        model=settings.WKA_AI_MODEL,
        max_tokens=16000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "high", "format": {"type": "json_schema", "schema": SCHEMA}},
        system=SYSTEM,
        messages=[{"role": "user", "content": json.dumps(body, ensure_ascii=False)}],
    )
    if response.stop_reason == "refusal":
        raise RuntimeError("refusal")
    if response.stop_reason == "max_tokens":
        raise RuntimeError("max_tokens")
    text = next(b.text for b in response.content if b.type == "text")
    return json.loads(text)


_CODE = re.compile(r"\[B\d+\]")


def _named(value, codes):
    if isinstance(value, str):
        return _CODE.sub(lambda m: codes.get(m.group(0), m.group(0)), value)
    if isinstance(value, list):
        return [_named(v, codes) for v in value]
    if isinstance(value, dict):
        return {k: _named(v, codes) for k, v in value.items()}
    return value


def _clean(answer, codes) -> dict:
    """The model's answer with the codes put back as branch names; anything off-schema dropped."""
    def strs(x, limit=12):
        return [str(i)[:1000] for i in (x or []) if isinstance(i, str)][:limit]

    branches = []
    for b in (answer.get("branches") or [])[:60]:
        if not isinstance(b, dict):
            continue
        code = str(b.get("code", ""))
        branches.append({"branch": codes.get(code if code.startswith("[") else f"[{code}]", code),
                         "headline": str(b.get("headline", ""))[:600], "points": strs(b.get("points")),
                         "actions": strs(b.get("actions"))})
    return _named({"summary": str(answer.get("summary", ""))[:3000], "branches": branches,
                   "recommendations": strs(answer.get("recommendations")), "watch": strs(answer.get("watch"))},
                  codes)


def _run(analysis_id, body, codes) -> None:
    row = WkaAnalysis.objects.get(id=analysis_id)
    try:
        answer = _clean(_call_model(body), codes)
        row.result_enc = vault.seal_json(answer, purpose=PURPOSE, owner=row.id)
        row.status, row.error = "done", ""
    except Exception as exc:  # noqa: BLE001 — any failure ends as «تعذر» with a fixed message
        logger.warning("wka analysis %s failed: %s", analysis_id, type(exc).__name__)
        row.status, row.error = "failed", _failure(exc)
    row.finished_at = timezone.now()
    row.save(update_fields=["result_enc", "status", "error", "finished_at"])
    log(actor=row.requested_by, action="branch_wka_ai_analysis", target_type="branch_wka_analysis", target_id=row.id,
        metadata={"branches": row.branches, "ok": row.status == "done"})


def _failure(exc) -> str:
    try:
        import anthropic
    except ImportError:  # pragma: no cover
        return "تعذر التحليل."
    if isinstance(exc, anthropic.AuthenticationError):
        return "مفتاح Claude غير صالح."
    if isinstance(exc, anthropic.RateLimitError):
        return "الخدمة مشغولة — حاول بعد قليل."
    if isinstance(exc, (anthropic.APIConnectionError, anthropic.APITimeoutError)):
        return "تعذر الاتصال بخدمة الذكاء الاصطناعي."
    if isinstance(exc, RuntimeError) and str(exc) == "refusal":
        return "رفضت الخدمة إكمال التحليل."
    return "تعذر التحليل — حاول مرة أخرى."


def _thread(analysis_id, body, codes) -> None:
    close_old_connections()
    try:
        _run(analysis_id, body, codes)
    finally:
        connection.close()


def start(user, month, now=None) -> WkaAnalysis:
    _check(user)
    if not ai_enabled():
        raise s.Conflict(NOT_ENABLED)
    month = s.month_start(month)
    since = timezone.now() - timedelta(days=1)
    mine = WkaAnalysis.objects.filter(requested_by=user)
    if mine.filter(status="pending", created_at__gt=timezone.now() - STALE).exists():
        raise s.Conflict("فيه تحليل شغال دلوقتي — استنى لما يخلص.")
    if mine.filter(created_at__gt=since).count() >= DAILY_LIMIT:
        raise s.Conflict(f"حد التحليل {DAILY_LIMIT} مرة في اليوم.")
    data = analyse(user, month, now)
    if not data["rows"]:
        raise ValidationError({"month": "لا توجد فروع لهذا الشهر."})
    body, codes = payload_for_model(data)
    row = WkaAnalysis.objects.create(month=month, requested_by=user, branches=len(codes), model=settings.WKA_AI_MODEL)
    if settings.WKA_AI_SYNC:
        _run(row.id, body, codes)
    else:
        threading.Thread(target=_thread, args=(row.id, body, codes), daemon=True).start()
    row.refresh_from_db()
    return row


def get_analysis(user, analysis_id) -> WkaAnalysis:
    _check(user)
    row = WkaAnalysis.objects.filter(id=analysis_id, requested_by=user).first()
    if row is None:
        raise PermissionDenied("التحليل غير موجود.")
    return row


def analysis_dict(row) -> dict:
    status = row.status
    if status == "pending" and row.created_at < timezone.now() - STALE:
        status = "failed"
    result = None
    if status == "done" and row.result_enc:
        opened = s.open_json(row.result_enc, PURPOSE, row.id, {})
        result = opened if isinstance(opened, dict) else None
    return {
        "id": str(row.id),
        "month": row.month.strftime("%Y-%m"),
        "status": status,
        "error": row.error or ("انقطع التحليل — حاول مرة أخرى." if status == "failed" and not row.error else ""),
        "branches": row.branches,
        "model": row.model,
        "created_at": row.created_at.isoformat(),
        "finished_at": row.finished_at.isoformat() if row.finished_at else None,
        "result": result,
    }


def my_analyses(user, month) -> list[dict]:
    rows = WkaAnalysis.objects.filter(requested_by=user, month=s.month_start(month)).order_by("-created_at")[:10]
    return [analysis_dict(r) for r in rows]


# --- «تحليل الأداء» PDF: download, or send as a correspondence (user decision 2026-12-23) -------------

def _ai_for(user, month, ai_id) -> dict | None:
    if not ai_id:
        return None
    row = get_analysis(user, ai_id)
    d = analysis_dict(row)
    if d["status"] != "done" or row.month != s.month_start(month):
        raise ValidationError({"ai": "التحليل المكتوب لهذا الشهر لم يكتمل."})
    return d


def _pdf(user, month, ai_id=None) -> tuple[bytes, str, dict | None, dict]:
    from . import wka_analysis_pdf

    data = analyse(user, month)
    ai = _ai_for(user, month, ai_id)
    when = timezone.localtime(timezone.now()).strftime("%Y/%m/%d %H:%M")
    pdf = wka_analysis_pdf.build(data, month=s.month_start(month), ai=ai, prepared_by=user.shown_name, when=when)
    return pdf, f"تحليل أداء الفروع {month:%Y-%m}.pdf", ai, data


def export_pdf(user, month, ai_id=None) -> tuple[bytes, str]:
    pdf, name, ai, data = _pdf(user, month, ai_id)
    log(actor=user, action="branch_wka_analysis_pdf", target_type="branch_wka_analysis",
        target_id=ai["id"] if ai else None, metadata={"branches": len(data["rows"]), "ai": bool(ai)})
    return pdf, name


def send_pdf(user, month, *, to_ids, cc_ids=(), note: str = "", ai_id=None):
    """The PDF as a new correspondence from the viewer to whoever they pick
    (the correspondence's own rules decide who may receive it)."""
    import uuid

    from apps.correspondence.services import create_correspondence, store_blob

    from .wka_pdf import month_label

    to_ids = [str(u) for u in (to_ids or []) if u]
    if not to_ids:
        raise ValidationError({"to_ids": "اختار مين يستلم التحليل."})
    pdf, name, ai, data = _pdf(user, month, ai_id)
    label = month_label(s.month_start(month))
    with transaction.atomic():
        stored = store_blob(user, pdf, name=name, mime="application/pdf")
        result = create_correspondence(
            requester=user, to_ids=to_ids, cc_ids=[str(u) for u in cc_ids or [] if u], bcc_ids=[],
            priority="normal", classification="normal", due_date=None, membership_id=None, client_ref=uuid.uuid4(),
            subject=f"تحليل أداء الفروع — {label}",
            body=str(note or "").strip()[:2000] or f"مرفق تحليل أداء الفروع لشهر {label}.",
            attachment_ids=[str(stored.id)], send=True,
        )
    log(actor=user, action="branch_wka_analysis_sent", target_type="branch_wka_analysis",
        target_id=ai["id"] if ai else None,
        metadata={"branches": len(data["rows"]), "ai": bool(ai), "to": len(to_ids), "cc": len(cc_ids or [])})
    return result.correspondence
