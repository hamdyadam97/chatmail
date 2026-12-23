/**
 * «زيارات الفصول» — رئيس قسم التدريب أو مدير الفرع يسجّل الزيارة وهو جوه الفصل:
 * يختار المدرب (النظام بيقترح الأقل زيارات)، يقيّم كل بند من 1 لـ 5، ويحفظ.
 * نسبة الزيارات من المطلوب بند في قسم التدريب في معيار WKA.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Button, Empty, ErrorBox, Field, Header, Loading, T, success } from '@/components/ui';
import { BranchChips, Choice, MonthNav, ScoreTile, toneOf } from '@/components/wka';
import { errorText } from '@/lib/api';
import { dayLabel, followApi, shiftDays, type ClassVisit, type ClassVisitsPage, type FollowBranch } from '@/lib/branchFollow';
import { colors, font, radius, row } from '@/lib/theme';
import { pctText, thisMonth } from '@/lib/wka';

const LEVELS = ['ضعيف', 'مقبول', 'جيد', 'جيد جدًا', 'ممتاز'];

/** أيام الشهر اللي تتسجّل فيها زيارة: النهارده ولحد ٦ أيام قبله، جوه نفس الشهر. */
function visitDays(page: ClassVisitsPage): string[] {
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = shiftDays(page.today, -i);
    if (d.slice(0, 7) !== page.month) break;
    out.push(d);
  }
  return out;
}

function VisitForm({ page, trainer, onTrainer, onSaved, onClose }: {
  page: ClassVisitsPage;
  trainer: string;
  onTrainer: (id: string) => void;
  onSaved: (p: ClassVisitsPage) => void;
  onClose: () => void;
}) {
  const days = visitDays(page);
  const [day, setDay] = useState(days[0] ?? page.today);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [course, setCourse] = useState('');
  const [present, setPresent] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = page.trainers.filter((t) => !t.removed);
  const filled = page.rubric.filter((i) => scores[i.key]).length;
  const total = page.rubric.reduce((sum, i) => sum + (scores[i.key] ?? 0), 0);
  const full = page.rubric.length * page.max;
  const pct = filled === page.rubric.length && full ? Math.round((total / full) * 1000) / 10 : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await followApi.recordVisit({
        branch: page.branch.id,
        trainer,
        date: day,
        scores,
        course: course.trim(),
        present: present.trim() === '' ? null : Number(present),
        notes: notes.trim(),
      });
      success();
      onSaved(p);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <View style={{ flexDirection: row, alignItems: 'center' }}>
        <T style={[styles.title, { flex: 1 }]}>تسجيل زيارة فصل</T>
        <Pressable hitSlop={10} accessibilityLabel="إغلاق" onPress={onClose}>
          <Ionicons name="close" size={22} color={colors.textMuted} />
        </Pressable>
      </View>
      <T style={styles.label}>المدرب</T>
      <View style={styles.wrap}>
        {active.map((t) => (
          <Choice key={t.id} label={`${t.name} (${t.visits}/${page.target})`} on={trainer === t.id} onPress={() => onTrainer(t.id)} />
        ))}
      </View>
      <T style={styles.label}>اليوم</T>
      <View style={styles.wrap}>
        {days.map((d, i) => (
          <Choice key={d} label={i === 0 ? 'النهارده' : i === 1 ? 'امبارح' : dayLabel(d)} on={day === d} onPress={() => setDay(d)} />
        ))}
      </View>
      <Field placeholder="الدورة أو المجموعة (اختياري)" value={course} onChangeText={setCourse} maxLength={120} />
      <Field placeholder="الطلاب الحاضرين (اختياري)" value={present} onChangeText={(v) => setPresent(v.replace(/[^0-9]/g, ''))} keyboardType="number-pad" maxLength={4} />
      {page.rubric.map((i) => (
        <View key={i.key} style={styles.item}>
          <T style={{ fontSize: font.small, fontWeight: '600' }}>{i.label}</T>
          <View style={styles.wrap}>
            {Array.from({ length: page.max }, (_, n) => n + 1).map((n) => (
              <Choice key={n} label={page.max === 5 ? `${n} ${LEVELS[n - 1]}` : String(n)} on={scores[i.key] === n} onPress={() => setScores((s) => ({ ...s, [i.key]: n }))} />
            ))}
          </View>
        </View>
      ))}
      <Field placeholder="ملاحظات (اختياري)" value={notes} onChangeText={setNotes} maxLength={3000} multiline style={{ minHeight: 80, textAlignVertical: 'top' }} />
      {filled > 0 && (
        <T style={{ fontSize: font.small, color: colors.textSoft }}>
          الدرجة {total} من {full}
          {pct !== null && <T style={{ color: toneOf(pct), fontWeight: '700' }}> ({pctText(pct)})</T>}
          {pct === null && ` — باقي ${page.rubric.length - filled} بند`}
        </T>
      )}
      <ErrorBox message={error} />
      <Button title="حفظ الزيارة" icon="checkmark-circle-outline" disabled={!trainer || filled < page.rubric.length} loading={busy} onPress={save} />
    </View>
  );
}

