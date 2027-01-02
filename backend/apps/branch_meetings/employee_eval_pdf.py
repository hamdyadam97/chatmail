"""The PDF of an approved «تقييم الموظفين» (A4, right to left; fpdf2 + IBM Plex
Sans Arabic as in wka_pdf.py): the employee and the month, each item with its
weight and score, the final and its grade, the evaluator's notes, and who
evaluated and approved it, when."""
from .wka_pdf import (BLUE, BOLD, CREAM, GROUP, INK, LIGHT, M, MUTED, NAVY, REGULAR, RULE, WHITE, _balance, _t,
                      _TOKEN, lh)


def _num(x) -> str:
    if x is None:
        return "—"
    return str(int(x)) if float(x) == int(x) else f"{x:.1f}"


def build(*, employee: str, job_title: str, branch: str, institute: str, month: str, evaluator: str,
          evaluator_role: str, criteria: list[dict], scores: dict, notes: str, final, grade: str,
          trail: list[tuple[str, str, str]], reference: str, issued: str) -> bytes:
    from fpdf import FPDF

    pdf = FPDF(unit="mm", format="A4")
    pdf.set_auto_page_break(False)
    pdf.set_margins(M, M, M)
    pdf.add_font("Plex", "", str(REGULAR))
    pdf.add_font("Plex", "B", str(BOLD))
    pdf.set_text_shaping(use_shaping_engine=True, direction="rtl")
    W = pdf.w - 2 * M
    RIGHT = pdf.w - M
    bottom = pdf.h - M - 8

    def font(size, bold=False, color=INK):
        pdf.set_font("Plex", "B" if bold else "", size)
        pdf.set_text_color(*color)

    def width(text) -> float:
        return pdf.get_string_width(_t(text))

    def wrap(text, w) -> list[str]:
        out = []
        for para in str(text or "").split("\n"):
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
        put(M, pdf.h - M - 4, W, 4, f"صادر من نظام المراسلات الداخلية — المرجع {reference} — بتاريخ {issued}", "C")

    def ensure(height):
        if pdf.get_y() + height > bottom:
            footer()
            pdf.add_page()
            pdf.set_y(M)

    pdf.add_page()
    # Header band.
    pdf.set_fill_color(*NAVY)
    pdf.rect(0, 0, pdf.w, 34, style="F")
    font(18, True, WHITE)
    put(M, 8, W, 9, "تقييم الأداء الشهري")
    font(10.5, False, LIGHT)
    put(M, 19, W, 6, f"{institute} — فرع {branch}" if branch else institute)
    font(10.5, True, WHITE)
    put(M, 19, W, 6, month, "L")
    pdf.set_y(42)

    # Who.
    rows = [("الموظف", employee), ("الوظيفة", job_title or "—"), ("الفرع", branch or "—"), ("الشهر", month),
            ("المقيّم", f"{evaluator} ({evaluator_role})")]
    pdf.set_fill_color(*CREAM)
    box_h = len(rows) * 7 + 4
    pdf.rect(M, pdf.get_y(), W, box_h, style="F")
    y = pdf.get_y() + 2
    for label, value in rows:
        font(9.5, True, MUTED)
        put(RIGHT - 32, y, 30, 7, label)
        font(10.5, False, INK)
        put(M + 2, y, W - 36, 7, value)
        y += 7
    pdf.set_y(y + 6)

    # Items.
    font(12.5, True, NAVY)
    put(M, pdf.get_y(), W, 7, "بنود التقييم")
    pdf.set_draw_color(*NAVY)
    pdf.set_line_width(0.5)
    pdf.line(M, pdf.get_y() + 8, RIGHT, pdf.get_y() + 8)
    pdf.set_line_width(0.2)
    pdf.set_y(pdf.get_y() + 10)
    cols = [(W - 75, "البند", "R"), (22, "الوزن", "C"), (26, "الدرجة من 100", "C"), (27, "المحتسب", "C")]

    def row(cells, *, fill=None, bold=False, color=INK, size=10):
        font(size, bold, color)
        x = RIGHT
        laid = []
        h = 0.0
        for (w, _, align), text in zip(cols, cells):
            x -= w
            lines = wrap(text, w - 3) if align == "R" else [text]
            laid.append((x, w, align, lines))
            h = max(h, len(lines) * lh(size))
        h += 4
        ensure(h)
        y0 = pdf.get_y()
        if fill:
            pdf.set_fill_color(*fill)
            pdf.rect(M, y0, W, h, style="F")
        for x0, w, align, lines in laid:
            ty = y0 + (h - len(lines) * lh(size)) / 2
            for ln in lines:
                put(x0 + 1.5, ty, w - 3, lh(size), ln, align)
                ty += lh(size)
        pdf.set_draw_color(*RULE)
        pdf.line(M, y0 + h, RIGHT, y0 + h)
        pdf.set_y(y0 + h)

    row([c[1] for c in cols], fill=GROUP, bold=True, color=NAVY, size=9.5)
    for item in criteria:
        sc = scores.get(item["key"])
        part = None if not isinstance(sc, (int, float)) else sc * item["weight"] / 100
        row([item["label"], f"{item['weight']}%", _num(sc), _num(part)])
    row(["الدرجة النهائية", "100%", "", _num(final)], fill=GROUP, bold=True, color=NAVY)
    pdf.set_y(pdf.get_y() + 5)

    # Final and grade.
    ensure(22)
    y = pdf.get_y()
    pdf.set_fill_color(*NAVY)
    pdf.rect(M, y, W, 18, style="F")
    font(11, False, LIGHT)
    put(M + 4, y + 2.5, W - 8, 6, "النتيجة")
    font(16, True, WHITE)
    put(M + 4, y + 8.5, W - 8, 8, f"{_num(final)} من 100" + (f" — {grade}" if grade else ""))
    pdf.set_y(y + 25)

    # Notes.
    if notes.strip():
        ensure(20)
        font(12.5, True, NAVY)
        put(M, pdf.get_y(), W, 7, "ملاحظات المقيّم")
        pdf.set_y(pdf.get_y() + 9)
        font(10.5, False, INK)
        for ln in wrap(notes, W - 4):
            ensure(lh(10.5) + 1)
            put(M + 2, pdf.get_y(), W - 4, lh(10.5), ln)
            pdf.set_y(pdf.get_y() + lh(10.5) + 0.6)
        pdf.set_y(pdf.get_y() + 6)

    # Who approved.
    ensure(12 + 8 * len(trail))
    font(12.5, True, NAVY)
    put(M, pdf.get_y(), W, 7, "الاعتماد")
    pdf.set_y(pdf.get_y() + 9)
    for label, name, day in trail:
        y = pdf.get_y()
        font(9.5, True, MUTED)
        put(RIGHT - 52, y, 50, 7, label)
        font(10.5, False, INK)
        put(M + 30, y, W - 84, 7, name or "—")
        font(9.5, False, BLUE)
        put(M + 2, y, 28, 7, day, "L")
        pdf.set_draw_color(*RULE)
        pdf.line(M, y + 7.5, RIGHT, y + 7.5)
        pdf.set_y(y + 8)
    footer()
    return bytes(pdf.output())
