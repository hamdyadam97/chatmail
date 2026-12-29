"""Custom user account models per docs/phase1/04-erd.md §4.2 (ب).

The User model deliberately does NOT use django.contrib.auth's
PermissionsMixin: authorization is handled by apps.authorization
(RBAC + organizational scope), and Django's contrib Permission coupling
is intentionally absent from this project.
"""
import uuid

from django.contrib.auth.models import AbstractBaseUser, BaseUserManager
from django.db import models


class Honorific(models.Model):
    """A title shown before names: أ. · د. · أ.د. · م. … (the administrator's list)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=40, unique=True)
    sort_order = models.PositiveIntegerField(default=100)

    class Meta:
        db_table = "honorifics"
        ordering = ["sort_order", "name"]


class Position(models.Model):
    """A position shown after names: الوكيل العام · المدير التنفيذي … Its order
    sets who comes first in people lists. Display only: it grants nothing —
    permissions come from roles (apps.authorization)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=80, unique=True)
    sort_order = models.PositiveIntegerField(default=100)

    class Meta:
        db_table = "positions"
        ordering = ["sort_order", "name"]


class UserManager(BaseUserManager):
    def create_user(self, username, password=None, **extra_fields):
        if not username:
            raise ValueError("username is required")
        user = self.model(username=username, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, username, password=None, **extra_fields):
        extra_fields.setdefault("is_active", True)
        extra_fields.setdefault("must_change_password", False)
        return self.create_user(username, password, **extra_fields)