function VisitRow({ v, onDone }: { v: ClassVisit; onDone: (p: ClassVisitsPage) => void }) {
  const [open, setOpen] = useState(false);
  const remove = () =>
    Alert.alert('حذف الزيارة', `حذف زيارة ${v.trainer.name}؟`, [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'حذف',
        style: 'destructive',
        onPress: () => followApi.removeVisit(v.id).then(onDone).catch((err) => Alert.alert('تعذر الحذف', errorText(err))),
      },
    ]);
  return (
    <View style={styles.visit}>
      <Pressable onPress={() => setOpen((o) => !o)} style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <T style={{ fontWeight: '700' }}>{v.trainer.name}</T>
          <T style={styles.meta}>
            {dayLabel(v.date)}
            {v.visitor ? ` · ${v.visitor.full_name}` : ''}
            {v.course ? ` · ${v.course}` : ''}
            {v.present !== null ? ` · ${v.present} طالب` : ''}
          </T>
        </View>
        <T style={{ fontWeight: '800', color: toneOf(v.score) }}>{pctText(v.score)}</T>
        {v.can_delete && (
          <Pressable hitSlop={10} accessibilityLabel="حذف الزيارة" onPress={remove}>
            <Ionicons name="trash-outline" size={20} color={colors.textMuted} />
          </Pressable>
        )}
      </Pressable>
      {open && (
        <View style={styles.details}>
          {v.scores.map((x) => (
            <T key={x.key} style={{ fontSize: font.small }}>
              {x.label}: {x.score} / {x.max}
            </T>
          ))}
          {!!v.notes && <T style={{ fontSize: font.small, color: colors.textSoft }}>{v.notes}</T>}
        </View>
      )}
    </View>
  );
}

