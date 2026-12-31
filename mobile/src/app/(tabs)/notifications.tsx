/** الإشعارات: عناوين عامة فقط (لا محتوى)، والضغط يفتح المراسلة أو طلبات الدخول. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';

import { Empty, Header, IconName, Loading, T, tap } from '@/components/ui';
import { api, errorText } from '@/lib/api';
import { shortDate } from '@/lib/format';
import { colors, font, row } from '@/lib/theme';
import type { AppNotification, Page } from '@/lib/types';

const ICONS: Record<string, IconName> = {
  new_correspondence: 'mail',
  correspondence_reply: 'arrow-undo',
  correspondence_forward: 'arrow-redo',
  approval_requested: 'checkmark-done-circle',
  approval_awaiting_manager: 'hourglass',
  approval_overridden: 'flash',
  approval_reminder: 'alarm-outline',
  approval_delivered: 'paper-plane',
  approval_delivery_failed: 'warning',
  approval_to_execute: 'cash-outline',
  approval_executed: 'checkmark-done',
  approval_not_executed: 'close-circle-outline',
  approval_watch_approved: 'checkmark-circle-outline',
  approval_watch_rejected: 'close-circle-outline',
  approval_watch_filed: 'eye-outline',
  approval_reopen_requested: 'refresh-circle-outline',
  approval_reopened: 'refresh-circle',
  approval_reopen_refused: 'close-circle-outline',
  approval_to_audit: 'shield-checkmark-outline',
  approval_audit_flagged: 'alert-circle-outline',
  approval_audit_noted: 'alert-circle-outline',
  approval_audited: 'shield-checkmark',
  approval_audit_due: 'timer-outline',
  approval_audit_auto: 'shield-checkmark-outline',
  approval_presigned: 'create-outline',
  approval_disputed: 'alert-circle',
  branch_audit_new: 'clipboard-outline',
  branch_audit_due: 'timer-outline',
  branch_audit_overdue: 'warning-outline',
  branch_audit_escalated: 'warning',
  branch_audit_still_open: 'alarm',
  branch_audit_answered: 'chatbox-ellipses-outline',
  branch_audit_returned: 'arrow-undo-outline',
  branch_audit_closed: 'checkmark-done-outline',
  branch_audit_decision: 'hammer-outline',
  branch_audit_watch_filed: 'clipboard-outline',
  task_order_new: 'add-circle-outline',
  task_order_due: 'timer-outline',
  task_order_late: 'warning-outline',
  task_order_created: 'checkmark-done-outline',
  task_order_decision: 'hammer-outline',
  task_order_comment: 'chatbubble-ellipses-outline',
  task_order_question: 'help-circle-outline',
  branch_meeting_due: 'people-outline',
  branch_meeting_started: 'people',
  branch_meeting_remind: 'timer-outline',
  branch_meeting_missed: 'close-circle-outline',
  branch_meeting_warning: 'warning',
  branch_meeting_head_warning: 'warning-outline',
  branch_weekly_due: 'document-text-outline',
  branch_weekly_submitted: 'document-text',
  branch_visit_scheduled: 'calendar-outline',
  branch_visit_cancelled: 'close-circle-outline',
  branch_visit_recorded: 'clipboard',
  branch_visit_answered: 'chatbox-ellipses-outline',
  branch_visit_record_due: 'timer-outline',
  branch_visit_overdue: 'alarm-outline',
  branch_visit_logged: 'document-attach-outline',
  branch_wka_due: 'create-outline',
  branch_wka_submitted: 'ribbon-outline',
  branch_wka_reopened: 'lock-open-outline',
  employee_eval_pending: 'person-circle-outline',
  employee_eval_returned: 'arrow-undo-outline',
  employee_eval_approved: 'checkmark-done-circle-outline',
  reminder_meeting: 'people-outline',
  reminder_task: 'clipboard-outline',
  reminder_task_overdue: 'alarm',
  reminder_note: 'alarm-outline',
  reminder_assigned: 'calendar-outline',
  reminder_done: 'checkmark-done',
  appointment_requested: 'calendar',
  appointment_confirmed: 'calendar-number',
  appointment_declined: 'calendar-clear-outline',
  appointment_proposed: 'swap-horizontal',
  appointment_proposal_rejected: 'close-circle-outline',
  appointment_cancelled: 'close-circle-outline',
  appointment_expired: 'hourglass-outline',
  announcement: 'megaphone',
  announcement_reminder: 'megaphone',
  announcement_ack_overdue: 'warning-outline',
  announcement_ack_violations: 'people-circle-outline',
  announcement_ack_decision: 'document-text-outline',
  correspondence_due_soon: 'time',
  correspondence_overdue: 'alarm',
  correspondence_overdue_sender: 'alarm',
  external_mail: 'globe',
  login_approval: 'key',
};

export default function NotificationsScreen() {
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const page = await api<Page<AppNotification>>('/notifications/?page=1');
      setItems(page.results);
      setError(null);
    } catch (err) {
      setError(errorText(err));
      setItems((prev) => prev ?? []);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const openOne = async (n: AppNotification) => {
    tap();
    if (!n.read_at) {
      setItems((prev) => prev?.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)) ?? null);
      void api(`/notifications/${n.id}/read/`, { method: 'POST' }).catch(() => undefined);
    }
    if (n.ref_type === 'correspondence' && n.ref_id) router.push(`/mail/${n.ref_id}`);
    else if (n.ref_type === 'approval_request' && n.ref_id) router.push(`/approvals/${n.ref_id}`);
    else if (n.ref_type === 'branch_audit' && n.ref_id) router.push(`/branch-audits/${n.ref_id}`);
    else if (n.ref_type === 'task_order' && n.ref_id) router.push(`/task-orders/${n.ref_id}`);
    else if (n.ref_type === 'branch_meeting') router.push(n.ref_id ? `/branch-meetings/${n.ref_id}` : '/branch-meetings');
    else if (n.ref_type === 'branch_wka') router.push(n.ref_id ? `/branch-meetings/wka/${n.ref_id}` : '/branch-meetings/wka');
    else if (n.ref_type === 'branch_weekly' || n.ref_type === 'employee_eval') router.push('/branch-meetings');
    else if (n.ref_type === 'announcement' && n.ref_id) router.push(`/announcements/${n.ref_id}`);
    else if (n.ref_type === 'external_message' && n.ref_id) router.push(`/external/${n.ref_id}`);
    else if (n.ref_type === 'reminder' && n.ref_id) router.push(`/reminders/${n.ref_id}`);
    else if (n.ref_type === 'appointment' && n.ref_id) router.push(`/appointments/${n.ref_id}`);
    else if (n.ref_type === 'login_approval') router.push('/login-approvals');
  };

  const readAll = async () => {
    await api('/notifications/read-all/', { method: 'POST' }).catch(() => undefined);
    void load();
  };

  const unread = items?.some((n) => !n.read_at);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header
        title="الإشعارات"
        back={router.canGoBack()}
        right={
          unread ? (
            <Pressable hitSlop={8} onPress={readAll}>
              <Text style={{ color: colors.navy, fontSize: 15, fontWeight: '600' }}>قراءة الكل</Text>
            </Pressable>
          ) : undefined
        }
      />
      {items === null ? (
        <Loading />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(n) => n.id}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
              tintColor={colors.navy}
              colors={[colors.navy]}
            />
          }
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          contentContainerStyle={{ paddingTop: 6, flexGrow: 1 }}
          ListEmptyComponent={
            error ? <Empty icon="cloud-offline-outline" title="تعذر التحميل" hint={error} /> : <Empty icon="notifications-off-outline" title="لا إشعارات" />
          }
          renderItem={({ item: n }) => (
            <Pressable
              onPress={() => void openOne(n)}
              style={({ pressed }) => [styles.row, { flexDirection: row }, !n.read_at && { backgroundColor: colors.bg }, pressed && { backgroundColor: colors.navySoft }]}
            >
              <View style={[styles.icon, !n.read_at && { backgroundColor: colors.goldSoft }]}>
                <Ionicons name={ICONS[n.kind] ?? 'notifications'} size={20} color={n.read_at ? colors.navy : colors.gold} />
              </View>
              <T style={[styles.title, !n.read_at && { fontWeight: '800' }]} numberOfLines={2}>
                {n.title}
              </T>
              <Text style={styles.date}>{shortDate(n.created_at)}</Text>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 15, backgroundColor: colors.card, marginHorizontal: 14, borderRadius: 18 },
  sep: { height: 8 },
  icon: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.navySoft, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: font.body, fontWeight: '600' },
  date: { fontSize: font.tiny, color: colors.textMuted },
});
