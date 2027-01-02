"""«اجتماعات الفروع» — the daily branch meeting (user decision 2026-12-22).

Every working day, between 09:00 and 10:00 (Asia/Riyadh), the branch manager
holds a meeting with the branch's department heads (finance, training,
marketing, administration). The system — not the manager — decides whether it
happened:

* The manager starts it from inside the branch (the app checks the phone's
  location against the branch's site) or, when out on work, «عن بُعد» with a
  reason (at most N days a month).
* A code on the manager's screen changes every minute; each head types it from
  their own phone, inside the branch (GPS; a mocked location is refused) or
  remote with a reason. An employee the administrators named for the branch
  («موظفون يحضرون الاجتماع») may confirm as a «شاهد» when too few heads are in.
  Nobody else of the branch sees any of it (user decision 2026-12-22).
* Each head writes their department's item, the manager writes the decisions
  and closes the minutes by 10:30; attendees confirm «حضرت والمحضر صحيح» or
  object with a note.
* Status: held (تم) — at least two confirmations from inside the branch besides
  the manager and nobody missing; partial (ناقص) — someone absent without leave
  or an unconfirmed attendee, or closed by the system at 10:30, or a remote day
  beyond the monthly limit; weak (إثبات ضعيف) — fewer than two in-branch
  proofs; missed (لم يُعقد) — not started by 10:00; exempt (معفى) — the manager
  on registered leave.
* Repeated misses raise a «إنذار» to the manager, the executives and the
  branch's regional managers; repeated unexcused absences of a head raise one
  for that head too.

Read access is participation only: everyone who should read a meeting is a
`MeetingMember` of it from the moment it exists (manager, heads, executives,
regional managers; a witness on check-in). Items, decisions and objections are
sealed; locations are never stored — only the distance in metres and whether
it was inside the branch.
"""
import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone

DEPARTMENTS = [
    ("finance", "القسم المالي"),
    ("training", "قسم التدريب"),
    ("marketing", "قسم التسويق"),
    # «admin» is admissions and registration (user decision 2026-12-28: its fields
    # were all registration); the branch's ordinary administration is «general».
    ("admin", "القبول والتسجيل"),
    ("general", "القسم الإداري"),
    ("hr", "الموارد البشرية"),
]
# Always on the minutes; any other department shows only where it has a head
# (or already has an item) — not every branch has «الموارد البشرية».
CORE_DEPARTMENTS = ("finance", "training", "marketing", "admin", "general")

FIELD_KINDS = [
    ("number", "رقم"),
    ("text", "نص"),
    ("yesno", "نعم / لا"),
]
# Beside any kind: whether the report attaches a file to the box (2026-12-29).
ATTACH_MODES = [
    ("none", "بدون ملف"),
    ("optional", "ملف اختياري"),
    ("required", "ملف مطلوب"),
]
# «مفيش جديد» on a box (2026-12-29): why it has nothing today — not left empty.
NONE_REASONS = [
    ("nothing", "لم يحدث شيء اليوم"),
    ("done_before", "تم إنجازه قبل كده"),
    ("postponed", "مؤجل"),
    ("not_needed", "مش مطلوب اليوم"),
]

REMOTE_REASONS = [
    ("visit", "زيارة"),
    ("work_task", "مهمة عمل"),
    ("outside_meeting", "اجتماع خارج الفرع"),
    ("other_branch", "في فرع آخر"),
]


def default_off_days() -> list[int]:
    return [4]  # Friday (Monday = 0), like «إنشاء مهمة»


class MeetingConfig(models.Model):
    """One row (pk=1). Times are minutes after local midnight."""

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    window_start = models.PositiveSmallIntegerField(default=9 * 60)   # 09:00 — «بدء الاجتماع» opens
    window_end = models.PositiveSmallIntegerField(default=10 * 60)    # 10:00 — not started ⇒ «لم يُعقد»
    remind_before = models.PositiveSmallIntegerField(default=15)      # 09:45 — «باقي ربع ساعة»
    close_grace = models.PositiveSmallIntegerField(default=30)        # 10:30 — the minutes lock
    off_days = models.JSONField(default=default_off_days, blank=True)
    remote_days = models.PositiveSmallIntegerField(default=4)         # «عن بُعد» days a month, per person
    absence_limit = models.PositiveSmallIntegerField(default=3)       # misses a month before a «إنذار»
    radius_m = models.PositiveSmallIntegerField(default=150)
    # «تقييم الأسبوع» (2026-12-23): {part: weight} (empty = the defaults) and the alert line.
    week_weights = models.JSONField(default=dict, blank=True)
    week_alert = models.PositiveSmallIntegerField(default=70)
    # «التسويق حسب البرنامج» (2026-12-28): [{"key", "label"}]; each one has two
    # number fields on the marketing report (see ReportField.program).
    programs = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_meeting_config"


