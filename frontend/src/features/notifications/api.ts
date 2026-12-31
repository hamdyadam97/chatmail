/**
 * `/api/v1/notifications/*` — إشعارات عامة الصياغة فقط (لا محتوى؛ SEC-11).
 */
import { apiFetch } from '../../shared/api';

export type NotificationKind =
  | 'new_correspondence'
  | 'correspondence_reply'
  | 'correspondence_forward'
  | 'approval_requested'
  | 'approval_decided'
  | 'approval_approved'
  | 'approval_rejected'
  | 'approval_returned'
  | 'approval_deferred'
  | 'approval_comment'
  | 'approval_comment_reply'
  | 'approval_reopen_requested'
  | 'approval_reopened'
  | 'approval_reopen_refused'
  | 'approval_step_approved'
  | 'approval_awaiting_manager'
  | 'approval_overridden'
  | 'approval_reminder'
  | 'approval_delivered'
  | 'approval_delivery_failed'
  | 'approval_to_execute'
  | 'approval_executed'
  | 'approval_not_executed'
  | 'reminder_meeting'
  | 'reminder_task'
  | 'reminder_task_overdue'
  | 'reminder_note'
  | 'reminder_assigned'
  | 'reminder_done'
  | 'appointment_requested'
  | 'appointment_confirmed'
  | 'appointment_declined'
  | 'appointment_proposed'
  | 'appointment_proposal_rejected'
  | 'appointment_cancelled'
  | 'appointment_expired'
  | 'device_alert'
  | 'announcement'
  | 'announcement_reminder'
  | 'announcement_ack_overdue'
  | 'announcement_ack_violations'
  | 'announcement_ack_decision'
  | 'correspondence_due_soon'
  | 'correspondence_overdue'
  | 'correspondence_overdue_sender'
  | 'external_mail'
  | 'branch_audit_new'
  | 'branch_audit_due'
  | 'branch_audit_overdue'
  | 'branch_audit_escalated'
  | 'branch_audit_still_open'
  | 'branch_audit_answered'
  | 'branch_audit_returned'
  | 'branch_audit_closed'
  | 'branch_audit_decision'
  | 'branch_audit_watch_filed'
  | 'task_order_new'
  | 'task_order_due'
  | 'task_order_late'
  | 'task_order_created'
  | 'task_order_decision'
  | 'task_order_comment'
  | 'task_order_question'
  | 'branch_meeting_due'
  | 'branch_meeting_started'
  | 'branch_meeting_remind'
  | 'branch_meeting_missed'
  | 'branch_meeting_warning'
  | 'branch_meeting_head_warning'
  | 'branch_weekly_due'
  | 'branch_weekly_submitted'
  | 'branch_visit_scheduled'
  | 'branch_visit_cancelled'
  | 'branch_visit_recorded'
  | 'branch_visit_answered'
  | 'branch_visit_record_due'
  | 'branch_visit_overdue'
  | 'branch_visit_logged'
  | 'branch_wka_due'
  | 'branch_wka_submitted'
  | 'branch_wka_reopened';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  ref_type: string;
  ref_id: string | null;
  created_at: string;
  read_at: string | null;
}

export interface NotificationPage {
  count: number;
  next: string | null;
  previous: string | null;
  results: AppNotification[];
}

export const notificationsApi = {
  list: (page = 1, unread = false) =>
    apiFetch<NotificationPage>(`/notifications/?page=${page}${unread ? '&unread=1' : ''}`),
  unreadCount: () => apiFetch<{ unread: number }>('/notifications/unread-count/'),
  markRead: (id: string) => apiFetch<null>(`/notifications/${id}/read/`, { method: 'POST' }),
  markAllRead: () => apiFetch<null>('/notifications/read-all/', { method: 'POST' }),
  wsTicket: () => apiFetch<{ ticket: string }>('/notifications/ws-ticket/'),
};

/** وجهة الإشعار داخل التطبيق (حسب نوع المرجع). */
export function notificationTarget(n: AppNotification): string {
  if (n.ref_type === 'correspondence' && n.ref_id) return `/correspondence/${n.ref_id}`;
  if (n.ref_type === 'approval_request' && n.ref_id) return `/approvals/${n.ref_id}`;
  if (n.ref_type === 'branch_audit' && n.ref_id) return `/branch-audits/${n.ref_id}`;
  if (n.ref_type === 'task_order' && n.ref_id) return `/task-orders/${n.ref_id}`;
  if (n.ref_type === 'branch_meeting') return n.ref_id ? `/branch-meetings/${n.ref_id}` : '/branch-meetings';
  if (n.ref_type === 'branch_weekly' && n.ref_id) return `/branch-meetings/weekly/${n.ref_id}`;
  if (n.ref_type === 'branch_wka' && n.ref_id) return `/branch-meetings/wka/${n.ref_id}`;
  if (n.ref_type === 'employee_eval') return '/branch-meetings?tab=evals';
  if (n.ref_type === 'announcement' && n.ref_id) return `/announcements/${n.ref_id}`;
  if (n.ref_type === 'external_message' && n.ref_id) return `/mail/external/${n.ref_id}`;
  if (n.ref_type === 'reminder' && n.ref_id) return `/reminders/${n.ref_id}`;
  if (n.ref_type === 'appointment' && n.ref_id) return `/appointments/${n.ref_id}`;
  if (n.ref_type === 'login_approval') return '/login-approvals';
  return '/notifications';
}

export function notificationsWsUrl(ticket: string): string {
  const base = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://localhost:8000/api/v1';
  const wsBase = base.replace(/^http/, 'ws').replace(/\/api\/v1\/?$/, '');
  return `${wsBase}/ws/notifications/?ticket=${encodeURIComponent(ticket)}`;
}
