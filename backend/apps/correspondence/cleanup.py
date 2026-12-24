"""Nightly cleanup of uploaded files that nothing uses.

A file is uploaded before it is bound to anything (a correspondence, a request,
an audit answer, a WKA proof…). If the person gives up — closes the page, never
sends — the sealed blob stays on disk forever. After ``days`` (a week) a file
that no row points to and no saved draft lists is marked deleted and its blob
removed.

"Points to" is found by walking every model's foreign keys (and many-to-many
tables) to ``StoredFile``, so a new feature that keeps a file is covered without
touching this module. Drafts keep their files only inside the sealed
``draft_enc``, so drafts are opened in memory to read their attachment ids; if
any draft does not open (a wrong key, say) the run stops without deleting
anything.

Rows are never deleted (only ``deleted_at`` is set), so nothing cascades into
the append-only audit log. Safe to run any number of times.
"""
from __future__ import annotations

from datetime import timedelta

from django.apps import apps as django_apps
from django.db import transaction
from django.utils import timezone

from apps import vault
from apps.audit.services import log

from .models import Correspondence, StoredFile

DEFAULT_DAYS = 7


class DraftsUnreadable(Exception):
    """A saved draft would not open: its files cannot be told apart, so keep everything."""


def _references():
    """(model, field attname) for every concrete foreign key to StoredFile, the
    auto-created many-to-many tables included."""
    for model in django_apps.get_models(include_auto_created=True):
        for f in model._meta.concrete_fields:
            if f.is_relation and f.related_model is StoredFile:
                yield model, f.attname


def _draft_files() -> set[str]:
    ids: set[str] = set()
    for cid, blob in Correspondence.objects.filter(draft_enc__isnull=False).values_list("id", "draft_enc").iterator():
        try:
            content = vault.open_json(bytes(blob), purpose="draft", owner=cid)
        except vault.VaultError:
            raise DraftsUnreadable(str(cid))
        ids.update(str(i) for i in (content or {}).get("attachments", []) or [])
    return ids


def unbound_files(*, days: int = DEFAULT_DAYS, now=None):
    """Live files older than `days` that nothing points to and no draft lists."""
    now = now or timezone.now()
    qs = StoredFile.objects.filter(deleted_at__isnull=True, uploaded_at__lt=now - timedelta(days=days))
    for model, attname in _references():
        # NOT IN with a NULL in the list matches nothing, so the NULLs are left out.
        qs = qs.exclude(id__in=model._base_manager.filter(**{f"{attname}__isnull": False}).values(attname))
    drafts = _draft_files()
    if drafts:
        qs = qs.exclude(id__in=drafts)
    return qs


def purge_unbound_files(*, days: int = DEFAULT_DAYS, now=None, dry_run: bool = False) -> dict:
    """Mark the unused files deleted, then remove their blobs. Returns counts only."""
    from .services import blob_storage

    now = now or timezone.now()
    rows = list(unbound_files(days=days, now=now).values_list("id", "storage_key", "ciphertext_size"))
    found = {"files": len(rows), "bytes": sum(r[2] for r in rows)}
    if dry_run or not rows:
        return {**found, "deleted": 0}
    with transaction.atomic():
        deleted = StoredFile.objects.filter(id__in=[r[0] for r in rows], deleted_at__isnull=True).update(deleted_at=now)
        log(action="stored_files_purged", target_type="stored_file",
            metadata={"files": deleted, "bytes": found["bytes"], "days": days})
    storage = blob_storage()
    for _id, key, _size in rows:  # after commit: a rollback must not lose files
        try:
            storage.delete(key)
        except OSError:
            pass
    return {**found, "deleted": deleted}
