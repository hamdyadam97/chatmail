import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';
import { T, tap } from '@/components/ui';

import { approvalsApi, STATUS_LABELS, executionLabel, type ApprovalRequest, type Decision, type RequestStatus } from '@/lib/approvals';
import { shortDate } from '@/lib/format';
import { colors, font, radius, row } from '@/lib/theme';

const STYLES: Record<RequestStatus, { color: string; bg: string }> = {
  pending: { color: colors.goldText, bg: colors.goldSoft },
  approved: { color: colors.successText, bg: colors.successSoft },
  completed: { color: colors.successText, bg: colors.successSoft },
  rejected: { color: colors.danger, bg: colors.dangerSoft },
  returned: { color: colors.goldText, bg: colors.goldSoft },
  cancelled: { color: colors.textSoft, bg: colors.bg },
};

export function StatusChip({ status, request }: {
  status: RequestStatus;
  request?: Pick<ApprovalRequest, 'status' | 'executor' | 'execution_blocked_at' | 'audit_state' | 'audit_auto'>;
}) {
  const exec = request ? executionLabel(request) : null;
  if (exec) {
    const audit = status === 'completed' ? request?.audit_state : '';
    // «تدقيق تلقائي»: رمادي، ليتميّز عن «مدقَّق ✓» الأخضر.
    const s = audit === 'passed' && request?.audit_auto
      ? { color: colors.textSoft, bg: colors.chip }
      : audit === 'pending'
      ? { color: colors.info, bg: colors.navySoft }
      : audit === 'flagged'
        ? { color: colors.goldText, bg: colors.goldSoft }
        : status === 'completed'
      ? { color: colors.successText, bg: colors.successSoft }
      : request?.execution_blocked_at
        ? { color: colors.danger, bg: colors.dangerSoft }
        : { color: colors.info, bg: colors.navySoft };
    return <Text style={[styles.chip, { color: s.color, backgroundColor: s.bg }]}>{exec}</Text>;
  }
  const s = STYLES[status];
  return <Text style={[styles.chip, { color: s.color, backgroundColor: s.bg }]}>{STATUS_LABELS[status]}</Text>;
}

const DECIDED: Record<Decision, string> = { approved: 'اعتمد', rejected: 'رفض', returned: 'أعاده للمراجعة' };
const awaitsMe = (r: ApprovalRequest) => !!r.my_slot || r.my_early_step != null;

/** طلبات الاعتماد على المحادثة كلها — تُحدَّث مع كل عودة للشاشة (مثلًا بعد القرار). */
export function useThreadApprovals(correspondenceId: string | undefined) {
  const [items, setItems] = useState<ApprovalRequest[]>([]);
  useFocusEffect(
    useCallback(() => {
      if (!correspondenceId) return;
      approvalsApi.forCorrespondence(correspondenceId).then(setItems).catch(() => undefined);
    }, [correspondenceId]),
  );
  return items;
}

/** أعلى المحادثة: أين وصل طلب الاعتماد عليها، من قرر ومن يُنتظر، وآخر ملاحظة. الضغط يفتح الطلب. */
export function ThreadApprovals({ correspondenceId }: { correspondenceId: string }) {
  const items = useThreadApprovals(correspondenceId).filter((r) => r.status !== 'cancelled');
  if (!items.length) return null;
  return (
    <View style={{ gap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>
      {items.map((r) => {
        const people = r.steps.flatMap((s) => s.approvers.filter((a) => a.decision || s.status === 'active'));
        const notes = r.events.filter((e) => e.note);
        const last = notes[notes.length - 1];
        const mine = awaitsMe(r);
        return (
          <Pressable
            key={r.id}
            accessibilityRole="button"
            onPress={() => {
              tap();
              router.push(`/approvals/${r.id}`);
            }}
            style={({ pressed }) => [styles.box, mine && { borderColor: colors.gold }, pressed && { opacity: 0.85 }]}
          >
            <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
              <T style={{ flex: 1, fontWeight: '800', fontSize: font.small }}>{r.workflow_name || 'طلب اعتماد'}</T>
              <StatusChip status={r.status} request={r} />
            </View>
            {people.map((a) => (
              <View key={a.user.id} style={{ flexDirection: row, alignItems: 'center', gap: 6 }}>
                <Ionicons
                  name={!a.decision ? 'time-outline' : a.decision.decision === 'approved' ? 'checkmark-circle' : 'close-circle'}
                  size={16}
                  color={!a.decision ? colors.goldText : a.decision.decision === 'approved' ? colors.successText : colors.danger}
                />
                <T style={{ flex: 1, fontSize: font.small }}>
                  {a.user.full_name} — {a.decision ? DECIDED[a.decision.decision] : a.deferred_at ? 'أجّل القرار' : 'لم يقرر بعد'}
                </T>
              </View>
            ))}
            {last && (
              <View style={styles.note}>
                <T style={{ fontSize: font.tiny, color: colors.textMuted }}>
                  آخر ملاحظة من {last.actor.full_name} · {shortDate(last.created_at)}
                </T>
                <T style={{ fontSize: font.small }} numberOfLines={3}>{last.note}</T>
              </View>
            )}
            <T style={{ fontSize: font.small, fontWeight: '700', color: colors.navy }}>
              {mine ? 'بانتظار قرارك — افتح الطلب' : notes.length > 1 ? `فتح الطلب وكل الملاحظات (${notes.length})` : 'فتح الطلب'}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

/** داخل الرد بالبريد لمن قراره مطلوب: الرد رسالة، والقرار يُسجَّل في الطلب. */
export function ReplyIsNotDecision({ correspondenceId }: { correspondenceId: string }) {
  const mine = useThreadApprovals(correspondenceId).find(awaitsMe);
  if (!mine) return null;
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push(`/approvals/${mine.id}`)} style={styles.warn}>
      <T style={{ fontSize: font.small, color: colors.goldText }}>
        قرارك مطلوب في طلب الاعتماد على هذه المحادثة، والرد هنا لا يُحسب اعتمادًا.
      </T>
      <T style={{ fontSize: font.small, fontWeight: '800', color: colors.navy }}>سجّل قرارك من هنا</T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 8 },
  note: { backgroundColor: colors.bg, borderRadius: radius.md, padding: 10, gap: 2 },
  warn: { backgroundColor: colors.goldSoft, borderRadius: radius.md, padding: 12, gap: 4, margin: 12 },
  chip: { fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
});
