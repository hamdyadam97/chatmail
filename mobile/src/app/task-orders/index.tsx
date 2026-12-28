/** «تكليفات المهام»: ما كلّفتُ به أو كُلّفتُ به، بفلاتر الحالة. */
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Text';
import { Empty, Header, Loading, T, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import { TaskOrderChip } from '@/components/taskOrders';
import { taskOrdersApi, type TaskOrder } from '@/lib/taskOrders';
import { shortDate } from '@/lib/format';
import { colors, font, radius, row } from '@/lib/theme';

type Filter = '' | 'open' | 'late' | 'created';
const FILTERS: Array<[Filter, string]> = [
  ['', 'الكل'],
  ['open', 'بانتظار الإنشاء'],
  ['late', 'لم يتفاعل'],
  ['created', 'أُنشئت'],
];

export default function TaskOrders() {
  const [filter, setFilter] = useState<Filter>('');
  const [items, setItems] = useState<TaskOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (f: Filter) => {
      try {
        setItems(await taskOrdersApi.list(f));
        setError(null);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [],
  );

  useFocusEffect(
    useCallback(() => {
      void load(filter);
    }, [load, filter]),
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="تكليفات المهام" back />
      <View style={{ flexGrow: 0 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.filters, { flexDirection: row }]}>
          {FILTERS.map(([k, label]) => (
            <Pressable
              key={k}
              onPress={() => {
                tap();
                setItems(null);
                setFilter(k);
              }}
              style={[styles.filter, filter === k && { backgroundColor: colors.navyFill }]}
            >
              <Text style={[styles.filterText, filter === k && { color: '#fff' }]}>{label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      {items === null && !error ? (
        <Loading />
      ) : (
        <FlatList
          data={items ?? []}
          keyExtractor={(r) => r.id}
          contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load(filter);
                setRefreshing(false);
              }}
            />
          }
          ListEmptyComponent={<Empty icon="list-outline" title={error ?? 'لا تكليفات'} />}
          renderItem={({ item: o }) => (
            <Pressable
              onPress={() => router.push(`/task-orders/${o.id}`)}
              style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}
            >
              <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
                <T style={{ flex: 1, fontWeight: '800', fontSize: font.body }} numberOfLines={2}>
                  {o.title ?? '(بلا عنوان)'}
                </T>
                <TaskOrderChip o={o} />
              </View>
              {o.question_waiting === 'me' && <T style={styles.question}>استفسار بانتظار ردك</T>}
              <T style={styles.meta}>
                من {o.ordered_by.full_name} · ينشئها {o.assignee.full_name}
                {o.performer ? ` · ينجزها ${o.performer.full_name}` : ''} · {shortDate(o.created_at)}
              </T>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  question: { alignSelf: 'flex-start', fontSize: font.tiny, fontWeight: '700', color: colors.navy, backgroundColor: colors.navySoft, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },
  filters: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  filter: { paddingHorizontal: 14, height: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: colors.chip },
  filterText: { fontSize: font.small, fontWeight: '700', color: colors.textSoft },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 6 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
});
