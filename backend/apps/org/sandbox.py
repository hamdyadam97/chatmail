"""The store-review sandbox (user decision 2026-12-30).

Google Play / App Store reviewers sign in with a demo account. That account
lives in an institute marked ``is_sandbox`` together with a few made-up
colleagues (``manage.py setup_store_review``). The two sides never meet:

  * lists of people (directory, appointment hosts, request types) show each
    side only its own people;
  * nobody joins a correspondence or a conversation holding someone from the
    other side — enforced on the rows themselves (pre_save), so every feature
    built on threads (mail, chat, requests, executors, audits) is covered;
  * announcements, external mail and the Tasks staff sync leave sandbox
    people out;
  * a sandbox account signs in from a new phone without the device code
    (the reviewer cannot get one) — it sees nothing real.
"""
from django.db.models.signals import pre_save
from rest_framework.exceptions import ValidationError

CROSS_TEXT = "الحساب التجريبي معزول عن الموظفين — لا تواصل بينهما."


def sandbox_user_ids() -> set[str]:
    from apps.org.models import EmployeeMembership

    return {str(u) for u in EmployeeMembership.objects.filter(
        institute__is_sandbox=True).values_list("user_id", flat=True)}


def is_sandbox(user) -> bool:
    if user is None or not getattr(user, "pk", None):
        return False
    from apps.org.models import EmployeeMembership

    return EmployeeMembership.objects.filter(user_id=user.pk, institute__is_sandbox=True).exists()


def same_side(viewer, qs, field: str = "id"):
    """`qs` (users, or rows pointing at a user through `field`) narrowed to the viewer's side."""
    ids = sandbox_user_ids()
    if not ids:
        return qs
    if str(viewer.pk) in ids:
        return qs.filter(**{f"{field}__in": ids})
    return qs.exclude(**{f"{field}__in": ids})


def check_together(user_ids) -> None:
    """400 when the given users are not all on the same side."""
    ids = sandbox_user_ids()
    if not ids:
        return
    if len({str(u) in ids for u in user_ids if u}) > 1:
        raise ValidationError({"detail": CROSS_TEXT})


def _guard(sender, instance, **kwargs):
    if not instance._state.adding:
        return
    ids = sandbox_user_ids()
    if not ids:
        return
    if hasattr(instance, "conversation_id"):
        rows = sender.objects.filter(conversation_id=instance.conversation_id)
    else:
        rows = sender.objects.filter(correspondence_id=instance.correspondence_id)
    if str(instance.user_id) in ids:
        clash = rows.exclude(user_id__in=ids).exists()
    else:
        clash = rows.filter(user_id__in=ids).exists()
    if clash:
        raise ValidationError({"detail": CROSS_TEXT})


def connect() -> None:
    from apps.correspondence.models import CorrespondenceParticipant
    from apps.messaging.models import ConversationMember

    pre_save.connect(_guard, sender=ConversationMember, dispatch_uid="sandbox-conversation-member")
    pre_save.connect(_guard, sender=CorrespondenceParticipant, dispatch_uid="sandbox-correspondence-participant")