class User(AbstractBaseUser):
    MFA_METHODS = [
        ("totp", "TOTP"),
        ("webauthn", "WebAuthn"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    username = models.CharField(max_length=64, unique=True)
    # password: Argon2id hash, inherited from AbstractBaseUser (ERD: password_hash).
    first_name = models.CharField(max_length=128, blank=True, default="")
    last_name = models.CharField(max_length=128, blank=True, default="")
    full_name = models.CharField(max_length=255, blank=True, default="", db_index=True)
    phone = models.CharField(max_length=32, blank=True, default="")
    optional_email = models.EmailField(null=True, blank=True, unique=True)
    # Set by an account manager: every in-app notification is also e-mailed
    # here (fixed title + who + a link — never content). Empty = off.
    notify_email = models.EmailField(blank=True, default="")
    is_active = models.BooleanField(default=True)
    must_change_password = models.BooleanField(default=False)
    mfa_enabled = models.BooleanField(default=False)
    mfa_method = models.CharField(max_length=16, choices=MFA_METHODS, blank=True, default="")
    # Server-side encrypted (Fernet) TOTP secret; login-only data, never E2EE.
    # While MFA setup is pending this holds the unconfirmed secret.
    mfa_secret_ciphertext = models.BinaryField(null=True, blank=True)
    password_changed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    # ERD names this last_login_at; replaces AbstractBaseUser.last_login.
    last_login_at = models.DateTimeField(null=True, blank=True)
    # Last authenticated request (user decision 2026-12-29): a session renews
    # itself for weeks, so last_login_at alone says nothing about who still
    # opens the system. Written at most every ACTIVITY_STEP (authentication.py).
    last_active_at = models.DateTimeField(null=True, blank=True)
    deactivated_at = models.DateTimeField(null=True, blank=True)
    deactivation_reason = models.CharField(max_length=255, blank=True, default="")
    # Permanently deleted (accounts.deletion.purge): an empty shell kept only so
    # what the employee sent stays readable to its recipients as «موظف محذوف».
    purged_at = models.DateTimeField(null=True, blank=True)
    # Title shown before the name (د. / م. …) and position (المدير التنفيذي …),
    # both from lists the administrator keeps (user decision 2026-12-05).
    honorific = models.ForeignKey("accounts.Honorific", null=True, blank=True, on_delete=models.SET_NULL,
                                  related_name="+")
    position = models.ForeignKey("accounts.Position", null=True, blank=True, on_delete=models.SET_NULL,
                                 related_name="+")
    # What everyone sees: title + name (kept in step by save()).
    display_name = models.CharField(max_length=300, blank=True, default="")

    USERNAME_FIELD = "username"
    REQUIRED_FIELDS: list = []

    objects = UserManager()

    # Remove the inherited last_login field in favour of last_login_at.
    last_login = None

    class Meta:
        db_table = "users"

    def compose_display_name(self) -> str:
        """«د. خالد الدوسري»: the title (if any) before the name. `full_name`
        stays the bare name, so sorting and search are by the name itself."""
        name = self.full_name or self.get_full_name() or self.username
        label = self.honorific.name if self.honorific_id else ""
        return f"{label} {name}".strip() if label else name

    def save(self, *args, **kwargs):
        if not self.full_name:
            self.full_name = self.get_full_name() or self.username
        self.display_name = self.compose_display_name()
        fields = kwargs.get("update_fields")
        if fields is not None and "display_name" not in fields and \
                {"full_name", "honorific", "first_name", "last_name", "username"} & set(fields):
            kwargs["update_fields"] = [*fields, "display_name"]
        super().save(*args, **kwargs)

    @property
    def shown_name(self) -> str:
        """The name to put in front of people (title + name)."""
        return self.display_name or self.full_name or self.username

    @property
    def position_label(self) -> str:
        """The position chosen from the list, else the free-text job title of the primary membership."""
        if self.position_id:
            return self.position.name
        m = next((m for m in self.memberships.all() if m.is_primary), None)
        return m.job_title if m else ""

    def get_full_name(self):
        return " ".join(part for part in [self.first_name, self.last_name] if part).strip()

    def has_perm(self, perm, obj=None):
        # No contrib-Permission coupling; authorization is scope-based (apps.authorization).
        return False

    def has_perms(self, perm_list, obj=None):
        return False

    def has_module_perms(self, app_label):
        return False

    def __str__(self):
        return self.username


class TrustedDevice(models.Model):
    """A browser/app the user signed in from (one row per user + browser +
    platform). Login sessions hang off it. It holds no keys: mail content is
    encrypted at rest on the server (apps.vault)."""

    STATUS = [
        ("pending", "Pending"),
        ("active", "Active"),
        ("approved", "Approved"),
        ("revoked", "Revoked"),
        ("retired", "Retired"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="trusted_devices")
    device_label = models.CharField(max_length=255)
    platform = models.CharField(max_length=64, blank=True, default="")
    app_version = models.CharField(max_length=64, blank=True, default="")
    status = models.CharField(max_length=16, choices=STATUS, default="pending")
    last_seen_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    # SHA-256 of the long-lived httpOnly device cookie: this browser has been
    # approved for this account (see LoginApproval). NULL = not yet.
    browser_token_hash = models.CharField(max_length=64, null=True, blank=True, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "trusted_devices"
        indexes = [
            models.Index(fields=["user", "status"], name="idx_device_user_status"),
        ]

    def __str__(self):
        return f"{self.user_id}:{self.device_label}"


class UserSession(models.Model):
    """Refresh-token session. Only the sha256 hex digest of the opaque
    refresh token is stored — the raw token lives solely in the
    httpOnly cookie."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="sessions")
    device = models.ForeignKey(
        TrustedDevice, on_delete=models.SET_NULL, null=True, blank=True, related_name="sessions"
    )
    refresh_token_hash = models.CharField(max_length=64, unique=True)  # sha256 hex
    ip = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_reason = models.CharField(max_length=64, blank=True, default="")
    # Set when this session is rotated: the session that replaced it. Lets a
    # refresh whose response was lost (page navigated / closed mid-request)
    # recover within a short grace window instead of logging the user out.
    replaced_by = models.ForeignKey(
        "self", on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )

    class Meta:
        db_table = "user_sessions"
        indexes = [
            models.Index(fields=["user", "revoked_at"], name="idx_session_user_revoked"),
        ]

    def __str__(self):
        return f"session:{self.user_id}"


class LoginIntent(models.Model):
    """Short-lived login intent issued when a user with MFA passes the
    password check. The MFA verify step exchanges the signed mfa_token
    (which embeds this id) for a session. One-time use."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="login_intents")
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "login_intents"

    def __str__(self):
        return f"intent:{self.user_id}"


class LoginApproval(models.Model):
    """A login from a browser this account has not used before (user
    decision 2026-10-31): the password was right, but the session is issued
    only after the user types a one-time code that was sent to the system
    administrators (in-app + e-mail). The code is sealed at rest (apps.vault)
    so the admin page can show it; it is never logged."""

    STATUS = [
        ("pending", "بانتظار الكود"),
        ("used", "استُخدم"),
        ("rejected", "مرفوض"),
        ("expired", "منتهي"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="login_approvals")
    code_enc = models.BinaryField()
    status = models.CharField(max_length=16, choices=STATUS, default="pending")
    attempts = models.IntegerField(default=0)
    device_label = models.CharField(max_length=255, blank=True, default="")
    ip = models.GenericIPAddressField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    decided_at = models.DateTimeField(null=True, blank=True)
    rejected_by = models.ForeignKey(
        User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    # Where the user asked the code to go (user decision 2026-11-24): "self"
    # (their own signed-in browsers) and/or "admin".
    # Comma-separated; empty = not sent yet.
    sent_to = models.CharField(max_length=32, blank=True, default="")

    @property
    def channels(self) -> set[str]:
        return {c for c in self.sent_to.split(",") if c}

    class Meta:
        db_table = "login_approvals"
        indexes = [models.Index(fields=["status", "expires_at"], name="idx_login_approval_pending")]