class BranchSite(models.Model):
    """Where the branch is, and whether its daily meeting is required."""

    branch = models.OneToOneField("org.Branch", on_delete=models.CASCADE, primary_key=True, related_name="+")
    enabled = models.BooleanField(default=False)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    radius_m = models.PositiveSmallIntegerField(null=True, blank=True)  # None = the config's
    # The day it was (last) switched on: the report counts working days from here.
    enabled_since = models.DateField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_meeting_sites"


class DepartmentHead(models.Model):
    """«رئيس القسم» of one of the four departments in one branch. One person may
    head several departments, in one branch or more; the manager may head one."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.CASCADE, related_name="+")
    department = models.CharField(max_length=12, choices=DEPARTMENTS)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_meeting_heads"
        constraints = [models.UniqueConstraint(fields=["branch", "department"], name="uq_meeting_head_dept")]


class MeetingHoliday(models.Model):
    """An official holiday: not a working day for any branch."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    date = models.DateField(unique=True)
    label = models.CharField(max_length=120, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_holidays"


class MeetingLeave(models.Model):
    """A registered leave (inclusive dates): the manager's day is exempt, a
    head's absence is excused."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    start = models.DateField()
    end = models.DateField()
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_leaves"
        indexes = [models.Index(fields=["user", "start", "end"], name="idx_meeting_leave")]


class BranchMeeting(models.Model):
    STATUSES = [
        ("open", "جارٍ الآن"),
        ("held", "تم"),
        ("partial", "ناقص"),
        ("weak", "إثبات ضعيف"),
        ("missed", "لم يُعقد"),
        ("exempt", "معفى — إجازة المدير"),
    ]
    MODES = [("in_branch", "داخل الفرع"), ("remote", "عن بُعد")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    date = models.DateField()
    status = models.CharField(max_length=8, choices=STATUSES, default="open")
    # Who started it (a branch manager); None for a «لم يُعقد» / «معفى» day.
    manager = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="+")
    mode = models.CharField(max_length=10, choices=MODES, blank=True, default="")
    remote_reason = models.CharField(max_length=16, choices=REMOTE_REASONS, blank=True, default="")
    # A remote day past the monthly limit: «ناقص», and counts toward the «إنذار».
    over_remote_limit = models.BooleanField(default=False)
    start_distance_m = models.PositiveIntegerField(null=True, blank=True)
    code_secret = models.CharField(max_length=64, blank=True, default="")
    decisions_enc = models.BinaryField(null=True, blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_by_system = models.BooleanField(default=False)
    # Frozen at close: who was expected and missing (no content — user ids).
    absent_ids = models.JSONField(default=list, blank=True)
    excused_ids = models.JSONField(default=list, blank=True)
    proofs = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meetings"
        constraints = [models.UniqueConstraint(fields=["branch", "date"], name="uq_branch_meeting_day")]
        indexes = [models.Index(fields=["date", "status"], name="idx_branch_meeting_day")]


class MeetingMember(models.Model):
    """Read access to one meeting — participation, never a role-wide view."""

    ROLES = [
        ("manager", "مدير الفرع"),
        ("head", "رئيس قسم"),
        ("witness", "شاهد"),
        ("executive", "المدير التنفيذي"),
        ("regional", "المدير الإقليمي"),
        ("quality", "متابعة الجودة"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    meeting = models.ForeignKey(BranchMeeting, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    role = models.CharField(max_length=10, choices=ROLES)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_members"
        constraints = [models.UniqueConstraint(fields=["meeting", "user"], name="uq_branch_meeting_member")]


class MeetingAttendance(models.Model):
    ROLES = [("head", "رئيس قسم"), ("witness", "شاهد")]
    KINDS = [("in_branch", "داخل الفرع"), ("remote", "عن بُعد")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    meeting = models.ForeignKey(BranchMeeting, on_delete=models.CASCADE, related_name="attendance")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    role = models.CharField(max_length=8, choices=ROLES)
    kind = models.CharField(max_length=10, choices=KINDS)
    remote_reason = models.CharField(max_length=16, choices=REMOTE_REASONS, blank=True, default="")
    over_remote_limit = models.BooleanField(default=False)
    distance_m = models.PositiveIntegerField(null=True, blank=True)
    checked_at = models.DateTimeField()
    confirmed_at = models.DateTimeField(null=True, blank=True)
    objection_enc = models.BinaryField(null=True, blank=True)

    class Meta:
        db_table = "branch_meeting_attendance"
        constraints = [models.UniqueConstraint(fields=["meeting", "user"], name="uq_branch_meeting_attendee")]


class ReportField(models.Model):
    """One box of a department's daily report. `branch` None = every branch
    (set by the administrators); a branch = that branch only (added by its
    department head or manager). Removing hides it from new reports — past
    items keep their own copy of the label and the value."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    department = models.CharField(max_length=12, choices=DEPARTMENTS)
    branch = models.ForeignKey("org.Branch", on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    label = models.CharField(max_length=120)
    kind = models.CharField(max_length=8, choices=FIELD_KINDS, default="text")
    required = models.BooleanField(default=False)
    attach = models.CharField(max_length=8, choices=ATTACH_MODES, default="none")
    # «مفيش جديد» allowed on the box (the administrators lock it on the ones that must be written daily).
    allow_none = models.BooleanField(default=True)
    order = models.PositiveSmallIntegerField(default=0)
    active = models.BooleanField(default=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="+")  # None = the defaults from the 2026-12-22 minutes
    created_at = models.DateTimeField(auto_now_add=True)
    removed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="+")
    removed_at = models.DateTimeField(null=True, blank=True)
    # A marketing programme's daily figure (MeetingConfig.programs): the key of
    # the programme and which figure — kept by «برامج التسويق», not removed by hand.
    program = models.CharField(max_length=24, blank=True, default="")
    metric = models.CharField(max_length=12, blank=True, default="")

    class Meta:
        db_table = "branch_meeting_fields"
        indexes = [models.Index(fields=["department", "active"], name="idx_meeting_field_dept")]


class QualityFollower(models.Model):
    """«متابعة الجودة» of a branch: added to each of its meetings as a reader."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.CASCADE, related_name="+")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_quality"
        constraints = [models.UniqueConstraint(fields=["branch", "user"], name="uq_meeting_quality")]


class MeetingWitness(models.Model):
    """An employee named for the branch's meeting (besides its manager, heads
    and quality follow-up): may see it and check in as a «شاهد». Being employed
    in the branch alone shows nothing."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.CASCADE, related_name="+")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_witnesses"
        constraints = [models.UniqueConstraint(fields=["branch", "user"], name="uq_meeting_witness")]


