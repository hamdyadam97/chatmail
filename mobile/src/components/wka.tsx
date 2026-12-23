/** أجزاء مشتركة لشاشات «معيار WKA»: لون النسبة، تنقّل الشهور، وبطاقة رقم. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { T } from '@/components/ui';
import { monthLabel, pctText, shiftMonth, thisMonth } from '@/lib/wka';
import { colors, font, radius, row } from '@/lib/theme';

export function toneOf(v: number | null | undefined): string {
  if (v == null) return colors.textMuted;
  if (v >= 85) return colors.successText;
  if (v >= 60) return colors.goldText;
  return colors.danger;
}

export function lossText(v: number | null | undefined): string {
  return v == null || v < 0.005 ? '' : `-${v.toFixed(2)}`;
}

export function MonthNav({ month, onChange, max = shiftMonth(thisMonth(), 1) }: { month: string; onChange: (m: string) => void; max?: string }) {
  return (
    <View style={[styles.nav, { flexDirection: row }]}>
      <Pressable hitSlop={10} accessibilityLabel="الشهر السابق" onPress={() => onChange(shiftMonth(month, -1))}>
        <Ionicons name="chevron-forward" size={22} color={colors.navy} />
      </Pressable>
      <T style={{ fontWeight: '700', fontSize: font.body }}>{monthLabel(month)}</T>
      <Pressable hitSlop={10} accessibilityLabel="الشهر التالي" disabled={month >= max} onPress={() => onChange(shiftMonth(month, 1))}>
        <Ionicons name="chevron-back" size={22} color={month >= max ? colors.border : colors.navy} />
      </Pressable>
    </View>
  );
}

export function ScoreTile({ label, value, note }: { label: string; value: number | null; note?: string }) {
  return (
    <View style={styles.tile}>
      <T style={styles.tileLabel}>{label}</T>
      <T style={[styles.tileValue, { color: toneOf(value) }]}>{pctText(value)}</T>
      {!!note && <T style={styles.tileLabel}>{note}</T>}
    </View>
  );
}

/** اختيار الفرع لما الشخص بيتابع أكتر من فرع (الإقليمي والتنفيذي). */
export function BranchChips({ branches, value, onChange }: { branches: Array<{ id: string; name: string }>; value: string | undefined; onChange: (id: string) => void }) {
  if (branches.length < 2) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 16, paddingVertical: 4, flexDirection: row }}>
      {branches.map((b) => (
        <Pressable key={b.id} onPress={() => onChange(b.id)} style={[styles.choice, b.id === value && styles.choiceOn]}>
          <T style={[styles.choiceText, b.id === value && styles.choiceTextOn]}>{b.name}</T>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** زرار اختيار صغير (درجة، يوم، مدرب، وضع العرض). */
export function Choice({ label, on, onPress, disabled }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable disabled={disabled} onPress={onPress} style={[styles.choice, on && styles.choiceOn, disabled && { opacity: 0.45 }]}>
      <T style={[styles.choiceText, on && styles.choiceTextOn]}>{label}</T>
    </Pressable>
  );
}

export function TrialChip() {
  return (
    <View style={styles.trial}>
      <T style={{ fontSize: font.tiny, color: colors.goldText, fontWeight: '700' }}>تجريبي</T>
    </View>
  );
}

const styles = StyleSheet.create({
  nav: { alignItems: 'center', justifyContent: 'center', gap: 18, paddingVertical: 4 },
  tile: { flex: 1, backgroundColor: colors.card, borderRadius: radius.md, padding: 12, gap: 2, alignItems: 'center' },
  tileLabel: { fontSize: font.tiny, color: colors.textMuted, textAlign: 'center' },
  tileValue: { fontSize: font.title, fontWeight: '800' },
  choice: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  choiceOn: { backgroundColor: colors.navyFill, borderColor: colors.navyFill },
  choiceText: { fontSize: font.small, color: colors.text },
  choiceTextOn: { color: '#fff', fontWeight: '700' },
  trial: { alignSelf: 'center', backgroundColor: colors.goldSoft, paddingHorizontal: 10, paddingVertical: 2, borderRadius: 10 },
});
