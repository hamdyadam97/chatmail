"""Why a WKA score is what it is (user decision of 2026-12-23, the report the
user sent as a model).

* «الخصم من النهائي» of an item = the points of the final score it cost:
  (100 − its percentage) × its share of the final, the share being its weight
  among the items counted beside it × its parent's share, down from the final
  (the departments are half of it when there is a visit). The losses of a
  node's children add up to the node's own loss, and all of them to 100 −
  the final.
* The sentences of each section: «لماذا X؟» (the calculation), «أكثر ما
  خفضه», «حقق النسبة الكاملة» and «خارج الحساب».

Arithmetic goes in a left-to-right isolate (U+2066 … U+2069) so it reads
the same in the browser and in the PDF.
"""
LRI, PDI = "\u2066", "\u2069"
TOP_REASONS = 7
MAX_TERMS = 8
EPS = 0.005


def math(expr: str) -> str:
    return f"{LRI}{expr}{PDI}"


def num(x) -> str:
    """A percentage without its sign: 87.5, 100."""
    if x is None:
        return "—"
    x = round(float(x), 1)
    return f"{int(x)}" if x == int(x) else f"{x:.1f}"


def pct(x) -> str:
    return "—" if x is None else f"{num(x)}%"


def loss_text(x) -> str:
    if x is None:
        return ""
    return "0" if x < EPS else f"-{x:.2f}"


def _fmt(x) -> str:
    from .wka import fmt

    return fmt(x)


def _count(n: int, one: str, two: str, many: str) -> str:
    if n == 1:
        return one
    if n == 2:
        return two
    return f"{n} {many}"


def counted(node) -> list[dict]:
    if node.get("status") == "off":
        return []
    return [k for k in node.get("children", []) if k["pct"] is not None and k["weight"] > 0]


def _is_rubric(kids) -> bool:
    return all(k.get("kind") == "score" and k.get("std") and k["weight"] == k["std"] for k in kids)


def calc(node, *, noun=("بند", "بندين", "بنود"), result=False, force=False) -> str:
    """How a node's percentage comes from its children."""
    kids = counted(node)
    if not kids:
        return node.get("formula") or "لا توجد بنود محسوبة"
    n = len(kids)
    if n == 1:
        return "بند واحد محسوب"
    vals = [k["pct"] for k in kids]
    tail = f" = {pct(node['pct'])}" if result else ""
    if len(set(vals)) == 1 and not force:
        return f"متوسط {_count(n, *noun)}، كلها {pct(vals[0])}"
    if _is_rubric(kids):
        got = sum(min(k["value"] or 0, k["std"]) for k in kids)
        return f"مجموع الدرجات {_fmt(got)} من {_fmt(sum(k['std'] for k in kids))}{tail}"
    same = len({k["weight"] for k in kids}) == 1
    if n > MAX_TERMS:
        return f"متوسط {'' if same else 'مرجّح لـ '}{_count(n, *noun)}" + (f" = {pct(node['pct'])}" if result else "")
    if same:
        return f"متوسط {_count(n, *noun)}: " + math("(" + " + ".join(num(v) for v in vals) + f") ÷ {n}{tail}")
    total = sum(k["weight"] for k in kids)
    terms = " + ".join(f"{num(k['pct'])}×{_fmt(k['weight'])}" for k in kids)
    return "متوسط مرجّح: " + math(f"({terms}) ÷ {_fmt(total)}{tail}")


def out_reason(k) -> str | None:
    """Why a child of a node is left out of its calculation (None = it counts)."""
    if "children" not in k and k.get("kind") in ("count", "info"):
        return None  # figures for information: shown on their own row
    if k.get("status") == "off":
        return "لا ينطبق على الفرع هذا الشهر"
    if k["weight"] <= 0:
        return "بنوده كلها للمعلومة" if "children" in k else "للمعلومة"
    if k["pct"] is not None:
        return None
    if k.get("status") == "no_target":
        return "لم يُحدَّد المستهدف"
    return k.get("formula") or "لا يوجد بعد"


def why(node) -> dict:
    kids = counted(node)
    losers = sorted((k for k in kids if (k.get("loss") or 0) >= EPS), key=lambda k: -k["loss"])[:2]
    out = []
    for k in node.get("children", []):
        reason = out_reason(k)
        if reason:
            out.append({"label": k["label"], "reason": reason})
    return {
        "calc": calc(node, noun=("محور", "محورين", "محاور"), result=True),
        "top": [{"label": k["label"], "pct": k["pct"], "loss": round(k["loss"], 2)} for k in losers],
        "full": [k["label"] for k in kids if k["pct"] >= 100],
        "out": out,
    }