class MeetingItem(models.Model):
    """One department's daily report (sealed): a copy of each field's label and
    its value, so a field removed later still reads right here. The manager
    approves it with an optional note or directive (sealed too)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    meeting = models.ForeignKey(BranchMeeting, on_delete=models.CASCADE, related_name="items")
    department = models.CharField(max_length=12, choices=DEPARTMENTS)
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    body_enc = models.BinaryField()
    updated_at = models.DateTimeField(auto_now=True)
    approved_at = models.DateTimeField(null=True, blank=True)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name="+")
    review_enc = models.BinaryField(null=True, blank=True)

    class Meta:
        db_table = "branch_meeting_items"
        constraints = [models.UniqueConstraint(fields=["meeting", "department"], name="uq_branch_meeting_item")]


class MeetingItemFile(models.Model):
    """A sealed file attached to one box of a department's report. The item's
    sealed copy lists the file ids per box; this row is what lets the
    meeting's members download it."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    item = models.ForeignKey(MeetingItem, on_delete=models.CASCADE, related_name="files")
    field_id = models.CharField(max_length=36)
    file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, related_name="+")
    added_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_item_files"
        constraints = [models.UniqueConstraint(fields=["item", "file"], name="uq_branch_item_file")]


class MeetingNotice(models.Model):
    """A per-branch, per-day notice already sent (09:00 / 09:45 / 10:00), so the
    every-minute sweep sends each once."""

    branch = models.ForeignKey("org.Branch", on_delete=models.CASCADE, related_name="+")
    date = models.DateField()
    kind = models.CharField(max_length=8)

    class Meta:
        db_table = "branch_meeting_notices"
        constraints = [models.UniqueConstraint(fields=["branch", "date", "kind"], name="uq_branch_meeting_notice")]


