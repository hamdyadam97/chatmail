"""The signed WKA report: the month's evaluation as a right-to-left A4 PDF,
laid out after the model the user sent (2026-12-23):

1. The branch and month, the scores band, «لماذا X؟ خطوات الحساب» (every
   department, the departments, the visit and the final, each with what it
   cost the final) and «أكثر الأسباب التي خفضت التقييم».
2. «على أي أساس يُقيَّم كل بند؟» with examples from the month, and the
   branch's figures.
3. One page per department: the calculation, what lowered it, what scored
   full and what was left out, then every item with its actual, expected,
   difference, percentage, rule and «الخصم من النهائي».
4. The recorded supervisory visits (dates and scores, not the minutes) and the
   template's «تعهد مسؤول الفرع» filled in with the manager's name, the branch
   and the date, stamped with the manager's saved signature.

IBM Plex Sans Arabic, shaped by HarfBuzz (uharfbuzz), so the text copies and
searches as written (except that a reader may swap the letters of a ligature
such as «لا» when copying). fpdf2's bidi splits a number from its «%» or sign,
so each number goes in its own left-to-right isolate."""
import io
import re
from pathlib import Path

from . import wka_explain as ex

FONTS = Path(__file__).resolve().parent / "fonts"
REGULAR = FONTS / "IBMPlexSansArabic_400Regular.ttf"
BOLD = FONTS / "IBMPlexSansArabic_700Bold.ttf"

M = 14.0
NAVY = (23, 48, 77)
BLUE = (44, 108, 176)
CREAM = (250, 243, 226)
GROUP = (231, 237, 246)
RULE = (222, 226, 233)
INK = (28, 33, 40)
MUTED = (112, 118, 128)
LIGHT = (200, 212, 228)
RED = (186, 36, 36)
GOLD = (160, 112, 16)
WHITE = (255, 255, 255)
MONTHS = ("يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر",
          "ديسمبر")

PLEDGE = (
    "أتعهد أنا الموقّع أدناه أ/ {name} مسؤول فرع {branch} أن ما ورد في هذا التقرير قد تم الاطلاع عليه ومراجعته "
    "والتأكد من صحته، وأن ما جاء في بند المالية وبند التدريب وبند الزيارات الخارجية وبند الموارد البشرية وبند "
    "التسويق وبند شؤون التدريب وبند المشاريع الخارجية صحيح، وقد تم التأكد من صحة عقود وتعهدات الطلاب وتسليمها "
    "لإدارة التدريب، وذلك حتى تاريخ {date}. وفي حال وجود أي مخالفات أو إيقاف الإشراف أتحمل المسؤولية كاملة، "
    "كما يحق لإدارة المعهد حجب المكافأة الشهرية."
)

_NUM = re.compile(r"(?<![A-Za-z\d])[-+]?\d(?:[\d,./:]*\d)?%?")
_ARABIC = re.compile(r"[\u0600-\u06FF]")
_TOKEN = re.compile(r"\u2066[^\u2069]*\u2069\S*|\S+")


def _t(text) -> str:
    """Text as fpdf2 should lay it out right to left: a run without Arabic is
    one left-to-right isolate; otherwise every number is one (it keeps its sign
    and «%», and the «=» or «+» between two numbers still follows the sentence)."""
    text = str(text if text is not None else "")
    if not text.strip():
        return text
    if not _ARABIC.search(text):
        return ex.LRI + text + ex.PDI
    return _NUM.sub(lambda m: ex.LRI + m.group(0) + ex.PDI, text)


def _balance(lines: list[str]) -> list[str]:
    """An isolate cut by a line break is closed on its line and reopened on the next."""
    out, inside = [], False
    for ln in lines:
        s = (ex.LRI if inside else "") + ln
        depth = 0
        for ch in s:
            if ch == ex.LRI:
                depth += 1
            elif ch == ex.PDI and depth:
                depth -= 1
        inside = depth > 0
        out.append(s + ex.PDI * depth)
    return out


def month_label(month) -> str:
    return f"{MONTHS[month.month - 1]} {month.year}"


def pledge_text(*, name: str, branch: str, date: str) -> str:
    return PLEDGE.format(name=name, branch=branch, date=date)


