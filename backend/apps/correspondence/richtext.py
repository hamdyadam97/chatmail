"""Light formatting for a message body: the text stays plain (preview, search,
quoting, old clients) and the formatting is a list of ranges beside it —
``[{"s": start, "e": end, "t": kind}]``.

Offsets count UTF-16 code units, as the browser and the app measure text.
No HTML is ever accepted from a client: the web and the app build their own
spans from the ranges, and the e-mail HTML is built here with every piece of
text escaped.
"""
from html import escape

from rest_framework.exceptions import ValidationError

KINDS = ("b", "big", "red", "green", "blue", "hl")
MAX_MARKS = 2000

# Inline CSS for the outgoing e-mail (Outlook/Gmail ignore classes).
EMAIL_CSS = {
    "b": "font-weight:bold",
    "big": "font-size:1.35em",
    "red": "color:#DC2626",
    "green": "color:#15803D",
    "blue": "color:#1D4ED8",
    "hl": "background-color:#FEF08A",
}


def utf16_len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def clean_marks(body: str, marks) -> list[dict]:
    """Validated, sorted, de-duplicated ranges (empty list when none)."""
    if not marks:
        return []
    if not isinstance(marks, list) or len(marks) > MAX_MARKS:
        raise ValidationError({"marks": "تنسيق غير صالح."})
    size = utf16_len(body or "")
    seen = set()
    out = []
    for m in marks:
        if not isinstance(m, dict):
            raise ValidationError({"marks": "تنسيق غير صالح."})
        s, e, t = m.get("s"), m.get("e"), m.get("t")
        if type(s) is not int or type(e) is not int or t not in KINDS:
            raise ValidationError({"marks": "تنسيق غير صالح."})
        s, e = max(0, s), min(size, e)
        if s >= e or (s, e, t) in seen:
            continue
        seen.add((s, e, t))
        out.append({"s": s, "e": e, "t": t})
    out.sort(key=lambda m: (m["s"], m["e"], m["t"]))
    return out


def _segments(body: str, marks: list[dict]):
    """(text, kinds) pieces of the body, split where any range starts or ends."""
    units = (body or "").encode("utf-16-le")
    size = len(units) // 2
    cuts = sorted({0, size, *(m["s"] for m in marks), *(m["e"] for m in marks)})
    for a, b in zip(cuts, cuts[1:]):
        if a >= b:
            continue
        text = units[a * 2:b * 2].decode("utf-16-le", errors="replace")
        kinds = {m["t"] for m in marks if m["s"] <= a and m["e"] >= b}
        yield text, kinds


def to_html(body: str, marks) -> str:
    """The body as e-mail HTML (right to left), text escaped, formatting inline."""
    parts = []
    for text, kinds in _segments(body, marks or []):
        piece = escape(text).replace("\r\n", "\n").replace("\n", "<br>")
        if kinds:
            css = ";".join(EMAIL_CSS[k] for k in KINDS if k in kinds)
            piece = f'<span style="{css}">{piece}</span>'
        parts.append(piece)
    return ('<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.7">'
            + "".join(parts) + "</div>")
