/** `/api/v1/audit-logs/*` — سجل تدقيق للقراءة فقط (معرّفات وأعداد، لا محتوى). */
import { apiFetch } from '../../shared/api';

export interface AuditRow {
  id: number;
  created_at: string;
  action: string;
  actor: { id: string; username: string; full_name: string } | null;
  actor_device_id: string | null;
  target_type: string;
  target_id: string | null;
  org_scope: string;
  ip: string | null;
  user_agent: string;
  metadata: Record<string, unknown>;
}

export interface AuditFilters {
  action?: string;
  actor?: string;
  target_type?: string;
  from?: string;
  to?: string;
  page?: number;
}

export const auditApi = {
  list: (f: AuditFilters) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) q.set(k, String(v));
    return apiFetch<{ count: number; next: string | null; previous: string | null; results: AuditRow[] }>(
      `/audit-logs/?${q.toString()}`,
    );
  },
  actions: () => apiFetch<string[]>('/audit-logs/actions/'),
  mine: () => apiFetch<AuditRow[]>('/audit-logs/mine/'),
};

/** تسميات عربية لأشهر الأحداث؛ غيرها يُعرض بمعرّفه. */
export const ACTION_LABELS: Record<string, string> = {
  login: 'تسجيل دخول',
  login_failed: 'محاولة دخول فاشلة',
  login_mfa_challenge_issued: 'طلب رمز التحقق الثنائي',
  logout: 'تسجيل خروج',
  password_changed: 'تغيير كلمة المرور',
  password_reset: 'إعادة تعيين كلمة المرور (من المسؤول)',
  account_deleted: 'حذف حساب لم يُستخدم',
  employees_exported: 'تصدير قائمة الموظفين',
  user_renamed: 'تعديل اسم موظف',
  username_changed: 'تغيير اسم الدخول',
  account_purged: 'حذف نهائي لموظف',
  signature_saved: 'حفظ توقيع',
  signature_verified: 'تحقق من رمز توقيع',
  approval_approver_removed: 'إزالة معتمد من طلب',
  signature_deleted: 'حذف توقيع',
  approval_workflow_retired: 'إيقاف نوع طلب',
  profile_updated: 'تعديل بيانات التواصل الشخصية',
  mfa_setup: 'بدء إعداد التحقق الثنائي',
  mfa_enabled: 'تفعيل التحقق الثنائي',
  mfa_disabled: 'تعطيل التحقق الثنائي',
  mfa_verify_failed: 'رمز تحقق خاطئ',
  session_revoked: 'إلغاء جلسة',
  key_event: 'حدث مفاتيح',
  device_added: 'إضافة جهاز',
  device_approved: 'اعتماد جهاز',
  device_revoked: 'إبطال جهاز',
  correspondence_sent: 'إرسال مراسلة',
  forward: 'إحالة',
  correspondence_history_shared: 'إتاحة رسائل سابقة لمستلم جديد',
  branch_meeting_started: 'بدء الاجتماع اليومي للفرع',
  branch_meeting_checked_in: 'تسجيل حضور الاجتماع اليومي',
  branch_meeting_item: 'كتابة تقرير قسم في الاجتماع اليومي',
  branch_meeting_item_approved: 'اعتماد المدير لتقرير قسم',
  branch_meeting_field_added: 'إضافة خانة لتقرير قسم',
  branch_meeting_field_removed: 'إزالة خانة من تقرير قسم',
  branch_meeting_action_added: 'إضافة توصية في الاجتماع اليومي',
  branch_meeting_action_done: 'توصية تمت',
  branch_meeting_action_open: 'إعادة فتح توصية',
  branch_meeting_action_dropped: 'إلغاء توصية',
  branch_weekly_notes: 'ملاحظات المدير على التقرير الأسبوعي',
  branch_weekly_submitted: 'تسليم التقرير الشامل الأسبوعي',
  branch_wka_values: 'أرقام تقييم WKA للفرع',
  branch_wka_targets: 'المستهدف في تقييم WKA',
  branch_wka_off: 'بنود «لا ينطبق» في تقييم WKA',
  branch_wka_proof_added: 'إرفاق كشف إثبات لتقييم WKA',
  branch_wka_proof_removed: 'حذف كشف إثبات من تقييم WKA',
  branch_wka_config: 'معايير وأوزان تقييم WKA',
  branch_visit_scheduled: 'تحديد زيارة إشرافية لفرع',
  branch_visit_recorded: 'تسجيل محضر وتقييم زيارة إشرافية',
  branch_visit_answered: 'رد مدير الفرع على محضر الزيارة الإشرافية',
  branch_visit_cancelled: 'إلغاء زيارة إشرافية',
  branch_wka_submitted: 'تسليم تقييم WKA بتوقيع التعهد',
  branch_wka_reopened: 'إعادة فتح تقييم WKA للتعديل',
  branch_meeting_decisions: 'كتابة قرارات الاجتماع اليومي',
  branch_meeting_confirmed: 'تأكيد محضر الاجتماع اليومي',
  branch_meeting_closed: 'قفل محضر الاجتماع اليومي',
  branch_meeting_auto_closed: 'قفل النظام لمحضر الاجتماع اليومي',
  branch_meeting_missed: 'لم يُعقد الاجتماع اليومي',
  branch_meeting_exempt: 'يوم معفى — إجازة مدير الفرع',
  branch_meeting_warning: 'إنذار الاجتماع اليومي',
  branch_meeting_settings: 'إعدادات الاجتماع اليومي',
  branch_meeting_leave_added: 'تسجيل إجازة (الاجتماع اليومي)',
  branch_meeting_leave_removed: 'حذف إجازة (الاجتماع اليومي)',
  branch_meeting_holiday_added: 'تسجيل إجازة رسمية',
  branch_meeting_holiday_removed: 'حذف إجازة رسمية',
  approval_requested: 'طلب اعتماد',
  approval_decided: 'قرار اعتماد',
  approval_deferred: 'تأجيل طلب اعتماد',
  approval_commented: 'تعليق على طلب اعتماد',
  approval_resubmitted: 'إعادة إرسال طلب اعتماد',
  announcement_published: 'نشر تعميم',
  announcement_acknowledged: 'إقرار تعميم',
  unauthorized_access_denied: 'محاولة وصول غير مصرح',
  report_viewed: 'عرض تقرير',
  audit_log_viewed: 'عرض سجل التدقيق',
};
