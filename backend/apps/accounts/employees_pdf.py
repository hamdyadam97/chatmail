"""The employees list as a printable PDF (user decision 2026-11-23): only the
name, the workplace, the sign-in state and — with an announcement filter —
whether they read/acknowledged it. Right to left, header repeated on every page.
Account data only, never any content."""
from apps.approvals.signing import FONT_PATH, _ar

MARGIN = 12.0
ROW_H = 8.0
HEAD_FILL = (31, 58, 104)
STRIPE = (243, 245, 249)


def sign_in_state(u) -> str:
    if not u.is_active:
        return "مؤرشف"
    if u.last_login_at is None:
        return "لم يدخل بعد"
    if u.must_change_password:
        return "لم يغيّر كلمة المرور"
    return "دخل"


def announcement_state(row) -> str:
    if row is not None and row.acknowledged_at:
        return "أقر"
    if row is not None and row.read_at:
        return "اطّلع ولم يقر"
    return "لم يطّلع"


def workplace(membership) -> str:
    if membership is None:
        return "—"
    parts = [membership.institute.name if membership.institute_id else ""]
    if membership.branch_id:
        parts.append(membership.branch.name)
    if membership.department_id:
        parts.append(membership.department.name)
    return " / ".join(p for p in parts if p) or "—"


NO_BRANCH = "بلا فرع"
GROUP_FILL = (226, 232, 244)
GROUP_H = 9.0
GROUP_GAP = 5.0


def group_key(membership) -> tuple:
    """Sort key and label of the employee's branch group (institute, branch);
    those without a branch come last under «بلا فرع»."""
    if membership is None or not membership.branch_id:
        inst = membership.institute.name if membership is not None and membership.institute_id else ""
        return (1, inst, NO_BRANCH + (f" — {inst}" if inst else ""))
    inst = membership.institute.name if membership.institute_id else ""
    return (0, inst, membership.branch.name)


def build(*, title: str, lines: list[str], header: list[str], rows: list[list[str]] | None = None,
          widths: list[float], groups: list[tuple[str, list[list[str]]]] | None = None) -> bytes:
    """`widths` are fractions of the usable width, right-most column first.
    `groups` = [(label, rows)]: each branch under its own band, with a gap
    between branches (the band repeats «(تابع)» on a new page)."""
    if groups is None:
        groups = [("", rows or [])]
    from fpdf import FPDF

    pdf = FPDF(unit="mm", format="A4")
    pdf.set_auto_page_break(False)
    pdf.set_margins(MARGIN, MARGIN, MARGIN)
    pdf.add_font("Amiri", fname=str(FONT_PATH))
    usable = pdf.w - 2 * MARGIN
    cols = [usable * f for f in widths]

    def fit(text: str, width: float) -> str:
        """Shaped text that fits the cell (cut with an ellipsis)."""
        text = (text or "").replace("\n", " ").strip()
        shaped = _ar(text)
        while text and pdf.get_string_width(shaped) > width - 3:
            text = text[:-1]
            shaped = _ar(text + "…")
        return shaped

    def draw_row(values, *, head=False, fill=None):
        x = pdf.w - MARGIN
        y = pdf.get_y()
        for value, w in zip(values, cols):
            x -= w
            pdf.set_xy(x, y)
            if fill:
                pdf.set_fill_color(*fill)
            pdf.cell(w, ROW_H, fit(value, w), border=0, align="R", fill=bool(fill))
        pdf.set_xy(MARGIN, y + ROW_H)
        if not head:
            pdf.set_draw_color(225, 228, 235)
            pdf.line(MARGIN, y + ROW_H, pdf.w - MARGIN, y + ROW_H)

    def header_row():
        pdf.set_font("Amiri", size=10)
        pdf.set_text_color(255, 255, 255)
        draw_row(header, head=True, fill=HEAD_FILL)
        pdf.set_text_color(25, 25, 25)

    def new_page(first=False):
        pdf.add_page()
        if first:
            pdf.set_font("Amiri", size=16)
            pdf.cell(usable, 10, _ar(title), align="R", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Amiri", size=10)
            pdf.set_text_color(90, 90, 90)
            for line in lines:
                pdf.cell(usable, 6, _ar(line), align="R", new_x="LMARGIN", new_y="NEXT")
            pdf.set_text_color(25, 25, 25)
            pdf.ln(2)
        header_row()

    bottom = pdf.h - MARGIN - 6

    def group_band(label: str, count: int, cont: bool = False):
        y = pdf.get_y()
        pdf.set_fill_color(*GROUP_FILL)
        pdf.set_draw_color(*HEAD_FILL)
        pdf.rect(MARGIN, y, usable, GROUP_H, style="F")
        pdf.set_line_width(0.8)
        pdf.line(pdf.w - MARGIN, y, pdf.w - MARGIN, y + GROUP_H)  # accent on the right edge
        pdf.set_line_width(0.2)
        pdf.set_font("Amiri", size=11)
        pdf.set_text_color(*HEAD_FILL)
        pdf.set_xy(MARGIN, y)
        text = f"{label} (تابع)" if cont else f"{label} — {count} موظف"
        pdf.cell(usable - 3, GROUP_H, _ar(text), align="R")
        pdf.set_xy(MARGIN, y + GROUP_H)
        pdf.set_text_color(25, 25, 25)
        pdf.set_font("Amiri", size=10)

    new_page(first=True)
    pdf.set_font("Amiri", size=10)
    for g, (label, group_rows) in enumerate(groups):
        if label:
            if g > 0:
                pdf.set_y(pdf.get_y() + GROUP_GAP)
            # never a band alone at the bottom of a page
            if pdf.get_y() + GROUP_H + ROW_H > bottom:
                new_page()
                pdf.set_font("Amiri", size=10)
            group_band(label, len(group_rows))
        for i, values in enumerate(group_rows):
            if pdf.get_y() + ROW_H > bottom:
                new_page()
                if label:
                    group_band(label, len(group_rows), cont=True)
                pdf.set_font("Amiri", size=10)
            draw_row(values, fill=STRIPE if i % 2 else None)
    # page numbers
    total = pdf.page_no()
    pdf.set_font("Amiri", size=8)
    pdf.set_text_color(120, 120, 120)
    for n in range(1, total + 1):
        pdf.page = n
        pdf.set_xy(MARGIN, pdf.h - MARGIN)
        pdf.cell(usable, 5, f"{n} / {total}", align="C")
    return bytes(pdf.output())
