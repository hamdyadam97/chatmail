"""/api/v1/users/titles/<honorifics|positions>/ — the administrator's lists of
titles and positions (accounts.titles). GET for anyone who manages employees;
changes for a central account manager only."""
import uuid

from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.services import log, request_context

from .. import titles
from ..models import User


class ItemSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, required=False)
    sort_order = serializers.IntegerField(min_value=0, max_value=100000, required=False)


def _listing(request, kind):
    return {"items": titles.items(kind), "can_edit": titles.can_edit(request.user),
            # How many people have none yet (for «لكل من بلا …»).
            "unset": titles.unset_users(kind).count()}


class TitleListView(APIView):
    """GET the list · POST {name} adds · PUT {ids:[…]} sets the order."""

    permission_classes = [IsAuthenticated]

    def get(self, request, kind):
        titles.model_for(kind)
        if not titles.can_read(request.user):
            raise PermissionDenied("لا تملك صلاحية إدارة الموظفين.")
        return Response(_listing(request, kind))

    def post(self, request, kind):
        s = ItemSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        item = titles.add(request.user, kind, s.validated_data.get("name", ""), s.validated_data.get("sort_order"))
        log(actor=request.user, action=f"{kind}_added", target_type=kind, target_id=item.id, **request_context(request))
        return Response(_listing(request, kind), status=status.HTTP_201_CREATED)

    def put(self, request, kind):
        ids = request.data.get("ids")
        if not isinstance(ids, list):
            return Response({"ids": "قائمة مطلوبة."}, status=status.HTTP_400_BAD_REQUEST)
        titles.reorder(request.user, kind, ids)
        log(actor=request.user, action=f"{kind}_reordered", target_type=kind, target_id=None,
            metadata={"count": len(ids)}, **request_context(request))
        return Response(_listing(request, kind))


class TitleDetailView(APIView):
    """PATCH {name?, sort_order?} · DELETE (its people lose it)."""

    permission_classes = [IsAuthenticated]

    def patch(self, request, kind, item_id):
        s = ItemSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        titles.change(request.user, kind, item_id, **s.validated_data)
        log(actor=request.user, action=f"{kind}_changed", target_type=kind, target_id=item_id,
            metadata={"renamed": "name" in s.validated_data}, **request_context(request))
        return Response(_listing(request, kind))

    def delete(self, request, kind, item_id):
        holders = titles.remove(request.user, kind, item_id)
        log(actor=request.user, action=f"{kind}_removed", target_type=kind, target_id=item_id,
            metadata={"people": holders}, **request_context(request))
        return Response(_listing(request, kind))


class FillUnsetView(APIView):
    """POST: this title / position for everyone who has none yet."""

    permission_classes = [IsAuthenticated]

    def post(self, request, kind, item_id):
        count = titles.fill_unset(request.user, kind, item_id)
        log(actor=request.user, action=f"{kind}_filled", target_type=kind, target_id=item_id,
            metadata={"count": count}, **request_context(request))
        return Response({**_listing(request, kind), "count": count})


class BulkAssignView(APIView):
    """POST /users/managed/bulk-titles/?<the list filters>
    {ids: [...] | all: true, honorific_id?: id|null, position_id?: id|null}
    Only people the caller manages (the same scope and filters as the list)."""

    permission_classes = [IsAuthenticated]
    MAX_IDS = 5000

    def post(self, request):
        from .admin_views import filtered_managed_users

        users = filtered_managed_users(request)
        if request.data.get("all") is not True:
            ids = request.data.get("ids")
            if not isinstance(ids, list) or not ids or len(ids) > self.MAX_IDS:
                raise ValidationError({"ids": "حدد الموظفين."})
            try:
                ids = [uuid.UUID(str(i)) for i in ids]
            except ValueError:
                raise ValidationError({"ids": "معرّف غير صالح."})
            users = users.filter(id__in=ids)
        users = User.objects.filter(id__in=users.values("id"))  # plain queryset (the list's is distinct)
        done = {}
        for kind, key in (("honorifics", "honorific_id"), ("positions", "position_id")):
            if key not in request.data:
                continue
            raw = request.data[key]
            item = None
            if raw:
                try:
                    raw = uuid.UUID(str(raw))
                except ValueError:
                    raise ValidationError({key: "غير موجود في القائمة."})
                item = titles.model_for(kind).objects.filter(id=raw).first()
                if item is None:
                    raise ValidationError({key: "غير موجود في القائمة."})
            done[kind] = titles.set_many(users, kind, item)
        if not done:
            raise ValidationError({"detail": "اختر لقبًا أو منصبًا."})
        log(actor=request.user, action="users_titles_bulk_set", target_type="user", target_id=None,
            metadata={"count": max(done.values()), "honorifics": "honorifics" in done,
                      "positions": "positions" in done, "all": request.data.get("all") is True},
            **request_context(request))
        return Response({"changed": done})
