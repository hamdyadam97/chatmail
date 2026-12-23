/** «معيار WKA» — فروع الشهر بنسبها: مدير الفرع يشوف فرعه، والإقليمي والتنفيذي يشوفوا فروعهم. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Text';
import { Empty, Header, Loading, T } from '@/components/ui';
import { MonthNav, toneOf, TrialChip } from '@/components/wka';
import { errorText } from '@/lib/api';
import { pctText, SECTION_LABEL, thisMonth, wkaApi, type WkaRow } from '@/lib/wka';
import { colors, font, radius, row } from '@/lib/theme';

function RowCard({ r }: { r: WkaRow }) {
  return (
    <Pressable onPress={() => router.push(`/branch-meetings/wka/${r.wka_id}`)} style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <T style={{ fontWeight: '800', fontSize: font.body }}>{r.branch.name}</T>
          <T style={styles.meta}>
            {r.branch.institute} · الأرقام المُدخلة {r.filled} من {r.expected}
            {r.submitted ? ' · مسلَّم بالتعهد' : ''}
          </T>
        </View>
        <View style={{ alignItems: 'center' }}>
          <T style={styles.meta}>النهائي</T>
          <T style={{ fontWeight: '800', fontSize: font.title, color: toneOf(r.final) }}>{pctText(r.final)}</T>
        </View>
      </View>
      <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 6 }}>
        <View style={styles.chip}>
          <Text style={styles.chipText}>
            الأقسام <Text style={{ color: toneOf(r.departments), fontWeight: '700' }}>{pctText(r.departments)}</Text>
          </Text>
        </View>
        {(Object.keys(SECTION_LABEL) as Array<keyof typeof SECTION_LABEL>).map((k) => (
          <View key={k} style={styles.chip}>
            <Text style={styles.chipText}>
              {SECTION_LABEL[k]} <Text style={{ color: toneOf(r.sections[k]), fontWeight: '700' }}>{pctText(r.sections[k])}</Text>
            </Text>
          </View>
        ))}
        {r.visit === null && (
          <View style={styles.chip}>
            <Text style={styles.chipText}>بدون زيارة إشرافية</Text>
          </View>
        )}
      </View>
    </Pressable>
  );
}

export default function WkaOverview() {
  const [month, setMonth] = useState(thisMonth);
  const [data, setData] = useState<{ trial: boolean; rows: WkaRow[] } | null>(null);
  const [canAnalyze, setCanAnalyze] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await wkaApi.overview(month));
      setError(null);
    } catch (err) {
      setError(errorText(err));
      setData({ trial: false, rows: [] });
    }
  }, [month]);

  useFocusEffect(
    useCallback(() => {
      void load();
      wkaApi.meta().then((m) => setCanAnalyze(m.can_wka_analysis)).catch(() => setCanAnalyze(false));
    }, [load]),
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header
        title="معيار WKA"
        back
        right={
          canAnalyze ? (
            <Pressable hitSlop={10} onPress={() => router.push(`/branch-meetings/wka/analysis?month=${month}`)} style={{ flexDirection: row, alignItems: 'center', gap: 4 }}>
              <Ionicons name="trending-up-outline" size={22} color={colors.navy} />
              <Text style={{ color: colors.navy, fontWeight: '700' }}>تحليل الأداء</Text>
            </Pressable>
          ) : undefined
        }
      />
      <MonthNav
        month={month}
        onChange={(m) => {
          setData(null);
          setMonth(m);
        }}
      />
      {data?.trial && <TrialChip />}
      {data === null ? (
        <Loading />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
            />
          }
        >
          {!data.rows.length ? (
            <Empty icon="bar-chart-outline" title={error ?? 'لا فروع مفعّلة لك في متابعة الفروع'} />
          ) : (
            data.rows.map((r) => <RowCard key={r.branch.id} r={r} />)
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  chip: { backgroundColor: colors.chip, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  chipText: { fontSize: font.tiny, color: colors.textSoft },
});