class MeetingWarning(models.Model):
    """A «إنذار»: the `level`-th time this month the person reached the limit."""

    KINDS = [("manager", "عدم عقد الاجتماع"), ("head", "غياب رئيس قسم")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    kind = models.CharField(max_length=8, choices=KINDS)
    month = models.DateField()  # the first of the month
    level = models.PositiveSmallIntegerField()
    count = models.PositiveSmallIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_warnings"
        constraints = [
            models.UniqueConstraint(fields=["branch", "user", "kind", "month", "level"], name="uq_branch_meeting_warning"),
        ]


class MeetingAction(models.Model):
    """«توصية / متابعة» written in a day's minutes (sealed). It stays open — and is
    carried into the branch's next minutes — until done or dropped; the weekly
    report's «نسبة الإنجاز» counts them."""

    STATES = [("open", "مفتوحة"), ("done", "تمت"), ("dropped", "أُلغيت")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    meeting = models.ForeignKey(BranchMeeting, on_delete=models.CASCADE, related_name="actions")
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    department = models.CharField(max_length=12, choices=DEPARTMENTS, blank=True, default="")
    body_enc = models.BinaryField()
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    status = models.CharField(max_length=8, choices=STATES, default="open")
    done_at = models.DateTimeField(null=True, blank=True)
    done_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                related_name="+")

    class Meta:
        db_table = "branch_meeting_actions"
        indexes = [models.Index(fields=["branch", "status"], name="idx_meeting_action_open")]


class WeeklyReport(models.Model):
    """«التقرير الشامل الأسبوعي» of a branch for the week starting `week_start` (a
    Saturday). The totals are computed from the week's minutes; the manager adds
    their notes (sealed) and submits it by the next Saturday. On submission the
    achievement counts are frozen."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    week_start = models.DateField()
    notes_enc = models.BinaryField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    submitted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                     related_name="+")
    late = models.BooleanField(default=False)
    actions_total = models.PositiveSmallIntegerField(null=True, blank=True)
    actions_done = models.PositiveSmallIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_meeting_weekly"
        constraints = [models.UniqueConstraint(fields=["branch", "week_start"], name="uq_branch_weekly")]


# --- «معيار WKA» (user decision 2026-12-22: the model of «(WKA)–Evaluation For
# Institute», monthly per branch). The items and their formulas are in wka_spec.py;
# the standards and weights the executive may change are in `WkaConfig`.

class WkaConfig(models.Model):
    """One row (pk=1): the executive's changes to the model's standards and
    weights ({key: {"std": n, "weight": n}}), the programmes of «التنوع في
    التسجيل», and whether the score is still a trial."""

    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    overrides = models.JSONField(default=dict, blank=True)
    programs = models.JSONField(default=list, blank=True)  # [{"key", "label"}]
    trial = models.BooleanField(default=True)
    # «مكتب المدير التنفيذي»: user ids who schedule visits and upload their minutes
    # and score on the executive's behalf (user decision 2026-12-23).
    office = models.JSONField(default=list, blank=True)
    # «زيارات الفصول» (2026-12-23): the visit form's items ([{"key", "label"}], empty =
    # the default ones) and the visits each trainer needs a month.
    class_rubric = models.JSONField(default=list, blank=True)
    class_target = models.PositiveSmallIntegerField(default=2)
    # «أرقام المسوقين» (2026-12-23): the weekly figures of each marketer ([{"key", "label"}],
    # empty = the default ones; a key equal to a WKA line shows the marketers' total there).
    marketer_metrics = models.JSONField(default=list, blank=True)
    # «تقييم الموظفين» (2026-12-31): the evaluation's items ([{"key", "label", "weight"}],
    # empty = the default ones; the weights add up to 100).
    employee_criteria = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_wka_config"


class WkaMonth(models.Model):
    """A branch's WKA for one month. The manager's figures (`values_enc`) and the
    executive's targets (`targets_enc`) are sealed; `off` lists the items the
    executive marked «لا ينطبق» for this branch and month (keys only)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    month = models.DateField()  # the first of the month
    values_enc = models.BinaryField(null=True, blank=True)
    targets_enc = models.BinaryField(null=True, blank=True)
    off = models.JSONField(default=list, blank=True)
    values_at = models.DateTimeField(null=True, blank=True)
    values_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                  related_name="+")
    targets_at = models.DateTimeField(null=True, blank=True)
    targets_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_wka_months"
        constraints = [models.UniqueConstraint(fields=["branch", "month"], name="uq_branch_wka_month")]


