"""The administrator's two lists: titles (أ. · د. …) shown before names and
positions (المدير التنفيذي …) shown after them (user decision 2026-12-05).

Display only — neither grants anything. Anyone who manages employees may read
the lists (to pick from them); only a central account manager edits them.
Renaming or deleting a title rewrites the stored display names of its people.
"""
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from .models import Honorific, Position, User

KINDS = {"honorifics": Honorific, "positions": Position}
MAX = {"honorifics": 40, "positions": 80}


def model_for(kind: str):
    if kind not in KINDS:
        raise ValidationError({"kind": "honorifics | positions"})
    return KINDS[kind]


def can_read(user) -> bool:
    from .api.admin_views import managed_scope_q

    return managed_scope_q(user) is not None


def can_edit(user) -> bool:
    from .api.admin_views import managed_scope_q

    q = managed_scope_q(user)
    return q is not None and q == Q()


def _require_edit(user):
    if not can_edit(user):
        raise PermissionDenied("تعديل الألقاب والمناصب لمدير الحسابات المركزي فقط.")


def _clean(kind: str, name: str) -> str:
    name = " ".join((name or "").split())
    if not name:
        raise ValidationError({"name": "الاسم مطلوب."})
    if len(name) > MAX[kind]:
        raise ValidationError({"name": f"الحد الأقصى {MAX[kind]} حرفًا."})
    return name


def _refresh_names(honorific_id) -> None:
    """Recompute the stored «title + name» of everyone holding this title."""
    for u in User.objects.filter(honorific_id=honorific_id).select_related("honorific"):
        u.save(update_fields=["display_name"])


def add(user, kind: str, name: str, sort_order: int | None = None):
    _require_edit(user)
    model = model_for(kind)
    name = _clean(kind, name)
    if model.objects.filter(name=name).exists():
        raise ValidationError({"name": "موجود بالفعل."})
    if sort_order is None:
        last = model.objects.order_by("-sort_order").values_list("sort_order", flat=True).first()
        sort_order = (last or 0) + 10
    try:
        with transaction.atomic():
            return model.objects.create(name=name, sort_order=sort_order)
    except IntegrityError:
        raise ValidationError({"name": "موجود بالفعل."})


def change(user, kind: str, item_id, *, name: str | None = None, sort_order: int | None = None):
    _require_edit(user)
    model = model_for(kind)
    item = model.objects.filter(id=item_id).first()
    if item is None:
        raise ValidationError({"id": "غير موجود."})
    renamed = False
    if name is not None:
        name = _clean(kind, name)
        if name != item.name:
            if model.objects.filter(name=name).exclude(id=item.id).exists():
                raise ValidationError({"name": "موجود بالفعل."})
            item.name, renamed = name, True
    if sort_order is not None:
        item.sort_order = sort_order
    with transaction.atomic():
        item.save()
        if renamed and model is Honorific:
            _refresh_names(item.id)
    return item


def reorder(user, kind: str, ids: list) -> None:
    """The given order becomes the list's order (10, 20, 30 …)."""
    _require_edit(user)
    model = model_for(kind)
    rows = {str(r.id): r for r in model.objects.all()}
    ids = [str(i) for i in ids]
    if set(ids) != set(rows):
        raise ValidationError({"ids": "أرسل القائمة كاملة."})
    with transaction.atomic():
        for n, i in enumerate(ids, start=1):
            if rows[i].sort_order != n * 10:
                rows[i].sort_order = n * 10
                rows[i].save(update_fields=["sort_order"])


def remove(user, kind: str, item_id) -> int:
    """Delete an entry; its people simply lose it. Returns how many had it."""
    _require_edit(user)
    model = model_for(kind)
    item = model.objects.filter(id=item_id).first()
    if item is None:
        raise ValidationError({"id": "غير موجود."})
    field = "honorific" if model is Honorific else "position"
    with transaction.atomic():
        holders = list(User.objects.filter(**{f"{field}_id": item.id}))
        for u in holders:
            setattr(u, f"{field}_id", None)
            u.save(update_fields=[field, "updated_at"])
        item.delete()
    return len(holders)


def field_of(kind: str) -> str:
    return "honorific" if model_for(kind) is Honorific else "position"


def set_many(users, kind: str, item) -> int:
    """Give `item` (None = clear) to every user in `users` (a queryset).
    One pass, display names kept in step. Returns how many changed."""
    field = field_of(kind)
    now = timezone.now()
    changed = []
    with transaction.atomic():
        for u in users.exclude(**{f"{field}_id": item.id if item else None}).select_related("honorific"):
            setattr(u, field, item)
            u.display_name = u.compose_display_name()
            u.updated_at = now
            changed.append(u)
        User.objects.bulk_update(changed, [field, "display_name", "updated_at"], batch_size=500)
    return len(changed)


def unset_users(kind: str):
    """Everyone (not deleted) still without a title / a position."""
    return User.objects.filter(**{f"{field_of(kind)}__isnull": True}, purged_at__isnull=True)


def fill_unset(user, kind: str, item_id) -> int:
    """The one-click start: this entry for everyone who has none yet.
    People who already have one keep theirs."""
    _require_edit(user)
    item = model_for(kind).objects.filter(id=item_id).first()
    if item is None:
        raise ValidationError({"id": "غير موجود."})
    return set_many(unset_users(kind), kind, item)


def items(kind: str) -> list[dict]:
    from django.db.models import Count

    model = model_for(kind)
    field = "honorific" if model is Honorific else "position"
    counts = dict(
        User.objects.filter(**{f"{field}__isnull": False}, purged_at__isnull=True)
        .values_list(f"{field}_id").annotate(n=Count("id"))
    )
    return [
        {"id": str(r.id), "name": r.name, "sort_order": r.sort_order, "people": counts.get(r.id, 0)}
        for r in model.objects.all()
    ]
