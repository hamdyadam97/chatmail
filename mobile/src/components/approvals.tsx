import { StyleSheet } from 'react-native';
import { Text } from '@/components/Text';

import { STATUS_LABELS, executionLabel, type ApprovalRequest, type RequestStatus } from '@/lib/approvals';
import { colors } from '@/lib/theme';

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

const styles = StyleSheet.create({
  chip: { fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
});