class WkaMember(models.Model):
    """Who reads a branch's WKA of a month — added when it is opened: the branch's
    managers, its regional managers, the executives, the executive's office and
    the system administrators (for «تحليل الأداء», decision of 2026-12-23)."""

    ROLES = [
        ("manager", "مدير الفرع"),
        ("regional", "المدير الإقليمي"),
        ("executive", "المدير التنفيذي"),
        ("office", "مكتب المدير التنفيذي"),
        ("admin", "مدير النظام"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    wka = models.ForeignKey(WkaMonth, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    role = models.CharField(max_length=10, choices=ROLES)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_wka_members"
        constraints = [models.UniqueConstraint(fields=["wka", "user"], name="uq_branch_wka_member")]


class WkaProof(models.Model):
    """«كشف إثبات» the manager attaches to a section of the month (sealed file)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    wka = models.ForeignKey(WkaMonth, on_delete=models.CASCADE, related_name="proofs")
    section = models.CharField(max_length=16)
    file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, related_name="+")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_wka_proofs"
        indexes = [models.Index(fields=["wka", "section"], name="idx_branch_wka_proof")]


class SupervisoryVisit(models.Model):
    """«الزيارة الإشرافية» of the executive director to a branch — half of the
    WKA final score (user decisions 2026-12-22): in person or remote (an outside
    meeting link — no Zoom in the system). The executive schedules it, then
    writes the minutes and a score out of 100; the branch manager confirms or
    comments. It counts only with minutes and a score; several in a month are
    averaged. It belongs to the WKA month of its date, and its readers are that
    month's members. Link, minutes, score and the manager's comment are sealed."""

    MODES = [("in_person", "حضوري"), ("remote", "عن بُعد")]
    STATUSES = [("scheduled", "مجدولة"), ("recorded", "مسجلة"), ("cancelled", "ملغاة")]
    RESPONSES = [("", "لم يرد"), ("confirmed", "أكّد المحضر"), ("commented", "علّق على المحضر")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    wka = models.ForeignKey(WkaMonth, on_delete=models.PROTECT, related_name="visits")
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    scheduled_at = models.DateTimeField()
    mode = models.CharField(max_length=10, choices=MODES)
    link_enc = models.BinaryField(null=True, blank=True)
    status = models.CharField(max_length=10, choices=STATUSES, default="scheduled")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    report_enc = models.BinaryField(null=True, blank=True)
    # The minutes as uploaded (a PDF, or photos of the paper joined into one PDF).
    minutes_file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, null=True, blank=True,
                                     related_name="+")  # {"minutes", "score"}
    recorded_at = models.DateTimeField(null=True, blank=True)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name="+")
    response = models.CharField(max_length=10, choices=RESPONSES, default="", blank=True)
    response_enc = models.BinaryField(null=True, blank=True)
    responded_at = models.DateTimeField(null=True, blank=True)
    responded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                     related_name="+")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                     related_name="+")
    reminded_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "branch_wka_visits"
        indexes = [models.Index(fields=["branch", "status", "scheduled_at"], name="idx_branch_visit")]


class WkaSubmission(models.Model):
    """«توقيع التعهد وتسليم التقييم» (WKA phase 3): after the month ends the branch
    manager signs the template's pledge (password + saved signature) and the
    month's evaluation goes, as a signed PDF, in a correspondence to the
    executives (CC the regional managers). The month is then locked until an
    executive reopens it with a reason; every version is kept."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    wka = models.ForeignKey(WkaMonth, on_delete=models.PROTECT, related_name="submissions")
    version = models.PositiveSmallIntegerField()
    file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, related_name="+")
    correspondence = models.ForeignKey("correspondence.Correspondence", on_delete=models.PROTECT, null=True,
                                       blank=True, related_name="+")
    final = models.FloatField(null=True, blank=True)  # the scores at signing (numbers only, for the overview)
    departments = models.FloatField(null=True, blank=True)
    submitted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    submitted_at = models.DateTimeField()
    reopened_at = models.DateTimeField(null=True, blank=True)
    reopened_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name="+")
    reopen_enc = models.BinaryField(null=True, blank=True)  # the executive's reason, sealed

    class Meta:
        db_table = "branch_wka_submissions"
        constraints = [models.UniqueConstraint(fields=["wka", "version"], name="uq_branch_wka_submission")]


class WkaAnalysis(models.Model):
    """«حلّل بالذكاء الاصطناعي» (2026-12-23): a written analysis of a month's
    branches, asked for by an executive or a system administrator. What goes to
    the model is percentages and item names only, each branch under a code
    ([B1]…); the answer comes back with the codes and is stored sealed, for the
    one who asked only. It runs in the background: pending → done | failed."""

    STATUSES = [("pending", "جارٍ"), ("done", "تم"), ("failed", "تعذر")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    month = models.DateField()
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    status = models.CharField(max_length=8, choices=STATUSES, default="pending")
    branches = models.PositiveSmallIntegerField(default=0)
    model = models.CharField(max_length=60, blank=True)
    result_enc = models.BinaryField(null=True, blank=True)  # {summary, branches, recommendations, watch}, sealed
    error = models.CharField(max_length=200, blank=True)    # a fixed message — never content
    created_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "branch_wka_analyses"
        indexes = [models.Index(fields=["requested_by", "month"], name="ix_branch_wka_analysis")]


class AiComparison(models.Model):
    """«قارن بالذكاء الاصطناعي» (2026-12-26): weeks or months, branch by branch,
    for an executive or a system administrator. The numbers (computed by us) and
    the model's answer (analysis + which charts to draw) are stored sealed, for
    the one who asked only. pending → done | failed, in the background."""

    KINDS = [("weeks", "أسابيع"), ("months", "شهور")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    kind = models.CharField(max_length=8, choices=KINDS)
    periods = models.JSONField(default=list)                  # the period keys (dates) — no content
    status = models.CharField(max_length=8, choices=WkaAnalysis.STATUSES, default="pending")
    branches = models.PositiveSmallIntegerField(default=0)
    model = models.CharField(max_length=60, blank=True)
    dataset_enc = models.BinaryField(null=True, blank=True)   # the numbers with the branch names, sealed
    result_enc = models.BinaryField(null=True, blank=True)    # {summary, findings, branches, recommendations, charts}
    error = models.CharField(max_length=200, blank=True)      # a fixed message — never content
    created_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "branch_ai_comparisons"
        indexes = [models.Index(fields=["requested_by", "created_at"], name="ix_branch_ai_comparison")]

class Trainer(models.Model):
    """«زيارات الفصول» (user decisions 2026-12-23): a branch's trainers are names
    only — they have no accounts. The branch manager or its training head keeps
    the list; a removed trainer stays for the visits already recorded."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    name_enc = models.BinaryField()  # {"name"}, sealed
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(default=timezone.now)  # set from the service clock on add
    removed_at = models.DateTimeField(null=True, blank=True)
    removed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="+")

    class Meta:
        db_table = "branch_trainers"
        indexes = [models.Index(fields=["branch", "removed_at"], name="ix_branch_trainer")]


class ClassVisit(models.Model):
    """A visit to a trainer's class by the branch manager or the training head:
    a score for each item of the form, the course and notes — all sealed. The
    month's visits against «N visits per trainer» are a line of WKA's training
    section."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    trainer = models.ForeignKey(Trainer, on_delete=models.PROTECT, related_name="visits")
    date = models.DateField()
    visitor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    report_enc = models.BinaryField()  # {"scores": [{key, label, score, max}], "score", "course", "present", "notes"}
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "branch_class_visits"
        indexes = [models.Index(fields=["branch", "date"], name="ix_branch_class_visit")]

class Marketer(models.Model):
    """«أرقام المسوقين» (2026-12-23): a branch's marketers are names only, kept by its
    manager or marketing head; a removed one stays for the weeks already entered."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    name_enc = models.BinaryField()  # {"name"}, sealed
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    created_at = models.DateTimeField(default=timezone.now)  # set from the service clock on add
    removed_at = models.DateTimeField(null=True, blank=True)
    removed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="+")

    class Meta:
        db_table = "branch_marketers"
        indexes = [models.Index(fields=["branch", "removed_at"], name="ix_branch_marketer")]


class MarketerWeek(models.Model):
    """A marketer's figures for a week (Saturday start), sealed {metric: number}."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    marketer = models.ForeignKey(Marketer, on_delete=models.PROTECT, related_name="weeks")
    week_start = models.DateField()
    values_enc = models.BinaryField()
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_marketer_weeks"
        constraints = [models.UniqueConstraint(fields=["marketer", "week_start"], name="uq_branch_marketer_week")]


class MarketerTarget(models.Model):
    """A marketer's monthly targets, sealed {metric: number}; a week expects a quarter."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    marketer = models.ForeignKey(Marketer, on_delete=models.PROTECT, related_name="targets")
    month = models.DateField()  # the first of the month
    targets_enc = models.BinaryField()
    set_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_marketer_targets"
        constraints = [models.UniqueConstraint(fields=["marketer", "month"], name="uq_branch_marketer_target")]


class ProgramTarget(models.Model):
    """A branch's monthly target of registrations per marketing programme,
    sealed {programme key: number} — set by its manager or the executive."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    month = models.DateField()  # the first of the month
    targets_enc = models.BinaryField()
    set_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_program_targets"
        constraints = [models.UniqueConstraint(fields=["branch", "month"], name="uq_branch_program_target")]


EVAL_STATUSES = [
    ("draft", "مسودة"),
    ("manager", "بانتظار مدير الفرع"),
    ("regional", "بانتظار المدير الإقليمي"),
    ("executive", "بانتظار المدير التنفيذي"),
    ("approved", "معتمد"),
    ("returned", "أُعيد للمقيّم"),
]
EVAL_KINDS = [
    ("staff", "موظف يقيّمه رئيس القسم"),
    ("head", "رئيس قسم يقيّمه مدير الفرع"),
    # «تدريجيًا للإدارة» (2027-01-02): المدير الإقليمي يقيّم مديري فروعه، والمدير التنفيذي الإقليميين.
    ("manager", "مدير فرع يقيّمه المدير الإقليمي"),
    ("regional", "مدير إقليمي يقيّمه المدير التنفيذي"),
]


class EmployeeEvaluation(models.Model):
    """«تقييم الموظفين» (user decision 2026-12-31): once a month a department head
    evaluates the branch's employees and the branch manager its department heads;
    a head's evaluation is approved by the branch manager first (2026-12-31, «لازم
    يعتمد مدير الفرع»), then the regional manager, then the executive director; after the final
    approval the evaluation goes to the employee as a PDF in a correspondence.
    The employee sees nothing of it in the system. Scores, notes and the items
    as they were are sealed (`content_enc`); a return's reason too."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    branch = models.ForeignKey("org.Branch", on_delete=models.PROTECT, related_name="+")
    month = models.DateField()  # the first of the month
    employee = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    evaluator = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    kind = models.CharField(max_length=8, choices=EVAL_KINDS)
    department = models.CharField(max_length=12, blank=True, default="")  # the head's, for «staff»
    content_enc = models.BinaryField()
    status = models.CharField(max_length=10, choices=EVAL_STATUSES, default="draft")
    submitted_at = models.DateTimeField(null=True, blank=True)
    manager_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="+")
    manager_at = models.DateTimeField(null=True, blank=True)
    regional_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name="+")
    regional_at = models.DateTimeField(null=True, blank=True)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name="+")
    approved_at = models.DateTimeField(null=True, blank=True)
    returned_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                    related_name="+")
    returned_at = models.DateTimeField(null=True, blank=True)
    return_enc = models.BinaryField(null=True, blank=True)
    file = models.ForeignKey("correspondence.StoredFile", on_delete=models.PROTECT, null=True, blank=True,
                             related_name="+")
    correspondence = models.ForeignKey("correspondence.Correspondence", on_delete=models.PROTECT, null=True,
                                       blank=True, related_name="+")
    sent_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True,
                                related_name="+")
    sent_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "branch_employee_evals"
        constraints = [models.UniqueConstraint(fields=["employee", "month"], name="uq_branch_employee_eval")]
        indexes = [models.Index(fields=["branch", "month"])]
