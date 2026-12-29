import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { ChatSocket } from '../chat/ws';
import { notificationsApi, notificationsWsUrl, type AppNotification } from './api';

/** ما يجب إعادة جلبه عند وصول إشعار حي من كل نوع. */
const INVALIDATES: Record<string, string[][]> = {
  new_correspondence: [['correspondences'], ['correspondence-counts']],
  correspondence_reply: [['correspondences'], ['correspondence-counts'], ['correspondence']],
  correspondence_forward: [['correspondences'], ['correspondence-counts']],
  approval_requested: [['approvals']],
  approval_decided: [['approvals']],
  approval_approved: [['approvals']],
  approval_rejected: [['approvals']],
  approval_returned: [['approvals']],
  approval_deferred: [['approvals']],
  approval_comment: [['approvals']],
  approval_comment_reply: [['approvals']],
  approval_reopen_requested: [['approvals']],
  approval_reopened: [['approvals']],
  approval_reopen_refused: [['approvals']],
  approval_step_approved: [['approvals']],
  approval_awaiting_manager: [['approvals']],
  approval_overridden: [['approvals']],
  approval_reminder: [['approvals']],
  approval_delivered: [['approvals'], ['correspondences']],
  approval_delivery_failed: [['approvals']],
  approval_to_execute: [['approvals']],
  approval_executed: [['approvals']],
  approval_not_executed: [['approvals']],
  approval_watch_approved: [['approvals']],
  approval_watch_rejected: [['approvals']],
  approval_watch_filed: [['approvals']],
  approval_to_audit: [['approvals']],
  approval_audit_flagged: [['approvals']],
  approval_audit_noted: [['approvals']],
  approval_audited: [['approvals']],
  approval_audit_due: [['approvals']],
  approval_audit_auto: [['approvals']],
  approval_presigned: [['approvals']],
  approval_disputed: [['approvals']],
  branch_audit_new: [['branch-audits']],
  branch_audit_due: [['branch-audits']],
  branch_audit_overdue: [['branch-audits']],
  branch_audit_escalated: [['branch-audits']],
  branch_audit_still_open: [['branch-audits']],
  branch_audit_answered: [['branch-audits']],
  branch_audit_returned: [['branch-audits']],
  branch_audit_closed: [['branch-audits']],
  branch_audit_decision: [['branch-audits']],
  branch_audit_watch_filed: [['branch-audits']],
  task_order_new: [['task-orders'], ['correspondences'], ['correspondence-counts']],
  task_order_due: [['task-orders']],
  task_order_late: [['task-orders']],
  task_order_created: [['task-orders']],
  task_order_decision: [['task-orders']],
  task_order_comment: [['task-orders']],
  task_order_question: [['task-orders']],
  branch_meeting_due: [['branch-meetings']],
  branch_meeting_started: [['branch-meetings']],
  branch_meeting_remind: [['branch-meetings']],
  branch_meeting_missed: [['branch-meetings']],
  branch_meeting_warning: [['branch-meetings']],
  branch_meeting_head_warning: [['branch-meetings']],
  branch_weekly_due: [['branch-meetings']],
  branch_weekly_submitted: [['branch-meetings']],
  branch_visit_scheduled: [['branch-meetings']],
  branch_visit_cancelled: [['branch-meetings']],
  branch_visit_recorded: [['branch-meetings']],
  branch_visit_answered: [['branch-meetings']],
  branch_visit_record_due: [['branch-meetings']],
  branch_visit_overdue: [['branch-meetings']],
  branch_visit_logged: [['branch-meetings']],
  branch_wka_due: [['branch-meetings']],
  branch_wka_submitted: [['branch-meetings']],
  branch_wka_reopened: [['branch-meetings']],
  reminder_meeting: [['reminders']],
  reminder_task: [['reminders']],
  reminder_task_overdue: [['reminders']],
  reminder_note: [['reminders']],
  reminder_assigned: [['reminders']],
  reminder_done: [['reminders']],
  appointment_requested: [['appointments']],
  appointment_confirmed: [['appointments'], ['reminders']],
  appointment_declined: [['appointments']],
  appointment_proposed: [['appointments']],
  appointment_proposal_rejected: [['appointments']],
  appointment_cancelled: [['appointments'], ['reminders']],
  appointment_expired: [['appointments']],
  device_alert: [['devices']],
  announcement: [['announcements']],
  announcement_reminder: [['announcements']],
  correspondence_due_soon: [['correspondences'], ['correspondence-counts']],
  correspondence_overdue: [['correspondences'], ['correspondence-counts']],
  correspondence_overdue_sender: [['correspondences']],
  external_mail: [['external-messages'], ['external-mailbox']],
  login_approval: [['login-approvals']],
};

/**
 * جرس الإشعارات + اتصال WS واحد على مستوى التطبيق (/ws/notifications/ بتذكرة
 * لمرة واحدة، وإعادة اتصال بتباعد أسّي). الإطارات عامة الصياغة؛ لا محتوى.
 */
export function NotificationBell() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['notifications', 'unread-count'],
    queryFn: notificationsApi.unreadCount,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    const socket = new ChatSocket(
      'notifications',
      async () => (await notificationsApi.wsTicket()).ticket,
      (_id, ticket) => notificationsWsUrl(ticket),
      {
        onEvent: (raw) => {
          const frame = raw as unknown as { type?: string; notification?: AppNotification };
          if (frame.type !== 'notification' || !frame.notification) return;
          void queryClient.invalidateQueries({ queryKey: ['notifications'] });
          for (const key of INVALIDATES[frame.notification.kind] ?? []) {
            void queryClient.invalidateQueries({ queryKey: key });
          }
        },
        onResync: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
        onRemoved: () => undefined,
      },
    );
    socket.connect();
    return () => socket.close();
  }, [queryClient]);

  const unread = data?.unread ?? 0;
  // العدد في عنوان التبويب يظهر حتى والتبويب في الخلفية.
  useEffect(() => {
    const base = 'نظام المراسلات الداخلية';
    document.title = unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${base}` : base;
  }, [unread]);
  return (
    <Link
      to="/notifications"
      className="relative rounded-lg p-2 text-gray-600 hover:bg-gray-100"
      aria-label={unread ? `الإشعارات — ${unread} غير مقروء` : 'الإشعارات'}
    >
      <Bell className="h-5 w-5" />
      {unread > 0 && (
        <span className="absolute -end-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-semibold text-white">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
