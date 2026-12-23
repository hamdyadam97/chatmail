/** «تحليل الأداء» — للمدير التنفيذي ومدير النظام: كل فرع جنب الشهر اللي فات، والتحليل المكتوب بالذكاء الاصطناعي. */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Text';
import { Button, Empty, ErrorBox, Header, Loading, T } from '@/components/ui';
import { MonthNav, ScoreTile, toneOf, TrialChip } from '@/components/wka';
import { errorText } from '@/lib/api';
import { openApiFile } from '@/lib/files';
import { pctText, thisMonth, wkaApi, type WkaAi, type WkaAnalysis } from '@/lib/wka';
import { colors, font, radius, row } from '@/lib/theme';

function delta(d: number | null): { text: string; color: string } {
  if (d == null) return { text: 'لا مقارنة', color: colors.textMuted };
  const text = `${d > 0 ? '+' : ''}${d.toFixed(1)}`;
  return { text, color: d >= 1 ? colors.successText : d <= -1 ? colors.danger : colors.textMuted };
}

function Bullets({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <View style={{ gap: 2 }}>
      <T style={{ fontWeight: '700', fontSize: font.small }}>{title}</T>
      {items.map((x, i) => (
        <T key={i} style={styles.body}>
          • {x}
        </T>
      ))}
    </View>
  );
}

