"""«توقيع التعهد وتسليم التقييم» — WKA phase 3 (see models.WkaSubmission).

* After the month ends (and until its edit window closes) the branch manager
  signs the template's pledge with their password and saved signature. The
  system builds the signed PDF (wka_pdf.py) and sends it as a correspondence
  from the manager to the executives, CC the regional managers and the other
  managers of the branch — so every reader of the month is a participant.
* No submission while a supervisory visit is still scheduled without minutes.
* A submitted month is locked for everyone (figures, targets, «لا ينطبق»,
  proofs, visits) until an executive reopens it with a reason; the manager then
  signs again — version 2, 3… Every signed PDF is kept.
* Reminders to the manager: on the 1st of the next month, and five days before
  the edit window closes, while the month is not submitted.
"""
import uuid
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps import vault
from apps.audit.services import log
from apps.branch_audits.services import branch_manager_ids, executive_ids
from apps.notifications.services import notify

from . import services as s
from . import wka as w
from . import wka_pdf
from .models import MeetingNotice, SupervisoryVisit, WkaMonth, WkaSubmission

REF = w.REF
MAX_REASON = 2000
REMIND_BEFORE_CLOSE = 5


def month_over(wka, now=None) -> bool:
    return s.local_today(now) >= s.next_month(wka.month)


def blockers(wka) -> list[str]:
    out = []
    if SupervisoryVisit.objects.filter(wka=wka, status="scheduled").exists():
        out.append("في زيارة إشرافية مجدولة لسه محضرها متكتبش — المدير التنفيذي يسجّله أو يلغي الزيارة الأول.")
    return out


def can_submit(user, wka, now=None) -> bool:
    return (str(user.id) in set(branch_manager_ids(wka.branch)) and w.is_member(user, wka)
            and w.is_editable(wka, now) and month_over(wka, now) and not w.is_locked(wka))


def can_reopen(user, wka, now=None) -> bool:
    return s.is_executive(user) and w.is_member(user, wka) and w.is_editable(wka, now) and w.is_locked(wka)


def _ref(u):
    return None if u is None else {"id": str(u.id), "full_name": u.shown_name, "username": u.username}


def reason_of(sub) -> str:
    return s.open_json(sub.reopen_enc, "branch-wka-reopen", sub.id, {"text": ""}).get("text", "")


def submission_dict(sub) -> dict | None:
    from apps.correspondence.services import file_meta

    if sub is None:
        return None
    return {
        "id": str(sub.id),
        "version": sub.version,
        "file": file_meta(sub.file),
        "correspondence_id": str(sub.correspondence_id) if sub.correspondence_id else None,
        "submitted_at": sub.submitted_at.isoformat(),
        "submitted_by": _ref(sub.submitted_by),
        "reopened_at": sub.reopened_at.isoformat() if sub.reopened_at else None,
        "reopened_by": _ref(sub.reopened_by),
        "reopen_reason": reason_of(sub) if sub.reopened_at else "",
    }


def _day(d) -> str:
    return f"{d.day}/{d.month}/{d.year}"


def _stamp(dt) -> str:
    local = timezone.localtime(dt)
    return f"{_day(local.date())} {local.hour:02d}:{local.minute:02d}"


def pledge_for(user, wka, now=None) -> str:
    return wka_pdf.pledge_text(name=user.shown_name, branch=wka.branch.name, date=_day(s.local_today(now)))


def payload_part(wka, viewer, now=None) -> dict:
    sub = w.latest_submission(wka)
    return {
        "submission": submission_dict(sub),
        "versions": WkaSubmission.objects.filter(wka=wka).count(),
        "locked": w.is_locked(wka),
        "month_over": month_over(wka, now),
        "can_submit": can_submit(viewer, wka, now),
        "can_reopen": can_reopen(viewer, wka, now),
        "submit_blockers": blockers(wka),
        "pledge": pledge_for(viewer, wka, now) if str(viewer.id) in set(branch_manager_ids(wka.branch)) else "",
    }


def _visit_rows(wka) -> list[dict]:
    from .visits import report_of

    rows = []
    for v in SupervisoryVisit.objects.filter(wka=wka, status="recorded").order_by("scheduled_at"):
        rows.append({"when": _stamp(v.scheduled_at), "mode": v.mode, "score": report_of(v).get("score"),
                     "response": v.response})
    return rows


