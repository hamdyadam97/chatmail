/** شارة حالة طلب التدقيق (متأخر بالأحمر). */
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/Text';
import { STATUS_LABEL, type BranchAudit } from '@/lib/branchAudits';
import { colors, font } from '@/lib/theme';

export function AuditStatusChip({ r }: { r: Pick<BranchAudit, 'status' | 'overdue'> }) {
  const [bg, fg, label] = r.overdue
    ? [colors.dangerSoft, colors.danger, 'متأخر']
    : r.status === 'open'
      ? [colors.goldSoft, colors.goldText, STATUS_LABEL.open]
      : r.status === 'answered'
        ? [colors.navySoft, colors.navy, STATUS_LABEL.answered]
        : [colors.successSoft, colors.successText, STATUS_LABEL.closed];
  return (
    <View style={[styles.chip, { backgroundColor: bg }]}>
      <Text style={{ color: fg, fontSize: font.tiny, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12 },
});
