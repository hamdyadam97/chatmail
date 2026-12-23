"""The signed WKA report (phase 3): the month's evaluation as a right-to-left
A4 PDF — the scores, every section with its figures, percentages and formulas,
the recorded supervisory visits (dates and scores, not the minutes) — and, at
the end, the template's «تعهد مسؤول الفرع» filled in with the manager's name,
the branch and the date, stamped with the manager's saved signature."""
import io
import re

from apps.approvals.signing import FONT_PATH, _ar

MARGIN = 12.0
LINE_H = 4.6
HEAD_FILL = (31, 58, 104)
BAND_FILL = (226, 232, 244)
SUB_FILL = (243, 245, 249)
MONTHS = ("يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر",
          "ديسمبر")

PLEDGE = (
    "أتعهد أنا الموقّع أدناه أ/ {name} مسؤول فرع {branch} أن ما ورد في هذا التقرير قد تم الاطلاع عليه ومراجعته "
    "والتأكد من صحته، وأن ما جاء في بند المالية وبند التدريب وبند الزيارات الخارجية وبند الموارد البشرية وبند "
    "التسويق وبند شؤون التدريب وبند المشاريع الخارجية صحيح، وقد تم التأكد من صحة عقود وتعهدات الطلاب وتسليمها "
    "لإدارة التدريب، وذلك حتى تاريخ {date}. وفي حال وجود أي مخالفات أو إيقاف الإشراف أتحمل المسؤولية كاملة، "
    "كما يحق لإدارة المعهد حجب المكافأة الشهرية."
)


_SWAP = str.maketrans("()", ")(")
_PCT = re.compile(r"%(\d[\d.,]*)")


def _t(text: str) -> str:
    """Shaped right-to-left text as fpdf draws it: brackets mirrored and the
    percent sign kept after its number («40%», not «%40»)."""
    return _PCT.sub(r"\1%", _ar(str(text or "").translate(_SWAP)))


def month_label(month) -> str:
    return f"{MONTHS[month.month - 1]} {month.year}"


def pledge_text(*, name: str, branch: str, date: str) -> str:
    return PLEDGE.format(name=name, branch=branch, date=date)


def _pct(v) -> str:
    if v is None:
        return "—"
    return f"{int(v)}%" if v == int(v) else f"{v:.1f}%"


