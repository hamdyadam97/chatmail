"""The execution receipt from one or several files (user decision 2026-12-22:
«أكتر من فاتورة في التنفيذ»).

One file is kept as it is. Several are joined, in the order chosen, into one
PDF — every PDF page as it is, every photo on its own A4 page (turned upright
from the phone's orientation, scaled to fit). The receipt stays one file, so its
versions, «حذف/استبدال قبل الاطلاع», «طلب تصحيح» and the audit work unchanged.
"""
import io

from rest_framework.exceptions import ValidationError

MAX_FILES = 10
MAX_TOTAL_BYTES = 25 * 1024 * 1024  # ≤ nginx client_max_body_size (26m) for all of them together
MAX_IMAGE_SIDE = 2200                # px — a phone photo is scaled down before it goes in
A4 = (210, 297)                      # mm
MARGIN = 10


def sniff(data: bytes) -> str | None:
    if data[:4] == b"%PDF":
        return "application/pdf"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    return None


def _image_pdf(data: bytes, name: str) -> bytes:
    from fpdf import FPDF
    from PIL import Image, ImageOps

    try:
        img = Image.open(io.BytesIO(data))
        img = ImageOps.exif_transpose(img)
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        img.thumbnail((MAX_IMAGE_SIDE, MAX_IMAGE_SIDE))
    except Exception:  # noqa: BLE001 — any broken image is the user's file, not a server error
        raise ValidationError({"file": f"تعذر قراءة الصورة «{name}»."})
    jpeg = io.BytesIO()
    img.save(jpeg, format="JPEG", quality=85)
    w, h = img.size
    landscape = w > h
    page_w, page_h = (A4[1], A4[0]) if landscape else A4
    box_w, box_h = page_w - 2 * MARGIN, page_h - 2 * MARGIN
    scale = min(box_w / w, box_h / h)
    draw_w, draw_h = w * scale, h * scale
    pdf = FPDF(orientation="L" if landscape else "P", unit="mm", format="A4")
    pdf.set_auto_page_break(False)
    pdf.add_page()
    jpeg.seek(0)
    pdf.image(jpeg, x=(page_w - draw_w) / 2, y=(page_h - draw_h) / 2, w=draw_w, h=draw_h)
    return bytes(pdf.output())


def _merge(parts: list[tuple[bytes, str, str]]) -> bytes:
    from pypdf import PdfReader, PdfWriter
    from pypdf.errors import PyPdfError

    writer = PdfWriter()
    for data, name, mime in parts:
        if mime != "application/pdf":
            data = _image_pdf(data, name)
        try:
            reader = PdfReader(io.BytesIO(data))
            if reader.is_encrypted:
                raise ValidationError({"file": f"الملف «{name}» محمي بكلمة سر — ارفعه بدون حماية."})
            for page in reader.pages:
                writer.add_page(page)
        except ValidationError:
            raise
        except (PyPdfError, ValueError, KeyError, TypeError):
            raise ValidationError({"file": f"تعذر قراءة الملف «{name}»."})
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def build(files, *, noun: str = "الإيصال", merged_name: str = "إيصالات التنفيذ") -> tuple[bytes, str, str, int] | None:
    """[(data, filename)] → (data, name, mime, how many files) or None for none.
    `noun`/`merged_name` word the messages and the joined file's name (the
    execution receipt by default; also a supervisory visit's minutes)."""
    files = [(d, (n or noun)[:200]) for d, n in (files or []) if d]
    if not files:
        return None
    if len(files) > MAX_FILES:
        raise ValidationError({"file": f"حتى {MAX_FILES} ملفات في {noun}."})
    if sum(len(d) for d, _ in files) > MAX_TOTAL_BYTES:
        raise ValidationError({"file": "مجموع الملفات أكبر من 25 م.ب."})
    parts = []
    for data, name in files:
        mime = sniff(data)
        if mime is None:
            raise ValidationError({"file": f"«{name}»: {noun} PDF أو صورة (JPG/PNG)."})
        parts.append((data, name, mime))
    if len(parts) == 1:
        data, name, mime = parts[0]
        return data, name, mime, 1
    merged = _merge(parts)
    if len(merged) > MAX_TOTAL_BYTES:
        raise ValidationError({"file": "الملف المجمّع أكبر من 25 م.ب. — قلّل عدد الصور أو حجمها."})
    return merged, f"{merged_name} ({len(parts)} ملفات).pdf", "application/pdf", len(parts)
