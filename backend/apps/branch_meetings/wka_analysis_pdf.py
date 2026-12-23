"""«تحليل الأداء» as an A4 right-to-left PDF (user decision 2026-12-23): to
download, or to send as a correspondence to whoever the executive picks.

1. The month, who prepared it and when, and the totals.
2. Every branch: rank, final, departments, visit, the change from last month
   and the previous rank, submitted or not.
3. «ملاحظات لكل فرع»: months without a supervisory visit, items under 60%
   for three months, and what dropped most.
4. The AI write-up, when one was chosen (it already names the branches).

Same fonts and bidi handling as the signed WKA report (wka_pdf)."""
from . import wka_explain as ex
from .wka_pdf import (BLUE, BOLD, CREAM, GOLD, GROUP, INK, MUTED, NAVY, RED, REGULAR, RULE, M, _TOKEN, _balance, _t,
                      lh, month_label)

GREEN = (22, 120, 72)


def _tone(x):
    if x is None:
        return MUTED
    return GREEN if x >= 85 else GOLD if x >= 60 else RED


def _delta(d) -> tuple[str, tuple]:
    if d is None:
        return "—", MUTED
    text = f"{'+' if d > 0 else ''}{d:.1f}"
    return text, GREEN if d >= 1 else RED if d <= -1 else MUTED


