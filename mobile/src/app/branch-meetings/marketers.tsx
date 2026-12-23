/**
 * «أرقام المسوقين» — مدير الفرع أو رئيس قسم التسويق يدخل أرقام كل مسوّق للأسبوع
 * (الحالي واللي قبله)، ومدير الفرع أو التنفيذي يحدد المستهدف الشهري، والأسبوع
 * متوقع منه الربع. التقييم = متوسط الفعلي ÷ المتوقع للأرقام اللي ليها مستهدف.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { TextInput } from '@/components/Text';
import { Button, Empty, ErrorBox, Field, Header, Loading, T, success } from '@/components/ui';
import { BranchChips, Choice, toneOf } from '@/components/wka';
import { errorText } from '@/lib/api';
import { dayLabel, followApi, saturdayOf, shiftDays, type FollowBranch, type MarketerFigures, type MarketerRow, type MarketersPage } from '@/lib/branchFollow';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import { monthLabel, pctText } from '@/lib/wka';

type Mode = 'week' | 'target' | 'month';
const MODES: Array<[Mode, string]> = [
  ['week', 'أرقام الأسبوع'],
  ['target', 'المستهدف الشهري'],
  ['month', 'إجمالي الشهر'],
];
const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function shown(v: number | null | undefined): string {
  return v == null ? '—' : NUM.format(v);
}

function draftOf(f: MarketerFigures): Record<string, string> {
  return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v == null ? '' : String(v)]));
}

function MarketerCard({ page, m, mode, onDone }: { page: MarketersPage; m: MarketerRow; mode: Mode; onDone: (p: MarketersPage) => void }) {
  const source = mode === 'target' ? m.target : mode === 'month' ? m.month : m.week;
  const editable = !m.removed && (mode === 'week' ? page.can_write : mode === 'target' ? page.can_target : false);
  const [draft, setDraft] = useState<Record<string, string>>(() => draftOf(source));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(draftOf(source)), [source]);
  const dirty = editable && page.metrics.some((x) => (draft[x.key] ?? '') !== (source[x.key] == null ? '' : String(source[x.key])));
  const score = mode === 'week' ? m.week_score : mode === 'month' ? m.month_score : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const p =
        mode === 'target'
          ? await followApi.saveTargets(m.id, page.month, page.week_start, draft)
          : await followApi.saveWeek(m.id, page.week_start, draft);
      success();
      onDone(p);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.card, m.removed && { opacity: 0.6 }]}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <T style={[styles.title, { flex: 1 }, m.removed && { textDecorationLine: 'line-through' }]}>{m.name}</T>
        {mode !== 'target' && (
          <View style={{ alignItems: 'center' }}>
            <T style={styles.meta}>التقييم</T>
            <T style={{ fontWeight: '800', fontSize: font.body, color: toneOf(score) }}>{pctText(score)}</T>
          </View>
        )}
      </View>
      {page.metrics.map((x) => {
        const target = m.target[x.key];
        const expected = mode !== 'target' && target ? (mode === 'week' ? target / 4 : target) : null;
        return (
          <View key={x.key} style={[styles.metric, { flexDirection: row }]}>
            <View style={{ flex: 1 }}>
              <T style={{ fontSize: font.small }}>{x.label}</T>
              {expected !== null && <T style={styles.meta}>المتوقع {NUM.format(expected)}</T>}
            </View>
            {editable ? (
              <TextInput
                accessibilityLabel={`${x.label} — ${m.name}`}
                value={draft[x.key] ?? ''}
                onChangeText={(v) => setDraft((d) => ({ ...d, [x.key]: v }))}
                keyboardType="decimal-pad"
                placeholder="—"
                placeholderTextColor={colors.textMuted}
                style={styles.num}
              />
            ) : (
              <T style={{ fontWeight: '700', minWidth: 60, textAlign: 'center' }}>{shown(source[x.key])}</T>
            )}
          </View>
        );
      })}
      <ErrorBox message={error} />
      {editable && <Button title="حفظ" icon="save-outline" disabled={!dirty} loading={busy} onPress={save} />}
    </View>
  );
}

function MarketerList({ page, onDone }: { page: MarketersPage; onDone: (p: MarketersPage) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await followApi.addMarketer(page.branch.id, name.trim()));
      setName('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = (m: MarketerRow) =>
    Alert.alert('شيل المسوّق', `شيل ${m.name} من القائمة؟ أرقامه القديمة بتفضل.`, [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'شيل',
        style: 'destructive',
        onPress: () => followApi.removeMarketer(m.id).then(onDone).catch((err) => Alert.alert('تعذر الحفظ', errorText(err))),
      },
    ]);
  return (
    <View style={styles.card}>
      <T style={styles.title}>قائمة المسوقين</T>
      <View style={styles.wrap}>
        {page.marketers
          .filter((m) => !m.removed)
          .map((m) => (
            <View key={m.id} style={[styles.chip, { flexDirection: row }]}>
              <T style={{ fontSize: font.small }}>{m.name}</T>
              <Pressable hitSlop={8} accessibilityLabel={`شيل ${m.name}`} onPress={() => remove(m)}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            </View>
          ))}
      </View>
      <View style={{ flexDirection: row, gap: 8, alignItems: 'center' }}>
        <View style={{ flex: 1 }}>
          <Field placeholder="اسم مسوّق جديد" value={name} onChangeText={setName} maxLength={80} />
        </View>
        <Button title="إضافة" icon="add" variant="secondary" disabled={!name.trim()} loading={busy} onPress={add} />
      </View>
      <ErrorBox message={error} />
    </View>
  );
}

export default function Marketers() {
  const thisWeek = saturdayOf(new Date());
  const [branch, setBranch] = useState<string | null>(null);
  const [week, setWeek] = useState(thisWeek);
  const [mode, setMode] = useState<Mode>('week');
  const [data, setData] = useState<{ branches: FollowBranch[]; page: MarketersPage | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await followApi.marketers(branch, week));
      setError(null);
    } catch (err) {
      setError(errorText(err));
      setData((d) => d ?? { branches: [], page: null });
    }
  }, [branch, week]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const page = data?.page ?? null;
  const setPage = (p: MarketersPage) => setData((d) => (d ? { ...d, page: p } : d));
  const moveWeek = (n: number) => {
    setData((d) => (d ? { ...d, page: null } : d));
    setWeek((w) => shiftDays(w, 7 * n));
  };
  const totals = page ? page.totals[mode === 'month' ? 'month' : 'week'] : null;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="أرقام المسوقين" back />
      <BranchChips branches={data?.branches ?? []} value={page?.branch.id} onChange={setBranch} />
      <View style={[styles.nav, { flexDirection: row }]}>
        <Pressable hitSlop={10} accessibilityLabel="الأسبوع السابق" onPress={() => moveWeek(-1)}>
          <Ionicons name="chevron-forward" size={22} color={colors.navy} />
        </Pressable>
        <T style={{ fontWeight: '700', fontSize: font.body }}>
          {page ? `${dayLabel(page.week_start, false)} – ${dayLabel(page.week_end, false)}` : '…'}
        </T>
        <Pressable hitSlop={10} accessibilityLabel="الأسبوع التالي" disabled={week >= thisWeek} onPress={() => moveWeek(1)}>
          <Ionicons name="chevron-back" size={22} color={week >= thisWeek ? colors.border : colors.navy} />
        </Pressable>
      </View>
      <View style={[styles.wrap, { justifyContent: 'center', paddingBottom: 4 }]}>
        {MODES.map(([k, label]) => (
          <Choice key={k} label={label} on={mode === k} onPress={() => setMode(k)} />
        ))}
      </View>
      {data === null || (data.branches.length > 0 && page === null && !error) ? (
        <Loading />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView
            contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1, paddingBottom: 40 }}
            keyboardShouldPersistTaps="handled"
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
            {!page ? (
              <Empty icon="megaphone-outline" title={error ?? 'لا فروع تتابع أرقام مسوقيها'} />
            ) : (
              <>
                <ErrorBox message={error} />
                {page.locked && (
                  <View style={styles.note}>
                    <T style={{ color: colors.goldText, fontSize: font.small }}>تقييم WKA للشهر ده اتسلّم بالتعهد — الأرقام للقراءة بس.</T>
                  </View>
                )}
                <T style={styles.meta}>
                  {mode === 'week'
                    ? !page.can_write && page.can_edit_marketers && !page.locked
                      ? 'الأرقام بتتدخل للأسبوع الحالي واللي قبله بس.'
                      : 'المتوقع في الأسبوع = ربع المستهدف الشهري.'
                    : mode === 'month'
                      ? `إجمالي أسابيع ${monthLabel(page.month)} (${page.weeks_in_month} أسابيع بتبدأ فيه) قصاد المستهدف الشهري.`
                      : `المستهدف الشهري لـ${monthLabel(page.month)}. يحدده مدير الفرع أو المدير التنفيذي.`}
                </T>
                {page.marketers.length === 0 ? (
                  <View style={styles.card}>
                    <T style={styles.meta}>لسه مفيش مسوقين. ضيف أسماء المسوقين الأول.</T>
                  </View>
                ) : (
                  page.marketers.map((m) => <MarketerCard key={`${m.id}-${mode}`} page={page} m={m} mode={mode} onDone={setPage} />)
                )}
                {totals && mode !== 'target' && page.marketers.length > 0 && (
                  <View style={styles.card}>
                    <T style={styles.title}>الإجمالي</T>
                    {page.metrics.map((x) => (
                      <View key={x.key} style={[styles.metric, { flexDirection: row }]}>
                        <T style={{ flex: 1, fontSize: font.small }}>{x.label}</T>
                        <T style={{ fontWeight: '700' }}>{shown(totals[x.key])}</T>
                      </View>
                    ))}
                  </View>
                )}
                {page.can_edit_marketers && <MarketerList page={page} onDone={setPage} />}
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  nav: { alignItems: 'center', justifyContent: 'center', gap: 18, paddingVertical: 4 },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 8 },
  title: { fontWeight: '800', fontSize: font.body },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  wrap: { flexDirection: row, flexWrap: 'wrap', gap: 6 },
  metric: { alignItems: 'center', gap: 10, paddingVertical: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  chip: { alignItems: 'center', gap: 6, backgroundColor: colors.chip, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 },
  note: { backgroundColor: colors.goldSoft, borderRadius: radius.md, padding: 10 },
  num: {
    ...textRight,
    textAlign: 'center',
    minWidth: 96,
    height: 38,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    color: colors.text,
    backgroundColor: colors.bg,
  },
});