def annotate(result) -> None:
    """Adds `share` and `loss` to every node and line of the final's tree, and
    `why` to every node."""
    def go(node, share):
        node["share"] = round(share, 6)
        node["loss"] = round((100 - node["pct"]) * share, 4) if node["pct"] is not None and share > 0 else None
        if "children" not in node:
            return
        kids = counted(node)
        total = sum(k["weight"] for k in kids)
        mine = {id(k) for k in kids}
        for k in node["children"]:
            go(k, share * k["weight"] / total if id(k) in mine and total else 0.0)
        node["why"] = why(node)

    final = result["final"]
    go(final, 1.0 if final["pct"] is not None else 0.0)


# --- what the report shows ------------------------------------------------------------------

def ref_of(ln) -> str:
    """«المتوقع» column: the target, the standard, the whole, or none."""
    kind = ln["kind"]
    if kind in ("target", "low"):
        return _fmt(ln["target"]) if ln["target"] else "—"
    if kind in ("std", "score"):
        return _fmt(ln["std"])
    if kind == "share":
        return _fmt(ln["whole"]) if ln.get("whole") is not None else "—"
    if kind == "late":
        return "0"
    return ""


def diff_of(ln) -> str:
    """«الفارق»: actual − expected (for expenses: expected − actual, so a plus
    is always the good side)."""
    if ln["status"] not in ("ok",) or ln["value"] is None:
        return ""
    a, kind = ln["value"], ln["kind"]
    if kind in ("target", "low"):
        ref = ln["target"]
    elif kind in ("std", "score"):
        ref = ln["std"]
    elif kind == "share":
        ref = ln.get("whole")
    elif kind == "late":
        return f"{_fmt(a)} يوم" if a else "0"
    else:
        return ""
    if ref is None:
        return ""
    d = (ref - a) if kind == "low" else (a - ref)
    if abs(d) < 1e-9:
        return "0"
    return ("+" if d > 0 else "-") + _fmt(abs(d))


def basis(ln) -> str:
    """«على أي أساس»: the line's rule in words."""
    kind, status, a = ln["kind"], ln["status"], ln["value"]
    if status == "info":
        return "رقم للعلم، لا يدخل في التقييم"
    if status == "off":
        return "لا ينطبق على الفرع هذا الشهر"
    if status in ("no_target", "none"):
        return f"خارج الحساب: {ln['formula']}"
    if status == "blank":
        return ln["formula"]
    if kind == "target":
        return f"{_fmt(a)} من {_fmt(ln['target'])} متوقعة"
    if kind == "low":
        t = ln["target"]
        return f"لم يتجاوز الحد {_fmt(t)}" if a <= t else f"تجاوز الحد {_fmt(t)}: " + math(f"{_fmt(t)} ÷ {_fmt(a)}")
    if kind == "std":
        return f"{_fmt(a)} من معيار شهري {_fmt(ln['std'])}"
    if kind == "share":
        return f"{_fmt(a)} من {_fmt(ln.get('whole'))}"
    if kind == "score":
        return f"{_fmt(a)} من {_fmt(ln['std'])} درجة"
    if kind == "late":
        return f"خصم {_fmt(ln['std'])}% عن كل يوم تأخير"
    if kind == "auto":
        return ln["formula"]
    return ln["formula"]


def _share_words(share: float) -> str:
    if abs(share - 0.5) < 1e-6:
        return "نصف"
    if abs(share - 1) < 1e-6:
        return "كامل"
    return f"{num(share * 100)}% من"


def reasons(result, limit=TOP_REASONS) -> list[dict]:
    """The lines that cost the final most, with where they are."""
    rows = []

    def go(node, path):
        for c in node.get("children", []):
            if "children" in c:
                go(c, path + [c["label"]])
            elif (c.get("loss") or 0) >= EPS:
                rows.append((c, path))

    go(result["final"], [])
    rows.sort(key=lambda r: -r[0]["loss"])
    out = []
    for ln, path in rows[:limit]:
        if ln["key"] == "visit_score":
            label, where = "الزيارة الإشرافية", "تقييم المدير التنفيذي"
            text = f"{ln['formula']}، ووزنها {_share_words(ln['share'])} التقييم النهائي"
        else:
            label, where = ln["label"], "، ".join(p for p in path if p not in ("تقييم الأقسام",))
            text = basis(ln)
        out.append({"key": ln["key"], "label": label, "path": where, "basis": text, "pct": ln["pct"],
                    "loss": round(ln["loss"], 2)})
    return out