def lh(size: float) -> float:
    return size * 0.47


def build(*, wka, result, visits, signer_name: str, signature_png: bytes | None, when: str, date: str,
          reference: str, version: int, trial: bool) -> bytes:
    from fpdf import FPDF

    from .wka import fmt, scores

    pdf = FPDF(unit="mm", format="A4")
    pdf.set_auto_page_break(False)
    pdf.set_margins(M, M, M)
    pdf.add_font("Plex", "", str(REGULAR))
    pdf.add_font("Plex", "B", str(BOLD))
    pdf.set_text_shaping(use_shaping_engine=True, direction="rtl")
    W = pdf.w - 2 * M
    RIGHT = pdf.w - M
    bottom = pdf.h - M - 7
    month = month_label(wka.month)
    steps = ex.steps(result)
    sc = scores(result)

    # --- primitives ------------------------------------------------------------------------------
    def font(size, bold=False, color=INK):
        pdf.set_font("Plex", "B" if bold else "", size)
        pdf.set_text_color(*color)

    def width(text) -> float:
        return pdf.get_string_width(_t(text))

    def wrap(text, w, first=None) -> list[str]:
        """Logical lines that fit `w` (the first one `first`), in the current font."""
        out = []
        for para in str(text if text is not None else "").split("\n"):
            line = ""
            words = []
            for tok in _TOKEN.findall(para):  # a formula moves to the next line whole, if it fits there
                words += tok.split(" ") if " " in tok and width(tok) > w - 0.5 else [tok]
            for word in words:
                cand = f"{line} {word}" if line else word
                limit = first if (first is not None and not out) else w
                if line and width(cand) > limit - 0.5:
                    out.append(line)
                    line = word
                else:
                    line = cand
            out.append(line)
        return _balance(out or [""])

    def put(x, y, w, h, text, align="R"):
        pdf.set_xy(x, y)
        pdf.cell(w, h, _t(text), align=align)

    def ensure(height) -> bool:
        if pdf.get_y() + height > bottom:
            pdf.add_page()
            pdf.set_y(M)
            return True
        return False

    def heading(text, *, gap=3.0):
        ensure(18)
        pdf.set_y(pdf.get_y() + gap)
        font(13, True, NAVY)
        y = pdf.get_y()
        put(M, y, W, 7, text)
        pdf.set_draw_color(*NAVY)
        pdf.set_line_width(0.5)
        pdf.line(M, y + 8, RIGHT, y + 8)
        pdf.set_line_width(0.2)
        pdf.set_y(y + 9.5)

    def cell(v) -> dict:
        return v if isinstance(v, dict) else {"t": "" if v is None else str(v)}

    def table(cols, rows, header=None, *, size=8.5, pad=1.7):
        """`cols`: widths (mm) and alignments from the right; each row: {"cells",
        "fill", "color", "bold"}; a cell is text or {"t", "b", "c", "s", "sub", "i"}."""
        widths = [c[0] for c in cols]
        rest = W - sum(w for w in widths if w)
        widths = [w or rest for w in widths]

        def layout(row):
            out, h = [], 0.0
            for (_, align), w, raw in zip(cols, widths, row["cells"]):
                c = cell(raw)
                s = c.get("s", size)
                bold = c.get("b", row.get("bold", False))
                font(s, bold)
                inner = w - 2.4 - c.get("i", 0)
                lines = wrap(c["t"], inner) if c["t"] else []
                sub = []
                if c.get("sub"):
                    font(s - 1.2)
                    sub = wrap(c["sub"], inner)
                ch = len(lines) * lh(s) + len(sub) * lh(s - 1.2)
                out.append((c, align, w, lines, sub, s, bold))
                h = max(h, ch)
            return out, h + 2 * pad

        def draw(row, laid, h):
            y = pdf.get_y()
            if row.get("fill"):
                pdf.set_fill_color(*row["fill"])
                pdf.rect(M, y, W, h, style="F")
            x = RIGHT
            for c, align, w, lines, sub, s, bold in laid:
                x -= w
                ch = len(lines) * lh(s) + len(sub) * lh(s - 1.2)
                ty = y + (h - ch) / 2
                font(s, bold, c.get("c", row.get("color", INK)))
                indent = c.get("i", 0)
                for ln in lines:
                    put(x + 1.2, ty, w - 2.4 - indent, lh(s), ln, align)
                    ty += lh(s)
                font(s - 1.2, False, MUTED if not row.get("fill") or row["fill"] != NAVY else LIGHT)
                for ln in sub:
                    put(x + 1.2, ty, w - 2.4 - indent, lh(s - 1.2), ln, align)
                    ty += lh(s - 1.2)
            if row.get("fill") != NAVY:
                pdf.set_draw_color(*RULE)
                pdf.line(M, y + h, RIGHT, y + h)
            pdf.set_y(y + h)

        def draw_header():
            hrow = {"cells": [{"t": t, "c": MUTED} for t in header]}
            laid, h = layout(hrow)
            draw(hrow, laid, h)
            pdf.set_draw_color(*NAVY)
            pdf.set_line_width(0.4)
            pdf.line(M, pdf.get_y(), RIGHT, pdf.get_y())
            pdf.set_line_width(0.2)

        if header:
            ensure(24)
            draw_header()
        for row in rows:
            laid, h = layout(row)
            if ensure(h + row.get("keep", 0)) and header:
                draw_header()
            draw(row, laid, h)

    def note(text, *, size=8.5, color=MUTED, gap=1.5):
        font(size, False, color)
        for ln in wrap(text, W):
            ensure(lh(size) + 0.6)
            put(M, pdf.get_y(), W, lh(size) + 0.6, ln)
            pdf.set_y(pdf.get_y() + lh(size) + 0.6)
        pdf.set_y(pdf.get_y() + gap)

    def loss_cell(x, *, on_dark=False, bold=True) -> dict:
        text = ex.loss_text(x)
        if on_dark:
            return {"t": text, "b": True, "c": WHITE, "a": "L"}
        return {"t": text, "b": bold and text not in ("", "0"), "c": RED if text not in ("", "0") else MUTED}

    def pct_cell(x, *, bold=False, color=INK) -> dict:
        return {"t": ex.pct(x), "b": bold, "c": RED if x == 0 else color}

    # --- 1. the summary ------------------------------------------------------------------------------
    pdf.add_page()
    font(10, True, BLUE)
    put(M, M, W, 6, "قياس وتقييم أداء فرع - WKA")
    font(24, True, NAVY)
    put(M + 70, M + 6, W - 70, 12, wka.branch.name)
    font(11, False, INK)
    put(M + 70, M + 19, W - 70, 6, f"{wka.branch.institute.name} - تقييم شهر {month}")

    def pair(y, label, value, *, bold_value=True, color=INK, x=M, w=62):
        font(9, False, MUTED)
        lw = width(label + " ")
        put(x + w - lw, y, lw, 5, label)
        font(9, bold_value, color)
        put(x, y, w - lw, 5, value)

    pair(M + 1, "المرجع", reference)
    pair(M + 6, "النسخة", str(version), bold_value=False)
    pair(M + 11, "تاريخ التوقيع:", when, bold_value=False)
    if trial:
        font(9, True, GOLD)
        put(M, M + 16, 62, 5, "تجريبي - أرقام للعرض فقط")

    # the scores band
    y = M + 30
    band_h = 27.0
    pdf.set_fill_color(*NAVY)
    pdf.rect(M, y, W, band_h, style="F")
    hero = 58.0
    pdf.set_fill_color(*BLUE)
    pdf.rect(RIGHT - hero, y, hero, band_h, style="F")
    font(9.5, False, WHITE)
    put(RIGHT - hero + 3, y + 3, hero - 7, 5, "التقييم النهائي للفرع")
    font(30, True, WHITE)
    put(RIGHT - hero + 3, y + 9, hero - 7, 14, ex.pct(sc["final"]))
    col = RIGHT - hero
    for label, value in (("تقييم الأقسام", ex.pct(sc["departments"])),
                         ("الزيارة الإشرافية", ex.pct(sc["visit"]) if sc["visit"] is not None else "بدون زيارة")):
        font(9.5, False, LIGHT)
        put(col - 38, y + 5, 34, 5, label)
        font(19 if sc["visit"] is not None or label != "الزيارة الإشرافية" else 12, True, WHITE)
        put(col - 38, y + 11, 34, 10, value)
        col -= 38
    final_node = result["final"]
    if sc["visit"] is None:
        formula = "بدون زيارة إشرافية: النهائي = تقييم الأقسام"
    else:
        formula = ex.calc(final_node, noun=("محور", "محورين", "محاور"), result=True, force=True)
    font(8.5, False, LIGHT)
    lines = wrap(formula, col - M - 6)
    ty = y + 8
    for ln in lines[:3]:
        put(M + 3, ty, col - M - 6, 5, ln)
        ty += 5
    put(M + 3, ty, col - M - 6, 5, "كل نسبة سقفها 100%")
    pdf.set_y(y + band_h + 2)

    # «لماذا X؟»
    heading(f"لماذا {ex.pct(sc['final'])}؟ خطوات الحساب")
    rows = [{"cells": [{"t": r["label"], "b": True}, {"t": r["calc"], "c": INK}, pct_cell(r["pct"], bold=True),
                       loss_cell(r["loss"])]} for r in steps["sections"]]
    for key in ("departments", "visit"):
        r = steps[key]
        rows.append({"fill": GROUP, "cells": [{"t": r["label"], "b": True}, {"t": r["calc"], "b": True},
                                              pct_cell(r["pct"], bold=True), loss_cell(r["loss"])]})
    r = steps["final"]
    total = steps["total_loss"]
    rows.append({"fill": NAVY, "color": WHITE, "bold": True,
                 "cells": [r["label"], r["calc"], ex.pct(r["pct"]), loss_cell(total, on_dark=True)]})
    table([(36, "R"), (0, "R"), (20, "R"), (24, "L")], rows, ["الخطوة", "الحساب", "النتيجة", "الخصم من النهائي"])

    heading("أكثر الأسباب التي خفضت التقييم", gap=6)
    reasons = ex.reasons(result)
    if reasons:
        table([(58, "R"), (0, "R"), (20, "R"), (24, "L")],
              [{"cells": [{"t": r["label"], "b": True, "sub": r["path"]}, r["basis"], pct_cell(r["pct"]),
                          loss_cell(r["loss"])]} for r in reasons],
              ["السبب", "على أي أساس", "النسبة", "الخصم من النهائي"])
    else:
        note("لا توجد بنود خفضت التقييم هذا الشهر.", size=9.5)
    if total is not None:
        pdf.set_y(pdf.get_y() + 2)
        note(f"الخصم من النهائي = عدد النقاط التي فقدها التقييم النهائي بسبب هذا البند وحده. مجموع كل الخصومات "
             f"{total:.2f} نقطة، وهي الفرق بين 100% و{ex.pct(sc['final'])}.")

    # --- 2. the rules and the branch ---------------------------------------------------------------------
    pdf.add_page()
    pdf.set_y(M - 3)
    heading("على أي أساس يُقيَّم كل بند؟")
    table([(34, "R"), (66, "R"), (0, "R")],
          [{"cells": [{"t": r["kind"], "b": True}, r["rule"], {"t": r["example"], "c": MUTED}]}
           for r in ex.legend(result)],
          ["نوع البند", "طريقة الحساب", "مثال من هذا التقرير"])
    heading(result["info"]["label"], gap=8)
    figures = [c for c in result["info"]["children"] if "children" not in c]
    grid = []
    for i in range(0, len(figures), 2):
        pair_ = figures[i:i + 2] + [None] * (2 - len(figures[i:i + 2]))
        cells = []
        for f in pair_:
            cells += [f["label"] if f else "", {"t": fmt(f["value"]) if f and f["value"] is not None else
                                                     ("—" if f else ""), "b": True}]
        grid.append({"cells": cells})
    table([(62, "R"), (25, "C"), (70, "R"), (0, "C")], grid, size=9)

    # --- 3. the departments ---------------------------------------------------------------------------------
    COLS = [(50, "R"), (19, "C"), (19, "C"), (17, "C"), (15, "C"), (0, "R"), (17, "L")]
    HEAD = ["البند", "الفعلي", "المتوقع", "الفارق", "النسبة", "على أي أساس", "الخصم من النهائي"]

    def line_row(ln, depth) -> dict:
        status, kind = ln["status"], ln["kind"]
        info = status == "info"
        color = MUTED if info else INK
        if kind == "auto":
            actual = "من النظام"
        elif ln["value"] is None:
            actual = "—" if not info else ""
        else:
            actual = fmt(ln["value"])
        if info:
            p = {"t": "-", "c": MUTED}
        elif status in ("off", "no_target", "none"):
            p = {"t": "—", "c": MUTED}
        else:
            p = pct_cell(ln["pct"])
        return {"cells": [{"t": ln["label"], "c": color, "i": depth * 3}, {"t": actual, "c": color},
                          ex.ref_of(ln) if not info else "", ex.diff_of(ln), p,
                          {"t": ex.basis(ln), "c": MUTED, "s": 7.8}, loss_cell(ln.get("loss"))]}

    def group_row(node, depth) -> dict:
        if node["status"] == "off":
            p, text = {"t": "لا ينطبق", "c": MUTED}, "لا ينطبق على الفرع هذا الشهر"
        elif node["weight"] <= 0:
            p, text = {"t": "—", "c": MUTED}, "كل البنود للمعلومة"
        else:
            p = pct_cell(node["pct"], bold=True, color=NAVY)
            text = ex.calc(node) if node["pct"] is not None else (node["formula"] or "")
        return {"fill": GROUP, "keep": 8, "cells": [{"t": node["label"], "b": True, "c": NAVY, "i": depth * 3}, "", "", "", p,
                                         {"t": text, "c": MUTED, "s": 7.8}, loss_cell(node.get("loss"))]}

    def rows_of(node, depth=0) -> list[dict]:
        out = []
        for c in node["children"]:
            if "children" in c:
                out.append(group_row(c, depth))
                if c["status"] != "off":
                    out += rows_of(c, depth + 1)
            else:
                out.append(line_row(c, depth))
        return out

    def why_box(sec):
        w = sec.get("why") or {}
        items = []
        if sec["status"] == "off":
            items.append(("", "لا ينطبق على الفرع هذا الشهر."))
        elif sec["pct"] is None:
            items.append(("", (sec["formula"] or "لا توجد بنود محسوبة") + "."))
        else:
            items.append((f"لماذا {ex.pct(sec['pct'])}؟", w.get("calc", "") + "."))
            if w.get("top"):
                parts = [f"{t['label']} ({ex.pct(t['pct'])}) خصم {t['loss']:.2f} نقطة" for t in w["top"]]
                items.append(("أكثر ما خفضه:", "، و".join(parts) + " من التقييم النهائي."))
            if w.get("full"):
                items.append(("حقق النسبة الكاملة:", "، ".join(w["full"]) + "."))
        if w.get("out"):
            items.append(("خارج الحساب:", "؛ ".join(f"{o['label']}: {o['reason']}" for o in w["out"]) + "."))
        size, inner = 9.5, W - 8
        laid = []
        for prefix, text in items:
            font(size, True)
            pw = width(prefix + " ") if prefix else 0
            font(size)
            laid.append((prefix, pw, wrap(text, inner, first=inner - pw)))
        h = sum(len(x[2]) for x in laid) * (lh(size) + 1.2) + 6
        y = pdf.get_y()
        pdf.set_fill_color(*CREAM)
        pdf.rect(M, y, W, h, style="F")
        ty = y + 3
        for prefix, pw, lines in laid:
            if prefix:
                font(size, True)
                put(RIGHT - 4 - pw, ty, pw, lh(size) + 1.2, prefix)
            font(size)
            for i, ln in enumerate(lines):
                off = pw if i == 0 else 0
                put(M + 4, ty, inner - off, lh(size) + 1.2, ln)
                ty += lh(size) + 1.2
        pdf.set_y(y + h + 3)

    depts = next(c for c in result["final"]["children"] if c["key"] == "depts")
    for sec in depts["children"]:
        pdf.add_page()
        y = M
        pdf.set_fill_color(*NAVY)
        pdf.rect(M, y, W, 13, style="F")
        font(15, True, WHITE)
        put(M + 50, y + 2.5, W - 54, 8, sec["label"])
        font(17, True, WHITE)
        put(M + 4, y + 2, 45, 9, ex.pct(sec["pct"]) if sec["status"] != "off" else "لا ينطبق", "L")
        pdf.set_y(y + 13)
        why_box(sec)
        rows = rows_of(sec) if sec["status"] != "off" else []
        rows.append({"fill": NAVY, "color": WHITE, "bold": True,
                     "cells": [f"نتيجة {sec['label']}", "", "", "", ex.pct(sec["pct"]),
                               {"t": "مجموع خصومات القسم", "b": False, "c": LIGHT, "s": 7.8},
                               loss_cell(sec.get("loss"), on_dark=True)]})
        table(COLS, rows, HEAD, size=8.2, pad=1.5)

    # --- 4. the visits and the pledge -----------------------------------------------------------------
    if pdf.get_y() > pdf.h * 0.5:
        pdf.add_page()
        pdf.set_y(M - 3)
    else:
        pdf.set_y(pdf.get_y() + 4)
    visit = next(c for c in result["final"]["children"] if c["key"] == "visit")
    heading(visit["label"])
    if visits:
        table([(55, "R"), (40, "R"), (40, "R"), (0, "R")],
              [{"cells": [v["when"], "عن بُعد" if v["mode"] == "remote" else "حضوري",
                          {"t": f"{fmt(v['score'])} من 100", "b": True},
                          {"confirmed": "أكّد المحضر", "commented": "علّق على المحضر"}.get(v["response"], "لم يرد")]}
               for v in visits],
              ["الموعد", "النوع", "التقييم", "رد مدير الفرع"], size=9)
    if visit["pct"] is not None and visit.get("loss") is not None:
        share = visit["share"]
        words = "نصف" if abs(share - 0.5) < 1e-6 else f"{ex.num(share * 100)}% من"
        lost = 100 - visit["pct"]
        note(f"وزن الزيارة {words} التقييم النهائي، فخصمت "
             + ex.math(f"{ex.num(lost)} × {ex.num(share * 100)}% = {visit['loss']:.2f}") + " نقطة من النهائي.",
             size=9)
    else:
        note("لا توجد زيارة إشرافية مسجلة بمحضر وتقييم هذا الشهر، فالتقييم النهائي = تقييم الأقسام.", size=9)

    heading("تعهد مسؤول الفرع", gap=5)
    note(pledge_text(name=signer_name, branch=wka.branch.name, date=date), size=10, color=INK, gap=4)
    ensure(48)
    y = pdf.get_y()
    box_w, box_h = 78.0, 28.0
    x = RIGHT - box_w
    font(9.5, False, INK)
    put(x, y, box_w, 5, "التوقيع الإلكتروني")
    pdf.set_draw_color(*MUTED)
    pdf.set_dash_pattern(dash=1, gap=1)
    pdf.rect(x, y + 6, box_w, box_h)
    pdf.set_dash_pattern()
    if signature_png:
        pdf.image(io.BytesIO(signature_png), x=x + 8, y=y + 8, w=box_w - 16, h=box_h - 4, keep_aspect_ratio=True)
    font(10, True, INK)
    put(x, y + box_h + 7, box_w, 6, signer_name)
    font(8.5, False, MUTED)
    put(x, y + box_h + 13, box_w, 5, "مسؤول الفرع")
    for i, (label, value) in enumerate((("المرجع", reference), ("تاريخ التوقيع", when))):
        font(9.5, False, MUTED)
        put(x - 70, y + 6 + i * 13, 60, 5, label)
        font(10, True, INK)
        put(x - 70, y + 11 + i * 13, 60, 6, value)
    pdf.set_y(y + box_h + 20)

    pages = pdf.page_no()
    for n in range(1, pages + 1):
        pdf.page = n
        # fpdf2 skips selecting a font it thinks is current — but this page may have ended in another one.
        font(7.5, True, MUTED)
        font(7, False, MUTED)
        font(7.5, False, MUTED)
        put(M + W / 2, pdf.h - M + 1, W / 2, 5, f"{wka.branch.name} - {month}" + (" - تجريبي" if trial else ""))
        put(M, pdf.h - M + 1, W / 2, 5, f"صفحة {n} من {pages}", "L")
    return bytes(pdf.output())