function AiCard({ data, month, reload }: { data: WkaAnalysis; month: string; reload: () => void }) {
  const [current, setCurrent] = useState<WkaAi | null>(data.analyses[0] ?? null);
  const [starting, setStarting] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => setCurrent(data.analyses[0] ?? null), [data.analyses]);
  useEffect(() => {
    if (current?.status !== 'pending') return;
    timer.current = setInterval(async () => {
      try {
        const next = await wkaApi.getAi(current.id);
        setCurrent(next);
      } catch {
        // نحاول تاني في الدورة الجاية.
      }
    }, 3000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [current?.id, current?.status]);
  const start = async () => {
    setStarting(true);
    try {
      setCurrent(await wkaApi.startAi(month));
      reload();
    } catch (err) {
      Alert.alert('تعذر بدء التحليل', errorText(err));
    } finally {
      setStarting(false);
    }
  };
  const r = current?.status === 'done' ? current.result : null;
  return (
    <View style={styles.card}>
      <T style={{ fontWeight: '800', fontSize: font.body }}>تحليل مكتوب بالذكاء الاصطناعي</T>
      {!data.ai_enabled ? (
        <T style={styles.tiny}>غير مفعّل على السيرفر لسه. الأرقام والمقارنات اللي تحت شغالة من غيره.</T>
      ) : (
        <>
          <T style={styles.tiny}>بيتبعت له النسب وأسماء البنود بس، والفروع برموز من غير أسمائها.</T>
          <Button title={current ? 'حلّل تاني' : 'حلّل الشهر ده'} icon="sparkles-outline" onPress={start} loading={starting} disabled={current?.status === 'pending'} />
        </>
      )}
      {current?.status === 'pending' && (
        <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
          <ActivityIndicator color={colors.navy} />
          <T style={styles.tiny}>بيحلّل… ممكن ياخد دقيقة أو اتنين.</T>
        </View>
      )}
      {current?.status === 'failed' && <ErrorBox message={current.error || 'تعذر التحليل.'} />}
      {r && (
        <View style={{ gap: 10 }}>
          <T style={styles.body}>{r.summary}</T>
          {r.branches.map((b, i) => (
            <View key={`${b.branch}-${i}`} style={styles.branch}>
              <T style={{ fontWeight: '700' }}>{b.branch}</T>
              <T style={styles.body}>{b.headline}</T>
              <Bullets title="" items={b.points} />
              <Bullets title="المطلوب" items={b.actions} />
            </View>
          ))}
          <Bullets title="توصيات عامة" items={r.recommendations} />
          <Bullets title="محتاج متابعة الشهر الجاي" items={r.watch} />
          <T style={styles.tiny}>قراءة آلية للأرقام — راجعها قبل ما تبني عليها قرار.</T>
        </View>
      )}
    </View>
  );
}

export default function WkaAnalysisScreen() {
  const params = useLocalSearchParams<{ month?: string }>();
  const [month, setMonth] = useState(params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : thisMonth());
  const [data, setData] = useState<WkaAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [opening, setOpening] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await wkaApi.analysis(month));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [month]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header
        title="تحليل الأداء"
        back
        right={
          data?.rows.length ? (
            <Pressable
              hitSlop={10}
              disabled={opening}
              onPress={async () => {
                setOpening(true);
                const done = data.analyses.find((a) => a.status === 'done');
                try {
                  await openApiFile(`/branch-meetings/wka/analysis/pdf/?month=${month}${done ? `&ai=${done.id}` : ''}`, `تحليل أداء الفروع ${month}.pdf`);
                } catch (err) {
                  Alert.alert('تعذر فتح الملف', errorText(err));
                } finally {
                  setOpening(false);
                }
              }}
            >
              {opening ? <ActivityIndicator color={colors.navy} /> : <Text style={{ color: colors.navy, fontWeight: '700' }}>PDF</Text>}
            </Pressable>
          ) : null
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
      {!data ? (
        error ? <ErrorBox message={error} /> : <Loading />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12 }}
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
            <Empty icon="bar-chart-outline" title="لا فروع مفعّلة لهذا الشهر" />
          ) : (
            <>
              <View style={{ flexDirection: row, gap: 8 }}>
                <ScoreTile label="متوسط الأقسام" value={data.totals.departments} note={`النهائي ${pctText(data.totals.final)}`} />
                <View style={styles.counts}>
                  <T style={styles.tiny}>اتحسّن {data.totals.up} · اتراجع {data.totals.down}</T>
                  <T style={styles.tiny}>بدون زيارة {data.totals.no_visit} من {data.totals.branches}</T>
                  <T style={styles.tiny}>مسلَّم {data.totals.submitted} من {data.totals.branches}</T>
                </View>
              </View>
              <AiCard data={data} month={month} reload={() => void load()} />
              {data.rows.map((r) => {
                const d = delta(r.delta.departments);
                const move = r.rank != null && r.prev_rank != null ? r.prev_rank - r.rank : null;
                return (
                  <Pressable key={r.branch.id} onPress={() => router.push(`/branch-meetings/wka/${r.wka_id}`)} style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}>
                    <View style={{ flexDirection: row, alignItems: 'center', gap: 10 }}>
                      <View style={styles.rank}>
                        <Text style={{ fontWeight: '800', color: colors.textSoft }}>{r.rank ?? '—'}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <T style={{ fontWeight: '800' }}>{r.branch.name}</T>
                        <T style={styles.tiny}>{move ? (move > 0 ? `طلع ${move} في الترتيب` : `نزل ${-move} في الترتيب`) : r.prev_rank != null ? 'نفس الترتيب' : 'أول شهر في المقارنة'}</T>
                      </View>
                      <View style={{ alignItems: 'center' }}>
                        <T style={{ fontWeight: '800', color: toneOf(r.departments) }}>{pctText(r.departments)}</T>
                        <Text style={{ fontSize: font.tiny, color: d.color }}>{d.text}</Text>
                      </View>
                    </View>
                    {(r.no_visit_months >= 2 || r.weak.length > 0) && (
                      <View style={styles.alert}>
                        {r.no_visit_months >= 2 && <T style={styles.alertText}>{r.no_visit_months} شهور ورا بعض من غير زيارة إشرافية.</T>}
                        {r.weak.length > 0 && <T style={styles.alertText}>تحت 60% تلات شهور: {r.weak.map((x) => x.label).join('، ')}.</T>}
                      </View>
                    )}
                    {r.drops.length > 0 && (
                      <T style={styles.tiny}>أكتر اللي نزل: {r.drops.map((x) => `${x.label} ${pctText(x.prev_pct)}→${pctText(x.pct)}`).join('، ')}</T>
                    )}
                  </Pressable>
                );
              })}
            </>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 8 },
  tiny: { fontSize: font.tiny, color: colors.textMuted },
  body: { fontSize: font.small, color: colors.text, lineHeight: 22 },
  branch: { gap: 4, padding: 10, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  counts: { flex: 1, backgroundColor: colors.card, borderRadius: radius.md, padding: 12, gap: 4, justifyContent: 'center' },
  rank: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.chip, alignItems: 'center', justifyContent: 'center' },
  alert: { backgroundColor: colors.dangerSoft, borderRadius: radius.sm, padding: 8, gap: 2 },
  alertText: { fontSize: font.tiny, color: colors.danger },
});