def build(*, wka, result, visits, signer_name: str, signature_png: bytes | None, when: str, date: str,
          reference: str, version: int, trial: bool) -> bytes:
    from fpdf import FPDF

    from .wka import fmt, scores

    pdf = FPDF(unit="mm", format="A4")
    pdf.set_auto_page_break(False)
    pdf.set_margins(MARGIN, MARGIN, MARGIN)
    pdf.add_font("Amiri", fname=str(FONT_PATH))
    usable = pdf.w - 2 * MARGIN
    bottom = pdf.h - MARGIN - 8

    def wrap(text: str, width: float) -> list[str]:
        """Logical lines (then shaped one by one) that fit `width`."""
        out = []
        for para in str(text or "").split("\n"):
            words, line = para.split(), ""
            for word in words:
                trial_line = f"{line} {word}".strip()
                if line and pdf.get_string_width(_t(trial_line)) > width - 2:
                    out.append(line)
                    line = word
                else:
                    line = trial_line
            out.append(line)
        return out or [""]

    def ensure(height: float) -> None:
        if pdf.get_y() + height > bottom:
            pdf.add_page()

    def row(values, widths, *, size=9, fill=None, color=(25, 25, 25), bold_line=False):
        pdf.set_font("Amiri", size=size)
        cols = [usable * w for w in widths]
        wrapped = [wrap(v, w) for v, w in zip(values, cols)]
        height = max(len(x) for x in wrapped) * LINE_H + 1.6
        ensure(height)
        y = pdf.get_y()
        if fill:
            pdf.set_fill_color(*fill)
            pdf.rect(MARGIN, y, usable, height, style="F")
        pdf.set_text_color(*color)
        x = pdf.w - MARGIN
        for lines, w in zip(wrapped, cols):
            x -= w
            for i, ln in enumerate(lines):
                pdf.set_xy(x, y + 0.8 + i * LINE_H)
                pdf.cell(w - 1, LINE_H, _t(ln), align="R")
        pdf.set_draw_color(*(HEAD_FILL if bold_line else (225, 228, 235)))
        pdf.line(MARGIN, y + height, pdf.w - MARGIN, y + height)
        pdf.set_xy(MARGIN, y + height)
        pdf.set_text_color(25, 25, 25)

    def text_block(text: str, *, size=10, color=(25, 25, 25), gap=1.0):
        pdf.set_font("Amiri", size=size)
        for ln in wrap(text, usable):
            ensure(LINE_H + 1.2)
            pdf.set_text_color(*color)
            pdf.set_x(MARGIN)
            pdf.cell(usable, LINE_H + 1.2, _t(ln), align="R", new_x="LMARGIN", new_y="NEXT")
        pdf.set_text_color(25, 25, 25)
        pdf.ln(gap)

    COLS = (0.36, 0.11, 0.13, 0.10, 0.30)
    HEAD = ("البند", "الفعلي", "المتوقع / المعيار", "النسبة", "المعادلة")

    def line_cells(ln) -> list[str]:
        kind = ln["kind"]
        value = "" if ln["value"] is None else fmt(ln["value"])
        if kind in ("target", "low"):
            ref = fmt(ln["target"]) if ln["target"] else "—"
        elif kind == "std":
            ref = f"المعيار {fmt(ln['std'])}"
        elif kind == "score":
            ref = f"من {fmt(ln['std'])}"
        elif kind == "late":
            ref = f"خصم {fmt(ln['std'])}% لليوم"
        elif kind == "auto":
            ref, value = "من النظام", ""
        else:
            ref = ""
        if ln["status"] == "info":
            pct = "للمعلومة"
        elif ln["status"] in ("off", "no_target", "none"):
            pct = "خارج الحساب"
        else:
            pct = _pct(ln["pct"])
        return [ln["label"], value or ("—" if kind not in ("auto",) else ""), ref, pct, ln["formula"]]

    def node_rows(node, depth=0):
        for c in node["children"]:
            if "children" in c:
                label = ("— " * depth) + c["label"]
                row([label, "", "", _pct(c["pct"]) if c["status"] != "off" else "لا ينطبق", c["formula"]], COLS,
                    size=9, fill=SUB_FILL)
                if c["status"] != "off":
                    node_rows(c, depth + 1)
            else:
                row(line_cells(c), COLS, size=8.5)

    def section(node, *, with_pct=True):
        ensure(10 + LINE_H * 4)
        pdf.ln(2)
        title = node["label"] + (f" — {_pct(node['pct'])}" if with_pct and node["status"] != "off" else "")
        if node["status"] == "off":
            title += " — لا ينطبق"
        row([title, node.get("formula", "") if with_pct else ""], (0.55, 0.45), size=11, fill=BAND_FILL,
            color=HEAD_FILL, bold_line=True)
        row(list(HEAD), COLS, size=8.5, fill=HEAD_FILL, color=(255, 255, 255))
        node_rows(node)

    # --- the first page --------------------------------------------------------------------------
    pdf.add_page()
    pdf.set_font("Amiri", size=16)
    pdf.set_text_color(*HEAD_FILL)
    pdf.cell(usable, 9, _t("قياس وتقييم أداء فرع — WKA"), align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.set_text_color(25, 25, 25)
    text_block(f"{wka.branch.institute.name} — {wka.branch.name} — تقييم شهر {month_label(wka.month)}", size=12,
               gap=0)
    text_block(f"النسخة {version} — المرجع {reference} — وُقّع {when}" + (" — تجريبي" if trial else ""), size=9,
               color=(90, 90, 90), gap=2)

    sc = scores(result)
    visit_text = _pct(sc["visit"]) if sc["visit"] is not None else "بدون زيارة إشرافية"
    row(["التقييم النهائي للفرع", "تقييم الأقسام", "الزيارة الإشرافية"], (0.34, 0.33, 0.33), size=9,
        fill=HEAD_FILL, color=(255, 255, 255))
    row([_pct(sc["final"]), _pct(sc["departments"]), visit_text], (0.34, 0.33, 0.33), size=14, bold_line=True)
    text_block("التقييم النهائي = (تقييم الأقسام + تقييم الزيارة الإشرافية) ÷ 2، ولو لا توجد زيارة مسجلة في الشهر "
               "فالنهائي = تقييم الأقسام. كل نسبة سقفها 100%.", size=8.5, color=(90, 90, 90), gap=1)

    section(result["info"], with_pct=False)
    depts = next(c for c in result["final"]["children"] if c["key"] == "depts")
    for sec in depts["children"]:
        section(sec)

    # --- the supervisory visits ------------------------------------------------------------------------
    ensure(30)
    pdf.ln(2)
    row([f"الزيارة الإشرافية من المدير التنفيذي — {visit_text}", ""], (0.55, 0.45), size=11, fill=BAND_FILL,
        color=HEAD_FILL, bold_line=True)
    if visits:
        vcols = (0.34, 0.16, 0.14, 0.36)
        row(["الموعد", "النوع", "التقييم", "رد مدير الفرع"], vcols, size=8.5, fill=HEAD_FILL, color=(255, 255, 255))
        for v in visits:
            answer = {"confirmed": "أكّد المحضر", "commented": "علّق على المحضر"}.get(v["response"], "لم يرد")
            row([v["when"], "عن بُعد" if v["mode"] == "remote" else "حضوري", f"{fmt(v['score'])} من 100", answer],
                vcols, size=9)
    else:
        text_block("لا توجد زيارة إشرافية مسجلة بمحضر وتقييم هذا الشهر.", size=9, color=(90, 90, 90))

    # --- the pledge -----------------------------------------------------------------------------------
    ensure(70)
    pdf.ln(4)
    row(["تعهد مسؤول الفرع"], (1.0,), size=12, fill=BAND_FILL, color=HEAD_FILL, bold_line=True)
    pdf.ln(1)
    text_block(pledge_text(name=signer_name, branch=wka.branch.name, date=date), size=11, gap=3)
    ensure(36)
    y = pdf.get_y()
    box_w = 70.0
    x = pdf.w - MARGIN - box_w
    pdf.set_draw_color(*HEAD_FILL)
    pdf.rect(x, y, box_w, 34)
    pdf.set_font("Amiri", size=9)
    pdf.set_xy(x, y + 1)
    pdf.cell(box_w - 2, 5, _t("التوقيع الإلكتروني"), align="R")
    if signature_png:
        pdf.image(io.BytesIO(signature_png), x=x + 10, y=y + 6, w=box_w - 20, h=16, keep_aspect_ratio=True)
    pdf.set_font("Amiri", size=10)
    pdf.set_xy(x, y + 22)
    pdf.cell(box_w - 2, 5, _t(signer_name), align="R")
    pdf.set_font("Amiri", size=8)
    pdf.set_xy(x, y + 27)
    pdf.cell(box_w - 2, 5, _t(f"{when} — {reference}"), align="R")
    pdf.set_xy(MARGIN, y + 36)

    total = pdf.page_no()
    pdf.set_font("Amiri", size=8)
    pdf.set_text_color(120, 120, 120)
    for n in range(1, total + 1):
        pdf.page = n
        pdf.set_xy(MARGIN, pdf.h - MARGIN)
        pdf.cell(usable, 5, _t(f"{wka.branch.name} — {month_label(wka.month)} — صفحة {n} من {total}"), align="C")
    return bytes(pdf.output())