def build(data: dict, *, month, ai: dict | None, prepared_by: str, when: str) -> bytes:
    from fpdf import FPDF

    pdf = FPDF(unit="mm", format="A4")
    pdf.set_auto_page_break(False)
    pdf.set_margins(M, M, M)
    pdf.add_font("Plex", "", str(REGULAR))
    pdf.add_font("Plex", "B", str(BOLD))
    pdf.set_text_shaping(use_shaping_engine=True, direction="rtl")
    W = pdf.w - 2 * M
    RIGHT = pdf.w - M
    bottom = pdf.h - M - 7

    def font(size, bold=False, color=INK):
        pdf.set_font("Plex", "B" if bold else "", size)
        pdf.set_text_color(*color)

    def width(text) -> float:
        return pdf.get_string_width(_t(text))

    def wrap(text, w) -> list[str]:
        out = []
        for para in str(text if text is not None else "").split("\n"):
            line = ""
            for word in _TOKEN.findall(para):
                cand = f"{line} {word}" if line else word
                if line and width(cand) > w - 0.5:
                    out.append(line)
                    line = word
                else:
                    line = cand
            out.append(line)
        return _balance(out or [""])

    def put(x, y, w, h, text, align="R"):
        pdf.set_xy(x, y)
        pdf.cell(w, h, _t(text), align=align)

    def footer():
        font(7.5, False, MUTED)
        put(M, pdf.h - M - 4, W, 4, f"تحليل أداء الفروع — {month_label(month)} — صفحة {pdf.page_no()}", "C")

    def new_page():
        footer()
        pdf.add_page()
        pdf.set_y(M)

    def ensure(height):
        if pdf.get_y() + height > bottom:
            new_page()

    def heading(text):
        ensure(18)
        pdf.set_y(pdf.get_y() + 3)
        font(13, True, NAVY)
        y = pdf.get_y()
        put(M, y, W, 7, text)
        pdf.set_draw_color(*NAVY)
        pdf.set_line_width(0.5)
        pdf.line(M, y + 8, RIGHT, y + 8)
        pdf.set_line_width(0.2)
        pdf.set_y(y + 10)

    def para(text, *, size=9.5, color=INK, bold=False, indent=0.0, gap=1.2):
        font(size, bold, color)
        for ln in wrap(text, W - indent):
            ensure(lh(size) + 0.8)
            put(M, pdf.get_y(), W - indent, lh(size) + 0.8, ln)
            pdf.set_y(pdf.get_y() + lh(size) + 0.8)
        pdf.set_y(pdf.get_y() + gap)

    def bullets(items, *, size=9.5, color=INK):
        for item in items:
            para(f"• {item}", size=size, color=color, indent=3, gap=0.6)

    # --- 1. title and totals -------------------------------------------------------------------------
    pdf.add_page()
    font(10, True, BLUE)
    put(M, M, W, 6, "تحليل أداء الفروع - WKA")
    font(22, True, NAVY)
    put(M, M + 6, W, 11, month_label(month))
    font(9, False, MUTED)
    put(M, M + 18, W, 5, f"أعدّه {prepared_by} — {when}" + ("   (فترة تجريبية)" if data.get("trial") else ""))
    pdf.set_y(M + 27)

    t = data["totals"]
    boxes = [
        ("متوسط الأقسام", ex.pct(t["departments"]), _tone(t["departments"])),
        ("متوسط النهائي", ex.pct(t["final"]), _tone(t["final"])),
        ("اتحسّن / اتراجع", f"{t['up']} / {t['down']}", NAVY),
        ("من غير زيارة", f"{t['no_visit']} من {t['branches']}", RED if t["no_visit"] else NAVY),
        ("مسلَّم بالتعهد", f"{t['submitted']} من {t['branches']}", NAVY),
    ]
    bw = (W - 4 * 2.5) / len(boxes)
    y = pdf.get_y()
    for i, (label, value, color) in enumerate(boxes):
        x = RIGHT - (i + 1) * bw - i * 2.5
        pdf.set_fill_color(*CREAM)
        pdf.rect(x, y, bw, 19, style="F")
        font(8, False, MUTED)
        put(x, y + 2.5, bw, 4.5, label, "C")
        font(14, True, color)
        put(x, y + 8.5, bw, 8, value, "C")
    pdf.set_y(y + 23)
    if t.get("best"):
        para(f"الأعلى: {t['best']}" + (f" — الأقل: {t['worst']}" if t.get("worst") else ""), size=9, color=MUTED)

    # --- 2. the branches table ------------------------------------------------------------------------
    heading("ترتيب الفروع")
    cols = [(14, "الترتيب"), (0, "الفرع"), (20, "النهائي"), (20, "الأقسام"), (20, "الزيارة"),
            (24, "عن الشهر السابق"), (22, "الترتيب السابق"), (20, "التسليم")]
    rest = W - sum(c[0] for c in cols)
    widths = [c[0] or rest for c in cols]

    def row(cells, *, fill=None, size=9, header=False):
        h = 8.0
        ensure(h)
        y = pdf.get_y()
        if fill:
            pdf.set_fill_color(*fill)
            pdf.rect(M, y, W, h, style="F")
        x = RIGHT
        for w, (text, color) in zip(widths, cells):
            x -= w
            font(size, False, color)
            put(x + 1, y + 1.5, w - 2, h - 3, text, "R" if w == rest else "C")
        pdf.set_draw_color(*(NAVY if header else RULE))
        pdf.set_line_width(0.4 if header else 0.2)
        pdf.line(M, y + h, RIGHT, y + h)
        pdf.set_line_width(0.2)
        pdf.set_y(y + h)

    row([(c[1], MUTED) for c in cols], size=8, header=True)
    for i, r in enumerate(data["rows"]):
        d, dc = _delta(r["delta"]["departments"])
        row([
            (str(r["rank"] or "—"), NAVY),
            (r["branch"]["name"], INK),
            (ex.pct(r["final"]), _tone(r["final"])),
            (ex.pct(r["departments"]), _tone(r["departments"])),
            (ex.pct(r["visit"]) if r["visit"] is not None else "لا زيارة", INK if r["visit"] is not None else MUTED),
            (d, dc),
            (str(r["prev_rank"] or "—"), MUTED),
            ("مسلَّم" if r["submitted"] else "لم يُسلَّم", GREEN if r["submitted"] else MUTED),
        ], fill=GROUP if i % 2 else None)
    para("«عن الشهر السابق»: الفرق في متوسط الأقسام بالنقاط.", size=8, color=MUTED, gap=0)

    # --- 3. per-branch notes -------------------------------------------------------------------------
    notes = [r for r in data["rows"] if r["drops"] or r["weak"] or r["no_visit_months"] >= 2]
    if notes:
        heading("ملاحظات لكل فرع")
        for r in notes:
            ensure(14)
            para(r["branch"]["name"], size=10.5, bold=True, color=NAVY, gap=0.4)
            items = []
            if r["no_visit_months"] >= 2:
                items.append(f"{r['no_visit_months']} شهور ورا بعض من غير زيارة إشرافية.")
            if r["weak"]:
                items.append("تحت 60% تلات شهور: " + "، ".join(f"{w['label']} ({ex.pct(w['pct'])})" for w in r["weak"]))
            for x in r["drops"]:
                items.append(f"نزل: {x['label']} من {ex.pct(x['prev_pct'])} إلى {ex.pct(x['pct'])}")
            bullets(items, size=9)
            pdf.set_y(pdf.get_y() + 1.5)

    # --- 4. the AI write-up --------------------------------------------------------------------------
    result = (ai or {}).get("result") if ai else None
    if result:
        heading("التحليل المكتوب")
        para(result.get("summary", ""), size=10)
        for b in result.get("branches", []):
            ensure(16)
            para(b.get("branch", ""), size=10.5, bold=True, color=NAVY, gap=0.4)
            if b.get("headline"):
                para(b["headline"], size=9.5)
            bullets(b.get("points", []), size=9)
            if b.get("actions"):
                para("المطلوب:", size=9, bold=True, gap=0.3)
                bullets(b["actions"], size=9)
            pdf.set_y(pdf.get_y() + 1.5)
        if result.get("recommendations"):
            para("توصيات عامة", size=10.5, bold=True, color=NAVY, gap=0.4)
            bullets(result["recommendations"], size=9)
        if result.get("watch"):
            para("محتاج متابعة الشهر الجاي", size=10.5, bold=True, color=NAVY, gap=0.4)
            bullets(result["watch"], size=9)
        para("قراءة آلية للأرقام بالذكاء الاصطناعي — تُراجَع قبل البناء عليها في قرار.", size=8, color=MUTED)

    footer()
    return bytes(pdf.output())
