/** الأوقات المتاحة فقط لمن يستقبل المواعيد: اليوم ثم الساعة. لا يظهر ما يشغل باقي يومه. */
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';

import { T, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import { appointmentsApi, dayText, timeText, type FreeSlots } from '@/lib/appointments';
import { colors, font, row } from '@/lib/theme';

export function SlotPicker({
  hostId,
  exclude,
  value,
  onChange,
}: {
  hostId: string;
  exclude?: string;
  value: string | null;
  onChange: (iso: string | null) => void;
}) {
  const [data, setData] = useState<FreeSlots | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setDay(null);
    appointmentsApi
      .slots(hostId, exclude)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err) => setError(errorText(err)));
  }, [hostId, exclude]);

  if (error) return <T style={{ color: colors.danger }}>{error}</T>;
  if (!data) return <ActivityIndicator color={colors.navy} />;
  if (!data.days.length) return <T style={{ color: colors.textSoft }}>لا توجد أوقات متاحة خلال الثلاثين يومًا القادمة.</T>;
  const current = data.days.find((d) => d.date === day) ?? data.days[0];

  return (
    <View style={{ gap: 10 }}>
      <T style={styles.label}>اليوم</T>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, flexDirection: row }}>
        {data.days.map((d) => {
          const on = d.date === current.date;
          return (
            <Pressable
              key={d.date}
              onPress={() => {
                tap();
                setDay(d.date);
                onChange(null);
              }}
              style={[styles.day, on && styles.dayOn]}
            >
              <Text style={[styles.dayText, on && { color: colors.navy, fontWeight: '700' }]}>{dayText(d.date)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <T style={styles.label}>الأوقات المتاحة ({data.slot_minutes} دقيقة)</T>
      <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
        {current.slots.map((s) => {
          const on = value === s;
          return (
            <Pressable
              key={s}
              onPress={() => {
                tap();
                onChange(s);
              }}
              style={[styles.slot, on && styles.slotOn]}
            >
              <Text style={[styles.slotText, on && { color: colors.text }]}>{timeText(s)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontWeight: '700', fontSize: font.small },
  day: { paddingHorizontal: 14, height: 42, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, justifyContent: 'center' },
  dayOn: { borderColor: colors.navy, backgroundColor: colors.navySoft },
  dayText: { fontSize: font.small, color: colors.text },
  slot: { width: '30%', height: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.successSoft, backgroundColor: colors.successSoft, alignItems: 'center', justifyContent: 'center' },
  slotOn: { backgroundColor: colors.gold, borderColor: colors.gold },
  slotText: { fontSize: font.body, fontWeight: '700', color: colors.successText },
});