function Trainers({ page, onDone, onVisit }: { page: ClassVisitsPage; onDone: (p: ClassVisitsPage) => void; onVisit: (id: string) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await followApi.addTrainer(page.branch.id, name.trim()));
      setName('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = (id: string, who: string) =>
    Alert.alert('شيل المدرب', `شيل ${who} من القائمة؟ زياراته القديمة بتفضل.`, [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'شيل',
        style: 'destructive',
        onPress: () => followApi.removeTrainer(id).then(onDone).catch((err) => Alert.alert('تعذر الحفظ', errorText(err))),
      },
    ]);
  return (
    <View style={styles.card}>
      <T style={styles.title}>المدربين</T>
      {page.trainers.length === 0 ? (
        <T style={styles.meta}>لسه مفيش مدربين. ضيف أسماء المدربين عشان الزيارات تتحسب.</T>
      ) : (
        page.trainers.map((t) => (
          <View key={t.id} style={[styles.trainer, { flexDirection: row }]}>
            <View style={{ flex: 1 }}>
              <T style={[{ fontWeight: '600' }, t.removed && { color: colors.textMuted, textDecorationLine: 'line-through' }]}>{t.name}</T>
              <T style={styles.meta}>
                <T style={{ fontSize: font.tiny, color: t.visits >= page.target ? colors.successText : colors.textSoft }}>
                  {t.visits} من {page.target} زيارة
                </T>
                {t.avg !== null ? ` · متوسط ${pctText(t.avg)}` : ' · لا زيارات'}
              </T>
            </View>
            {page.can_write && !t.removed && <Button title="زيارة" variant="secondary" onPress={() => onVisit(t.id)} style={styles.small} />}
            {page.can_edit_trainers && !t.removed && (
              <Pressable hitSlop={10} accessibilityLabel={`شيل ${t.name}`} onPress={() => remove(t.id, t.name)}>
                <Ionicons name="trash-outline" size={20} color={colors.textMuted} />
              </Pressable>
            )}
          </View>
        ))
      )}
      {page.can_edit_trainers && (
        <View style={{ flexDirection: row, gap: 8, alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Field placeholder="اسم مدرب جديد" value={name} onChangeText={setName} maxLength={80} />
          </View>
          <Button title="إضافة" icon="add" variant="secondary" disabled={!name.trim()} loading={busy} onPress={add} />
        </View>
      )}
      <ErrorBox message={error} />
    </View>
  );
}

export default function ClassVisits() {
  const [branch, setBranch] = useState<string | null>(null);
  const [month, setMonth] = useState(thisMonth);
  const [data, setData] = useState<{ branches: FollowBranch[]; page: ClassVisitsPage | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [form, setForm] = useState(false);
  const [trainer, setTrainer] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await followApi.classes(branch, month));
      setError(null);
    } catch (err) {
      setError(errorText(err));
      setData((d) => d ?? { branches: [], page: null });
    }
  }, [branch, month]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const page = data?.page ?? null;
  const setPage = (p: ClassVisitsPage) => setData((d) => (d ? { ...d, page: p } : d));
  const openForm = (id: string) => {
    setTrainer(id);
    setForm(true);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="زيارات الفصول" back />
      <BranchChips
        branches={data?.branches ?? []}
        value={page?.branch.id}
        onChange={(id) => {
          setBranch(id);
          setForm(false);
          setTrainer('');
        }}
      />
      <MonthNav
        month={month}
        max={thisMonth()}
        onChange={(m) => {
          setData((d) => (d ? { ...d, page: null } : d));
          setForm(false);
          setMonth(m);
        }}
      />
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
              <Empty icon="school-outline" title={error ?? 'لا فروع تتابع زيارات فصولها'} />
            ) : (
              <>
                <ErrorBox message={error} />
                <View style={{ flexDirection: row, gap: 10 }}>
                  <ScoreTile label="الزيارات من المطلوب" value={page.progress.pct} note={page.progress.detail} />
                  <View style={styles.count}>
                    <T style={styles.meta}>زيارات الشهر</T>
                    <T style={{ fontSize: font.title, fontWeight: '800' }}>{page.visits.length}</T>
                    <T style={styles.meta}>المطلوب {page.target} لكل مدرب</T>
                  </View>
                </View>
                {page.locked && (
                  <View style={styles.note}>
                    <T style={{ color: colors.goldText, fontSize: font.small }}>تقييم WKA للشهر ده اتسلّم بالتعهد — الزيارات للقراءة بس.</T>
                  </View>
                )}
                {page.can_write && !form && (
                  <>
                    {page.suggestion && (
                      <View style={[styles.card, { flexDirection: row, alignItems: 'center' }]}>
                        <Ionicons name="bulb-outline" size={22} color={colors.goldText} />
                        <View style={{ flex: 1 }}>
                          <T style={styles.meta}>مقترح النهارده (الأقل زيارات)</T>
                          <T style={{ fontWeight: '700', fontSize: font.body }}>{page.suggestion.name}</T>
                        </View>
                        <Button title="زيارة" onPress={() => openForm(page.suggestion!.id)} style={styles.small} />
                      </View>
                    )}
                    {page.trainers.some((t) => !t.removed) && (
                      <Button title="تسجيل زيارة فصل" icon="add-circle-outline" onPress={() => openForm(page.suggestion?.id ?? '')} />
                    )}
                  </>
                )}
                {page.can_write && form && (
                  <VisitForm page={page} trainer={trainer} onTrainer={setTrainer} onSaved={setPage} onClose={() => setForm(false)} />
                )}
                <Trainers page={page} onDone={setPage} onVisit={openForm} />
                <View style={styles.card}>
                  <T style={styles.title}>زيارات الشهر</T>
                  {page.visits.length === 0 ? (
                    <T style={styles.meta}>مفيش زيارات متسجلة في الشهر ده.</T>
                  ) : (
                    page.visits.map((v) => <VisitRow key={v.id} v={v} onDone={setPage} />)
                  )}
                </View>
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  count: { flex: 1, backgroundColor: colors.card, borderRadius: radius.md, padding: 12, gap: 2, alignItems: 'center' },
  title: { fontWeight: '800', fontSize: font.body },
  label: { fontSize: font.small, color: colors.textSoft, fontWeight: '600' },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  wrap: { flexDirection: row, flexWrap: 'wrap', gap: 6 },
  item: { gap: 6, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  trainer: { alignItems: 'center', gap: 10, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  visit: { gap: 6, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  details: { backgroundColor: colors.bg, borderRadius: radius.md, padding: 10, gap: 4 },
  note: { backgroundColor: colors.goldSoft, borderRadius: radius.md, padding: 10 },
  small: { height: 38, paddingHorizontal: 14 },
});
