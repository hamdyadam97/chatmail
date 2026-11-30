/** التذكيرات: القادمة / المنتهية / أنشأتها، و«+» لتذكير جديد. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';

import { Empty, Header, Loading, T, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import { KIND_ICONS, KIND_LABELS, relativeText, remindersApi, whenText, type Box, type Reminder } from '@/lib/reminders';
import { colors, font, row } from '@/lib/theme';

const BOXES: { key: Box; label: string }[] = [
  { key: 'upcoming', label: 'القادمة' },
  { key: 'done', label: 'المنتهية' },
  { key: 'created', label: 'أنشأتها' },
];

export default function RemindersScreen() {
  const [box, setBox] = useState<Box>('upcoming');
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (which: Box) => {
    try {
      setItems(await remindersApi.list(which));
      setError(null);
    } catch (err) {
      setError(errorText(err));
      setItems((p) => p ?? []);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load(box);
    }, [load, box]),
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="التذكيرات" back />
      <View style={[styles.segment, { flexDirection: row }]}>
        {BOXES.map((b) => (
          <Pressable
            key={b.key}
            onPress={() => {
              tap();
              setItems(null);
              setBox(b.key);
            }}
            style={[styles.segItem, b.key === box && styles.segActive]}
          >
            <Text style={[styles.segText, b.key === box && { color: colors.navy, fontWeight: '700' }]}>{b.label}</Text>
          </Pressable>
        ))}
      </View>
      {items === null ? (
        <Loading />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(r) => r.id}
          contentContainerStyle={{ paddingTop: 6, paddingBottom: 110, flexGrow: 1 }}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load(box);
                setRefreshing(false);
              }}
              tintColor={colors.navy}
              colors={[colors.navy]}
            />
          }
          ListEmptyComponent={
            error ? (
              <Empty icon="cloud-offline-outline" title="تعذر التحميل" hint={error} />
            ) : (
              <Empty icon="alarm-outline" title={box === 'upcoming' ? 'لا تذكيرات قادمة' : 'لا شيء هنا'} hint="أنشئ تذكيرًا باجتماع أو مهمة لك أو لأي موظف." />
            )
          }
          renderItem={({ item: r }) => {
            const overdue = r.kind === 'task' && !r.mine?.done_at && new Date(r.at).getTime() < Date.now();
            const done = !!r.mine?.done_at || (r.people.length > 0 && r.people.every((p) => p.done_at));
            return (
              <Pressable
                onPress={() => router.push(`/reminders/${r.id}`)}
                style={({ pressed }) => [styles.row, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }]}
              >
                <View style={styles.icon}>
                  <Ionicons name={KIND_ICONS[r.kind]} size={22} color={colors.navy} />
                </View>
                <View style={{ flex: 1, gap: 3 }}>
                  <T style={styles.title} numberOfLines={1}>
                    {r.title}
                  </T>
                  <Text style={styles.meta} numberOfLines={1}>
                    {KIND_LABELS[r.kind]} · {whenText(r.at)}
                  </Text>
                  <View style={{ flexDirection: row, gap: 6, flexWrap: 'wrap' }}>
                    {r.cancelled_at ? (
                      <Text style={[styles.chip, { color: colors.textSoft, backgroundColor: colors.chip }]}>أُلغي</Text>
                    ) : done ? (
                      <Text style={[styles.chip, { color: colors.successText, backgroundColor: colors.successSoft }]}>تمّت</Text>
                    ) : overdue ? (
                      <Text style={[styles.chip, { color: colors.danger, backgroundColor: colors.dangerSoft }]}>فات الموعد</Text>
                    ) : (
                      <Text style={[styles.chip, { color: colors.info, backgroundColor: colors.navySoft }]}>{relativeText(r.at)}</Text>
                    )}
                    {!r.is_creator && <Text style={[styles.chip, { color: colors.textSoft, backgroundColor: colors.chip }]}>من {r.created_by.full_name}</Text>}
                  </View>
                </View>
              </Pressable>
            );
          }}
        />
      )}
      <Pressable
        onPress={() => {
          tap();
          router.push('/reminders/new');
        }}
        style={({ pressed }) => [styles.fab, pressed && { transform: [{ scale: 0.95 }] }]}
      >
        <Ionicons name="add" size={26} color="#fff" />
        <Text style={styles.fabText}>تذكير جديد</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  segment: { marginHorizontal: 16, marginBottom: 10, backgroundColor: colors.chip, borderRadius: 10, padding: 3 },
  segItem: { flex: 1, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  segActive: { backgroundColor: colors.card },
  segText: { fontSize: font.small, color: colors.textSoft, fontWeight: '600' },
  row: { gap: 12, paddingHorizontal: 14, paddingVertical: 13, backgroundColor: colors.card, marginHorizontal: 14, borderRadius: 18, alignItems: 'center' },
  icon: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.navySoft, alignItems: 'center', justifyContent: 'center' },
  title: { fontWeight: '700', fontSize: font.body },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  chip: { fontSize: 11, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
  fab: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.navyFill,
    paddingHorizontal: 22,
    height: 52,
    borderRadius: 26,
    elevation: 6,
  },
  fabText: { color: '#fff', fontWeight: '700', fontSize: 16 },
});
