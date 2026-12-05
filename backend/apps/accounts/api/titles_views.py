"""/api/v1/users/titles/<honorifics|positions>/ — the administrator's lists of
titles and positions (accounts.titles). GET for anyone who manages employees;
changes for a central account manager only."""
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.services import log, request_context

from .. import titles


class ItemSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, required=False)
    sort_order = serializers.IntegerField(min_value=0, max_value=100000, required=False)


def _listing(request, kind):
    return {"items": titles.items(kind), "can_edit": titles.can_edit(request.user)}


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
