/** «طلبات التدقيق»: ما وصل الفرع، أو ما أرسلته، أو المتأخر الذي ينتظر قرار المدير التنفيذي. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Text';
import { Empty, Header, Loading, T, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import { AuditStatusChip } from '@/components/branchAudits';
import { branchAuditsApi, type BranchAudit } from '@/lib/branchAudits';
import { shortDate } from '@/lib/format';
import { colors, font, radius, row } from '@/lib/theme';

type Filter = '' | 'open' | 'overdue' | 'answered' | 'closed';
const FILTERS: Array<[Filter, string]> = [
  ['', 'الكل'],
  ['open', 'عند الفرع'],
  ['overdue', 'متأخرة'],
  ['answered', 'تم الرد'],
  ['closed', 'مغلقة'],
];

export default function BranchAudits() {
  const [filter, setFilter] = useState<Filter>('');
  const [items, setItems] = useState<BranchAudit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (f: Filter) => {
    try {
      setItems(await branchAuditsApi.list(f));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load(filter);
    }, [load, filter]),
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="طلبات التدقيق" back />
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
          ListEmptyComponent={<Empty icon="clipboard-outline" title={error ?? 'لا طلبات تدقيق'} />}
          renderItem={({ item: r }) => (
            <Pressable
              onPress={() => router.push(`/branch-audits/${r.id}`)}
              style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}
            >
              <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
                <T style={{ flex: 1, fontWeight: '800', fontSize: font.body }} numberOfLines={2}>
                  {r.title}
                </T>
                <AuditStatusChip r={r} />
              </View>
              <T style={styles.meta}>
                {r.branch.name} · من {r.requested_by.full_name} · {shortDate(r.created_at)}
              </T>
              {r.warnings > 0 && (
                <View style={{ flexDirection: row, alignItems: 'center', gap: 4 }}>
                  <Ionicons name="warning-outline" size={14} color={colors.danger} />
                  <Text style={{ color: colors.danger, fontSize: font.tiny, fontWeight: '700' }}>إنذارات: {r.warnings}</Text>
                </View>
              )}
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  filters: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  filter: { paddingHorizontal: 14, height: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: colors.chip },
  filterText: { fontSize: font.small, fontWeight: '700', color: colors.textSoft },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 6 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
});
