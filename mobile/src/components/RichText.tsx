/**
 * النص المنسّق في التطبيق: قطع <Text> متداخلة من النطاقات (لا HTML)، وشريط
 * التنسيق للمحرر: يحدد المستخدم كلامًا في الخانة ثم يختار اللون/العريض/الحجم.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, StyleSheet, View, type TextStyle } from 'react-native';

import { Text } from '@/components/Text';
import { tap } from '@/components/ui';
import { segments, type Mark, type MarkKind } from '@/lib/richtext';
import { colors, font, row } from '@/lib/theme';

const STYLE: Record<MarkKind, TextStyle> = {
  b: { fontWeight: '700' },
  big: { fontSize: 21 },
  red: { color: colors.danger },
  green: { color: colors.success },
  blue: { color: colors.info },
  hl: { backgroundColor: colors.goldSoft },
};
const ORDER: MarkKind[] = ['b', 'big', 'red', 'green', 'blue', 'hl'];

/** أبناء <Text>/<TextInput>: نص عادي، أو قطع منسّقة. */
export function richChildren(text: string, marks?: Mark[], base?: TextStyle) {
  if (!marks?.length) return text;
  return segments(text, marks).map((p, i) =>
    p.kinds.size ? (
      <Text key={i} style={[base, ...ORDER.filter((k) => p.kinds.has(k)).map((k) => STYLE[k])]}>
        {p.text}
      </Text>
    ) : (
      p.text
    ),
  );
}

const TOOLS: { kind: MarkKind | 'clear'; label: string }[] = [
  { kind: 'b', label: 'عريض' },
  { kind: 'big', label: 'أكبر' },
  { kind: 'red', label: 'أحمر' },
  { kind: 'green', label: 'أخضر' },
  { kind: 'blue', label: 'أزرق' },
  { kind: 'hl', label: 'تظليل' },
  { kind: 'clear', label: 'بلا تنسيق' },
];

export function FormatBar({ onApply, hasSelection }: { onApply: (k: MarkKind | 'clear') => void; hasSelection: boolean }) {
  return (
    <View style={[styles.bar, { flexDirection: row }]}>
      {TOOLS.map((t) => (
        <Pressable
          key={t.kind}
          accessibilityRole="button"
          accessibilityLabel={t.label}
          hitSlop={4}
          onPress={() => {
            tap();
            onApply(t.kind);
          }}
          style={({ pressed }) => [styles.tool, pressed && { backgroundColor: colors.navySoft }]}
        >
          {t.kind === 'b' && <Text style={styles.bold}>B</Text>}
          {t.kind === 'big' && <Text style={styles.big}>أ+</Text>}
          {(t.kind === 'red' || t.kind === 'green' || t.kind === 'blue') && (
            <View style={[styles.swatch, { backgroundColor: STYLE[t.kind].color as string }]} />
          )}
          {t.kind === 'hl' && <Ionicons name="color-fill-outline" size={18} color={colors.goldText} />}
          {t.kind === 'clear' && <Ionicons name="close-circle-outline" size={18} color={colors.textMuted} />}
        </Pressable>
      ))}
      {!hasSelection && <Text style={styles.hint}>حدّد كلامًا ثم اختر</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    flexWrap: 'wrap',
  },
  tool: { minWidth: 34, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  bold: { fontWeight: '800', fontSize: 16, color: colors.navy },
  big: { fontWeight: '700', fontSize: 15, color: colors.navy },
  swatch: { width: 18, height: 18, borderRadius: 9 },
  hint: { fontSize: font.tiny, color: colors.textMuted, marginStart: 4 },
});
