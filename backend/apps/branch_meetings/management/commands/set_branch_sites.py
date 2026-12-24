"""Branch locations for «متابعة الفروع» from a list — shows the plan, saves only with --apply.

Each line: [number] <institute> <TAB or |> <city> <TAB or |> <latitude> <longitude>
(the list as copied from a sheet; a trailing «*» on the city is ignored).
The institute is the system's institute whose name the line contains (longest
wins); the city picks every branch of that institute with the city in its name
or city field — men's and women's branches of one place get the same point.
Only the coordinates are written: «enabled» and the radius stay as they are.

    manage.py set_branch_sites sites.tsv            # the table only
    manage.py set_branch_sites sites.tsv --apply    # save
    manage.py set_branch_sites - --apply < sites.tsv
"""
import re
import sys

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.audit.services import log
from apps.branch_meetings.models import BranchSite
from apps.org.models import Branch, Institute
from apps.textsearch import normalize

NUM = r"-?\d{1,3}\.\d+"
LINE = re.compile(rf"^\s*(?:\d+\s+)?(?P<text>.+?)[\s|]+(?P<lat>{NUM})[\s,،|]+(?P<lng>{NUM})\s*$")


def _key(text: str) -> str:
    text = normalize(text or "")
    text = re.sub(r"\b(فرع|معهد|المعهد)\b", " ", text)
    return re.sub(r"[\s\-—–_*]+", "", text)


def parse(lines):
    """[(line_no, institute_text, city, lat, lng)]; bad lines raise with their number."""
    out = []
    for no, raw in enumerate(lines, 1):
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        m = LINE.match(raw.rstrip("\r\n"))
        if not m:
            raise CommandError(f"السطر {no}: مش لاقي خط العرض وخط الطول في آخره.")
        parts = [p.strip() for p in re.split(r"[\t|]", m["text"]) if p.strip()]
        if len(parts) < 2:
            raise CommandError(f"السطر {no}: اكتب اسم المعهد والمدينة مفصولين بـTab أو «|».")
        if parts[0].isdigit():
            parts = parts[1:]
        lat, lng = float(m["lat"]), float(m["lng"])
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            raise CommandError(f"السطر {no}: إحداثيات غير صالحة.")
        out.append((no, " ".join(parts[:-1]), parts[-1].rstrip("*").strip(), lat, lng))
    return out


def plan(rows):
    """For each row: (row, institute or None, [branches])."""
    institutes = sorted(Institute.objects.all(), key=lambda i: -len(_key(i.name)))
    branches = list(Branch.objects.filter(is_active=True).select_related("institute"))
    out = []
    for row in rows:
        _, text, city, _, _ = row
        inst = next((i for i in institutes if _key(i.name) and _key(i.name) in _key(text)), None)
        found = []
        if inst is not None:
            c = _key(city)
            found = [b for b in branches if b.institute_id == inst.id and c and (c in _key(b.name) or c == _key(b.city))]
        out.append((row, inst, found))
    return out


class Command(BaseCommand):
    help = "Set branch locations from a list (institute, city, latitude, longitude). Table only unless --apply."

    def add_arguments(self, parser):
        parser.add_argument("file", help="the list file, or - for stdin")
        parser.add_argument("--apply", action="store_true", help="save the coordinates")

    def handle(self, *args, file, apply, **opts):
        if file == "-":
            lines = sys.stdin.read().splitlines()
        else:
            try:
                with open(file, encoding="utf-8-sig") as fh:
                    lines = fh.read().splitlines()
            except OSError as exc:
                raise CommandError(f"مش قادر أفتح الملف: {exc}") from exc
        result = plan(parse(lines))
        if not result:
            raise CommandError("الملف فاضي.")

        sites = {s.branch_id: s for s in BranchSite.objects.all()}
        claimed: dict = {}
        problems = 0
        for (no, text, city, lat, lng), inst, found in result:
            head = f"[{no}] {text} — {city}  ({lat}, {lng})"
            if inst is None:
                problems += 1
                self.stdout.write(f"✗ {head}\n    مفيش معهد في النظام اسمه جوه السطر ده.")
                continue
            if not found:
                problems += 1
                self.stdout.write(f"✗ {head}\n    معهد «{inst.name}» مالوش فرع نشط في «{city}».")
                continue
            self.stdout.write(f"✓ {head}")
            for b in found:
                old = sites.get(b.id)
                was = f"{old.latitude}, {old.longitude}" if old and old.latitude is not None else "من غير موقع"
                self.stdout.write(f"    ← {inst.name} — {b.name}   (دلوقتي: {was})")
                if b.id in claimed and claimed[b.id] != (lat, lng):
                    problems += 1
                    self.stdout.write("    ✗ الفرع ده جه في سطرين بموقعين مختلفين.")
                claimed[b.id] = (lat, lng)

        left = [b for b in Branch.objects.filter(is_active=True).select_related("institute").order_by("institute__name", "name")
                if b.id not in claimed and not (sites.get(b.id) and sites[b.id].latitude is not None)]
        if left:
            self.stdout.write("\nفروع نشطة هتفضل من غير موقع:")
            for b in left:
                self.stdout.write(f"    · {b.institute.name} — {b.name}")

        if not apply:
            self.stdout.write(f"\nمعاينة بس: {len(claimed)} فرع هيتحدد موقعه، و{problems} مشكلة. "
                              "لو الجدول مظبوط شغّل نفس الأمر وزوّد --apply.")
            return
        if problems:
            raise CommandError(f"فيه {problems} مشكلة فوق — ماحفظتش حاجة. صلّح الملف وجرب تاني.")
        with transaction.atomic():
            for branch_id, (lat, lng) in claimed.items():
                site, _ = BranchSite.objects.get_or_create(branch_id=branch_id)
                site.latitude, site.longitude = lat, lng
                site.save(update_fields=["latitude", "longitude", "updated_at"])
            log(action="branch_meeting_sites_imported", target_type="branch_meeting_config", target_id=None,
                metadata={"sites": len(claimed)})
        self.stdout.write(self.style.SUCCESS(f"\nاتحفظ موقع {len(claimed)} فرع."))
