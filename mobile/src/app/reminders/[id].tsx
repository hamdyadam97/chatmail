/** تذكير: التفاصيل، «تمّت»، والحضور/المكلّفون وحالتهم، وإلغاء لمن أنشأه. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';

import { Avatar, Button, Empty, Header, Loading, T, success } from '@/components/ui';
import { errorText } from '@/lib/api';
import { KIND_ICONS, KIND_LABELS, REPEAT_OPTIONS, relativeText, remindersApi, whenText, type Reminder } from '@/lib/reminders';
import { colors, font, radius, row } from '@/lib/theme';

export default function ReminderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [r, setR] = useState<Reminder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setR(await remindersApi.get(id));
    } catch (err) {
      setError(errorText(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error || !r) {
    return (
      <View style={{ flex: 1 }}>
        <Header title="" back />
        {error ? <Empty icon="alert-circle-outline" title="تعذر فتح التذكير" hint={error} /> : <Loading />}
      </View>
    );
  }

  const act = async (fn: () => Promise<Reminder>) => {
    setBusy(true);
    try {
      setR(await fn());
      success();
    } catch (err) {
      Alert.alert('تعذر التنفيذ', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const showPeople = r.people.length > 1 || (r.people.length === 1 && r.people[0].user.id !== r.created_by.id);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="" back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}>
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: row, alignItems: 'center', gap: 6 }}>
            <Ionicons name={KIND_ICONS[r.kind]} size={18} color={colors.gold} />
            <T style={{ color: colors.gold, fontWeight: '700' }}>{KIND_LABELS[r.kind]}</T>
            {!!r.cancelled_at && <Text style={[styles.chip, { color: colors.textSoft, backgroundColor: colors.chip }]}>أُلغي</Text>}
          </View>
          <T style={styles.title}>{r.title}</T>
          <T style={styles.meta}>
            {whenText(r.at)} · {relativeText(r.at)}
          </T>
          <T style={styles.meta}>أنشأه: {r.is_creator ? 'أنت' : r.created_by.full_name}</T>
        </View>
        {!!r.details && (
          <View style={styles.card}>
            <T style={{ fontSize: font.body, lineHeight: 24 }}>{r.details}</T>
          </View>
        )}
        {r.kind === 'task' && (
          <T style={styles.meta}>
            بعد الموعد: {r.repeat_minutes ? `${REPEAT_OPTIONS.find(([v]) => v === r.repeat_minutes)?.[1] ?? ''} حتى «تمّت»` : 'مرة واحدة'}
          </T>
        )}
        {!!r.mine?.next_at && !r.cancelled_at && <T style={styles.meta}>التذكير التالي لك: {whenText(r.mine.next_at)}</T>}

        {r.mine && !r.cancelled_at && (
          r.mine.done_at ? (
            <Button title="لم تنتهِ بعد" icon="arrow-undo-outline" variant="secondary" loading={busy} onPress={() => act(() => remindersApi.done(r.id, false))} />
          ) : (
            <Button
              title={r.kind === 'task' ? 'تمّت — أنجزتها' : 'تمّ — أوقف التذكير'}
              icon="checkmark-done"
              loading={busy}
              onPress={() => act(() => remindersApi.done(r.id, true))}
            />
          )
        )}

        {showPeople && (
          <View style={styles.card}>
            <T style={{ fontWeight: '800', fontSize: font.body }}>{r.kind === 'meeting' ? 'الحضور' : r.kind === 'task' ? 'المكلّفون' : 'لمن'}</T>
            {r.people.map((p) => (
              <View key={p.user.id} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
                <Avatar name={p.user.full_name} size={30} />
                <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
                  {p.user.full_name}
                </T>
                {r.kind === 'task' && (
                  <Text style={{ fontSize: font.tiny, color: p.done_at ? colors.successText : colors.textMuted, fontWeight: '700' }}>
                    {p.done_at ? 'أنجزها' : 'لم ينجزها بعد'}
                  </Text>
                )}
              </View>
            ))}
          </View>
        )}

        {r.is_creator && !r.cancelled_at && (
          <Button
            title="إلغاء التذكير"
            variant="secondary"
            onPress={() =>
              Alert.alert('إلغاء التذكير؟', 'يتوقف للجميع.', [
                { text: 'تراجع', style: 'cancel' },
                { text: 'إلغاء التذكير', style: 'destructive', onPress: () => void act(() => remindersApi.cancel(r.id)) },
              ])
            }
          />
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 24, fontWeight: '800', lineHeight: 32 },
  meta: { fontSize: font.small, color: colors.textMuted },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  chip: { fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
});