def steps(result) -> dict:
    """«لماذا X؟ خطوات الحساب»: every department, then the departments, the
    visit and the final."""
    final = result["final"]
    depts = next(c for c in final["children"] if c["key"] == "depts")
    visit = next(c for c in final["children"] if c["key"] == "visit")
    row = lambda n, text: {"key": n["key"], "label": n["label"], "calc": text, "pct": n["pct"],  # noqa: E731
                           "loss": None if n.get("loss") is None else round(n["loss"], 2)}
    sections = [row(c, calc(c, noun=("محور", "محورين", "محاور")) if c["pct"] is not None
                    else (out_reason(c) or c["formula"])) for c in depts["children"]]
    vline = visit["children"][0] if visit["children"] else None
    if visit["pct"] is None:
        final_text = "بدون زيارة إشرافية: النهائي = تقييم الأقسام"
    else:
        final_text = calc(final, noun=("محور", "محورين", "محاور"), force=True)
    return {
        "sections": sections,
        "departments": row(depts, calc(depts, noun=("قسم", "قسمين", "أقسام"))),
        "visit": {**row(visit, vline["formula"] if vline else ""), "label": "الزيارة الإشرافية"},
        "final": {**row(final, final_text), "label": "التقييم النهائي"},
        "total_loss": round(100 - final["pct"], 2) if final["pct"] is not None else None,
    }


def legend(result) -> list[dict]:
    """«على أي أساس يُقيَّم كل بند؟» — each kind of item, with an example from
    this month when there is one."""
    lines_ = [n for n in _walk(result["final"]) if "children" not in n]
    nodes = [n for n in _walk(result["final"]) if "children" in n]

    def example(kind):
        for ln in sorted(lines_, key=lambda x: x["key"] == "visit_score"):
            if ln["kind"] == kind and ln["status"] == "ok":
                return f"{ln['label']}: {basis(ln)} = {pct(ln['pct'])}"
        return ""

    rubric = next((n for n in nodes if counted(n) and _is_rubric(counted(n))), None)
    late = next((ln for ln in lines_ if ln["kind"] == "late"), None)
    info = next((ln for ln in _walk(result["final"]) if "children" not in ln and ln["kind"] in ("count", "info")
                 and ln["value"] is not None), None)
    return [
        {"kind": "بند له متوقع", "rule": "الفعلي ÷ المتوقع، وبحد أقصى 100%", "example": example("target")},
        {"kind": "المصاريف والرواتب", "rule": "100% إذا لم تتجاوز المتوقع، وإلا المتوقع ÷ الفعلي",
         "example": example("low")},
        {"kind": "إغلاق الشهر",
         "rule": f"خصم {_fmt(late['std']) if late else 10}% عن كل يوم تأخير", "example": example("late")},
        {"kind": "عدد من إجمالي", "rule": "المنجز ÷ الإجمالي", "example": example("share")},
        {"kind": "درجة تقييم", "rule": "الدرجة ÷ الدرجة الكاملة للبند", "example": example("score")},
        {"kind": "معيار ثابت", "rule": "الفعلي ÷ المعيار الشهري", "example": example("std")},
        {"kind": "من النظام", "rule": "يحسبها النظام تلقائيًا من السجلات", "example": example("auto")},
        {"kind": "متوسط مرجّح", "rule": "مجموع الدرجات ÷ مجموع الدرجات الكاملة",
         "example": f"{rubric['label']}: {calc(rubric)} = {pct(rubric['pct'])}" if rubric else ""},
        {"kind": "للمعلومة", "rule": "رقم للعلم فقط، لا يرفع التقييم ولا يخفضه",
         "example": f"{info['label']}: {_fmt(info['value'])}" if info else ""},
        {"kind": "خارج الحساب", "rule": "لا ينطبق، أو بلا مستهدف، أو إجماليه صفر: يخرج ويتوزع وزنه على الباقي",
         "example": ""},
    ]


def _walk(node):
    yield node
    for c in node.get("children", []):
        yield from _walk(c)


def explain(result) -> dict:
    """Everything the page and the report show beside the tree."""
    return {"steps": steps(result), "reasons": reasons(result)}