def submit(user, wka, *, password: str, now=None) -> WkaSubmission:
    from apps.approvals.services import signature_png
    from apps.correspondence.services import create_correspondence, store_blob

    now = now or s._now()
    if str(user.id) not in set(branch_manager_ids(wka.branch)) or not w.is_member(user, wka):
        raise PermissionDenied("مدير الفرع يوقّع التعهد ويسلّم التقييم.")
    if not w.is_editable(wka, now):
        raise s.Conflict("انتهت مدة تسليم تقييم هذا الشهر.")
    if not month_over(wka, now):
        raise ValidationError({"detail": "التقييم يُسلَّم بعد انتهاء الشهر."})
    if not user.check_password(password or ""):
        raise ValidationError({"password": "كلمة المرور غير صحيحة."})
    signature = signature_png(user)
    if signature is None:
        raise ValidationError({"signature": "احفظ توقيعك أولًا."})
    with transaction.atomic():
        wka = WkaMonth.objects.select_for_update().select_related("branch", "branch__institute").get(pk=wka.pk)
        if w.is_locked(wka):
            raise s.Conflict("التقييم مسلَّم بالفعل.")
        problems = blockers(wka)
        if problems:
            raise ValidationError({"detail": problems[0]})
        result = w.evaluate(wka, now)
        sc = w.scores(result)
        version = WkaSubmission.objects.filter(wka=wka).count() + 1
        reference = f"WKA-{str(wka.id)[:8].upper()}-{version}"
        pdf = wka_pdf.build(wka=wka, result=result, visits=_visit_rows(wka), signer_name=user.shown_name,
                            signature_png=signature, when=_stamp(now), date=_day(s.local_today(now)),
                            reference=reference, version=version, trial=w.config().trial)
        label = wka_pdf.month_label(wka.month)
        name = f"تقييم WKA — {wka.branch.name} — {label}" + (f" (نسخة {version})" if version > 1 else "") + ".pdf"
        stored = store_blob(user, pdf, name=name, mime="application/pdf")
        sub = WkaSubmission.objects.create(wka=wka, version=version, file=stored, final=sc["final"],
                                           departments=sc["departments"], submitted_by=user, submitted_at=now)
    me = str(user.id)
    to = [u for u in executive_ids() if u != me]
    cc = [u for u in dict.fromkeys(s.regional_ids(wka.branch) + branch_manager_ids(wka.branch)) if u != me and u not in to]
    mailed = False
    if to:
        try:
            with transaction.atomic():
                mail = create_correspondence(
                    requester=user, to_ids=to, cc_ids=cc, bcc_ids=[], priority="normal", classification="normal",
                    due_date=None, membership_id=None, client_ref=uuid.uuid4(),
                    subject=f"تقييم WKA — {wka.branch.name} — {label}" + (f" (نسخة {version})" if version > 1 else ""),
                    body=(f"مرفق تقييم WKA لفرع {wka.branch.name} عن شهر {label}، بتوقيع تعهد مسؤول الفرع."
                          + ("\nنسخة معدلة بعد إعادة فتح التقييم." if version > 1 else "")),
                    attachment_ids=[str(stored.id)], send=True, notify_recipients=False,
                )
            sub.correspondence = mail.correspondence
            sub.save(update_fields=["correspondence"])
            mailed = True
        except (ValidationError, PermissionDenied):
            mailed = False
    notify(to + cc, "branch_wka_submitted", ref_type=REF, ref_id=wka.id, actor=user)
    log(actor=user, action="branch_wka_submitted", target_type=REF, target_id=wka.id,
        metadata={"version": version, "mailed": mailed, "to": len(to), "cc": len(cc)})
    return sub


def reopen(user, wka, *, reason: str, now=None) -> WkaSubmission:
    reason = s._clean(reason, MAX_REASON)
    if not reason:
        raise ValidationError({"reason": "اكتب سبب إعادة الفتح، عشان مدير الفرع يعرف يعدّل إيه."})
    with transaction.atomic():
        wka = WkaMonth.objects.select_for_update().select_related("branch").get(pk=wka.pk)
        if not can_reopen(user, wka, now):
            raise PermissionDenied("المدير التنفيذي يعيد فتح تقييم مسلَّم خلال مدة التعديل.")
        sub = w.latest_submission(wka)
        sub.reopened_at, sub.reopened_by = now or s._now(), user
        sub.reopen_enc = vault.seal_json({"text": reason}, purpose="branch-wka-reopen", owner=sub.id)
        sub.save(update_fields=["reopened_at", "reopened_by", "reopen_enc"])
    notify([u for u in branch_manager_ids(wka.branch) if u != str(user.id)], "branch_wka_reopened",
           ref_type=REF, ref_id=wka.id, actor=user)
    log(actor=user, action="branch_wka_reopened", target_type=REF, target_id=wka.id, metadata={"version": sub.version})
    return sub


def sweep(now=None) -> int:
    """«سلّم تقييم الشهر»: on the 1st of the next month and five days before the
    edit window closes, to the managers of a branch whose month is not submitted."""
    now = now or s._now()
    today = s.local_today(now)
    if now < s.window(today)["start"]:
        return 0
    prev = s.month_start(s.month_start(today) - timedelta(days=1))
    close = w.editable_until(prev)
    kind = "wka2" if today >= close - timedelta(days=REMIND_BEFORE_CLOSE - 1) else "wka1"
    sent = 0
    for site in s.enabled_sites():
        if site.enabled_since is None or site.enabled_since >= s.month_start(today):
            continue  # not enabled during that month
        managers = branch_manager_ids(site.branch)
        if not managers:
            continue
        if MeetingNotice.objects.filter(branch_id=site.branch_id, date=prev, kind=kind).exists():
            continue
        wka = w._ensure(site.branch, prev, now)
        if w.is_locked(wka) or not w.is_editable(wka, now):
            continue
        try:
            with transaction.atomic():
                MeetingNotice.objects.create(branch_id=site.branch_id, date=prev, kind=kind)
                if kind == "wka2":  # the first reminder is not sent late, on the same day
                    MeetingNotice.objects.get_or_create(branch_id=site.branch_id, date=prev, kind="wka1")
        except IntegrityError:
            continue
        notify(managers, "branch_wka_due", ref_type=REF, ref_id=wka.id)
        sent += 1
    return sent
