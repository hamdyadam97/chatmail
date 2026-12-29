/** محضر الاجتماع اليومي: الكود (للمدير)، الحضور، تقرير كل قسم واعتماده، القرارات، التأكيد، والقفل. */
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { CheckInPanel, MeetingStatusChip } from '@/components/branchMeetings';
import { BoxFileRow, BoxFilesEditor } from '@/components/BoxFiles';
import { Text, TextInput } from '@/components/Text';
import { Button, ErrorBox, Header, Loading, T, success } from '@/components/ui';
import { errorText } from '@/lib/api';
import { branchMeetingsApi, DEPT_LABEL, NONE_LABEL, REASON_LABEL, type Department, type ItemField, type Meeting, type MeetingItem, type NoneMark, type NoneReason } from '@/lib/branchMeetings';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import type { AttachmentMeta } from '@/lib/types';

function time(iso: string | null): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('ar', { timeStyle: 'short' }).format(new Date(iso));
}

const STATE: Record<string, [string, string]> = {
  in_branch: ['من داخل الفرع', colors.successText],
  remote: ['عن بُعد', colors.info],
  pending: ['لم يسجّل بعد', colors.textMuted],
  absent: ['غائب', colors.danger],
  leave: ['في إجازة', colors.textMuted],
};

function CodeBox({ id }: { id: string }) {
  const [code, setCode] = useState<{ code: string | null; seconds: number } | null>(null);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () =>
      branchMeetingsApi
        .code(id)
        .then((c) => {
          if (!alive) return;
          setCode(c);
          setLeft(c.seconds);
        })
        .catch(() => undefined);
    void load();
    const poll = setInterval(load, 5_000);
    const tick = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [id]);
  return (
    <View style={[styles.card, { alignItems: 'center' }]}>
      <Text style={styles.meta}>كود الحضور — يكتبه كل رئيس قسم من موبايله</Text>
      <Text style={styles.code}>{code?.code ?? '······'}</Text>
      <Text style={styles.meta}>يتغير بعد {left} ثانية</Text>
    </View>
  );
}

function shown(f: ItemField): string {
  if (f.kind === 'yesno') return f.value === 'yes' ? 'نعم' : f.value === 'no' ? 'لا' : '';
  return f.value;
}

function YesNo({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <View style={{ flexDirection: row, gap: 8 }}>
      {(
        [
          ['yes', 'نعم'],
          ['no', 'لا'],
        ] as const
      ).map(([k, label]) => (
        <Pressable
          key={k}
          accessibilityRole="button"
          accessibilityState={{ selected: value === k }}
          onPress={() => onChange(value === k ? '' : k)}
          style={[styles.chip, value === k && styles.chipOn]}
        >
          <Text style={{ color: value === k ? '#fff' : colors.text, fontSize: font.small, fontWeight: '700' }}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** تقرير القسم: خانات يحددها المسؤول (ورئيس القسم لفرعه من الويب)، والمدير يعتمده بملاحظاته وتوجيهاته. */
function ItemCard({ meeting, item, onSaved }: { meeting: Meeting; item: MeetingItem; onSaved: (m: Meeting) => void }) {
  const editable = item.fields.filter((f) => f.scope === 'shared' || f.scope === 'branch');
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(editable.map((f) => [f.id, f.value])));
  const [boxFiles, setBoxFiles] = useState<Record<string, AttachmentMeta[]>>(() => Object.fromEntries(editable.map((f) => [f.id, f.files ?? []])));
  const [uploading, setUploading] = useState(0);
  const [marks, setMarks] = useState<Record<string, NoneMark>>(() => Object.fromEntries(editable.filter((f) => f.none).map((f) => [f.id, f.none as NoneMark])));
  const setMark = (id: string, mark: NoneMark | null) => {
    setMarks((d) => {
      const next = { ...d };
      if (mark) next[id] = mark;
      else delete next[id];
      return next;
    });
    setDirty(true);
  };
  const noneable = editable.filter((f) => f.allow_none);
  const [dirty, setDirty] = useState(false);
  const [note, setNote] = useState(item.review);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const set = (id: string, v: string) => {
    setValues((d) => ({ ...d, [id]: v }));
    setDirty(true);
  };
  const run = async (key: string, fn: () => Promise<Meeting>) => {
    setBusy(key);
    try {
      onSaved(await fn());
      setDirty(false);
      setError(null);
      success();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };
  const filled = item.fields.filter((f) => f.value || f.files?.length || f.none);
  return (
    <View style={styles.card}>
      <T style={{ fontWeight: '800' }}>{item.label}</T>
      <T style={styles.meta}>
        {item.head ? `رئيس القسم: ${item.head.full_name}` : 'لا رئيس قسم محدد'}
        {item.author && ` · كتبه ${item.author.full_name}`}
      </T>
      {item.can_edit ? (
        <>
          {editable.map((f) => (
            <View key={f.id} style={{ gap: 4 }}>
              <T style={styles.meta}>
                {f.label}
                {f.required ? ' *' : ''}
                {f.scope === 'branch' ? ' (خاصة بالفرع)' : ''}
                {f.attach === 'required' ? ' · ملف مطلوب' : ''}
              </T>
              {f.allow_none && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: Boolean(marks[f.id]) }}
                  onPress={() => setMark(f.id, marks[f.id] ? null : { reason: 'nothing', note: '' })}
                  style={[styles.chip, { alignSelf: 'flex-start' }, marks[f.id] && styles.chipOn]}
                >
                  <Text style={{ color: marks[f.id] ? '#fff' : colors.text, fontSize: font.tiny, fontWeight: '700' }}>مفيش جديد</Text>
                </Pressable>
              )}
              {marks[f.id] ? (
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 6 }}>
                    {(Object.keys(NONE_LABEL) as NoneReason[]).map((k) => (
                      <Pressable
                        key={k}
                        accessibilityRole="button"
                        accessibilityState={{ selected: marks[f.id].reason === k }}
                        onPress={() => setMark(f.id, { ...marks[f.id], reason: k })}
                        style={[styles.chip, marks[f.id].reason === k && styles.chipOn]}
                      >
                        <Text style={{ color: marks[f.id].reason === k ? '#fff' : colors.text, fontSize: font.tiny, fontWeight: '700' }}>{NONE_LABEL[k]}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextInput
                    value={marks[f.id].note}
                    onChangeText={(t) => setMark(f.id, { ...marks[f.id], note: t })}
                    placeholder="ملاحظة (اختياري) — مثلًا: اتأجل للأحد"
                    placeholderTextColor={colors.textMuted}
                    maxLength={200}
                    style={[styles.input, { minHeight: 0 }]}
                  />
                </View>
              ) : f.kind === 'yesno' ? (
                <YesNo value={values[f.id] ?? ''} onChange={(v) => set(f.id, v)} />
              ) : (
                <TextInput
                  value={values[f.id] ?? ''}
                  onChangeText={(v) => set(f.id, v)}
                  multiline={f.kind === 'text'}
                  keyboardType={f.kind === 'number' ? 'decimal-pad' : 'default'}
                  maxLength={2000}
                  style={[styles.input, f.kind === 'number' && { minHeight: 0 }]}
                />
              )}
              {!marks[f.id] && <BoxFilesEditor
                attach={f.attach ?? 'none'}
                files={boxFiles[f.id] ?? []}
                onChange={(list) => {
                  setBoxFiles((d) => ({ ...d, [f.id]: list }));
                  setDirty(true);
                }}
                onBusy={(b) => setUploading((n) => n + (b ? 1 : -1))}
              />}
            </View>
          ))}
          {item.fields
            .filter((f) => f.scope === 'removed')
            .map((f) => (
              <T key={`${f.id}-${f.label}`} style={styles.meta}>
                {f.label} (خانة أُزيلت): {shown(f)}
              </T>
            ))}
          {noneable.length > 0 && !noneable.every((f) => marks[f.id]) && (
            <Pressable
              onPress={() => {
                setMarks((d) => ({ ...d, ...Object.fromEntries(noneable.filter((f) => !d[f.id]).map((f) => [f.id, { reason: 'nothing' as const, note: '' }])) }));
                setDirty(true);
              }}
            >
              <T style={{ color: colors.textMuted, fontSize: font.small, fontWeight: '700' }}>مفيش جديد في القسم النهاردة</T>
            </Pressable>
          )}
          <Button
            title="حفظ التقرير"
            disabled={!dirty || uploading > 0}
            loading={busy === 'save'}
            onPress={() =>
              void run('save', () =>
                branchMeetingsApi.item(meeting.id, {
                  department: item.department,
                  values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, marks[k] ? '' : v])),
                  files: Object.fromEntries(editable.map((f) => [f.id, marks[f.id] ? [] : (boxFiles[f.id] ?? []).map((m) => m.id)])),
                  none: marks,
                }),
              )
            }
          />
        </>
      ) : !filled.length ? (
        <T style={styles.meta}>لم يُكتب تقرير.</T>
      ) : (
        filled.map((f) => (
          <View key={`${f.id}-${f.label}`} style={{ gap: 4 }}>
            <T style={styles.meta}>{f.label}</T>
            {!!f.value && <T>{shown(f)}</T>}
            {!!f.none && (
              <T style={{ color: colors.textMuted }}>
                مفيش جديد — {NONE_LABEL[f.none.reason] ?? f.none.reason}
                {f.none.note ? ` (${f.none.note})` : ''}
              </T>
            )}
            {(f.files ?? []).map((m) => (
              <BoxFileRow key={m.id} meta={m} />
            ))}
          </View>
        ))
      )}
      {item.approved_at && (
        <View style={styles.approved}>
          <Text style={{ color: colors.successText, fontWeight: '700', fontSize: font.small }}>
            اعتمده {item.approved_by?.full_name ?? 'المدير'} {time(item.approved_at)}
          </Text>
          {!!item.review && <T>{item.review}</T>}
        </View>
      )}
      {!item.approved_at && item.written && !meeting.open && <T style={{ color: colors.goldText, fontSize: font.tiny }}>لم يعتمده المدير.</T>}
      {item.can_approve && (
        <>
          <T style={styles.meta}>ملاحظات المدير وتوجيهاته (اختياري)</T>
          <TextInput value={note} onChangeText={setNote} multiline maxLength={2000} style={styles.input} />
          <Button
            title={item.approved_at ? 'تحديث الاعتماد' : 'اعتماد التقرير'}
            variant="secondary"
            icon="checkmark-circle-outline"
            loading={busy === 'approve'}
            onPress={() => void run('approve', () => branchMeetingsApi.approve(meeting.id, { department: item.department, note }))}
          />
        </>
      )}
      <ErrorBox message={error} />
    </View>
  );
}

const ACTION_STATE: Record<'open' | 'done' | 'dropped', [string, string]> = {
  open: ['مفتوحة', colors.goldText],
  done: ['تمت', colors.successText],
  dropped: ['أُلغيت', colors.textMuted],
};

/** «التوصيات والمتابعات»: يكتبها المدير، وتفضل مفتوحة في المحاضر اللي بعدها لحد ما تتم. */
function ActionsCard({ meeting, reload, onSaved }: { meeting: Meeting; reload: () => void; onSaved: (m: Meeting) => void }) {
  const [text, setText] = useState('');
  const [dept, setDept] = useState<Department | ''>('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (!meeting.actions.length && !meeting.can_add_action) return null;
  const run = async (key: string, fn: () => Promise<unknown>, after: (r: unknown) => void) => {
    setBusy(key);
    try {
      after(await fn());
      setError(null);
      success();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <View style={styles.card}>
      <T style={{ fontWeight: '800' }}>التوصيات والمتابعات</T>
      {meeting.actions.map((a) => (
        <View key={a.id} style={{ gap: 4, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }}>
          <T style={a.status === 'dropped' ? { textDecorationLine: 'line-through', color: colors.textMuted } : undefined}>{a.text}</T>
          <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
            <T style={[styles.meta, { flex: 1 }]}>
              {a.department ? DEPT_LABEL[a.department] : 'عامة'}
              {a.carried ? ` · من ${a.date}` : ''}
            </T>
            <Text style={{ color: ACTION_STATE[a.status][1], fontSize: font.tiny, fontWeight: '700' }}>{ACTION_STATE[a.status][0]}</Text>
          </View>
          {a.orders.map((o) => (
            <T key={o.id} style={[styles.meta, { color: colors.info }]}>
              مهمة: {o.assignee.full_name} — {o.status === 'created' ? 'أُنشئت المهمة' : 'بانتظار إنشاء المهمة'}
            </T>
          ))}
          {a.can_done && (
            <Button
              title="تمت"
              variant="secondary"
              icon="checkmark-outline"
              loading={busy === a.id}
              onPress={() => void run(a.id, () => branchMeetingsApi.settleAction(a.id, 'done'), () => reload())}
            />
          )}
        </View>
      ))}
      {meeting.can_add_action && (
        <>
          <T style={styles.meta}>توصية جديدة</T>
          <TextInput value={text} onChangeText={setText} multiline maxLength={1000} style={styles.input} />
          <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 6 }}>
            {([''] as Array<Department | ''>).concat(Object.keys(DEPT_LABEL) as Department[]).map((d) => (
              <Pressable key={d || 'all'} onPress={() => setDept(d)} style={[styles.chip, { paddingHorizontal: 10, paddingVertical: 6 }, dept === d && styles.chipOn]}>
                <Text style={{ color: dept === d ? '#fff' : colors.text, fontSize: font.tiny, fontWeight: '700' }}>{d ? DEPT_LABEL[d] : 'عامة'}</Text>
              </Pressable>
            ))}
          </View>
          <Button
            title="إضافة التوصية"
            disabled={!text.trim()}
            loading={busy === 'add'}
            onPress={() =>
              void run('add', () => branchMeetingsApi.addAction(meeting.id, { text, department: dept }), (m) => {
                onSaved(m as Meeting);
                setText('');
              })
            }
          />
        </>
      )}
      <ErrorBox message={error} />
    </View>
  );
}

export default function MeetingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [m, setM] = useState<Meeting | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [decisions, setDecisions] = useState<string | null>(null);
  const [objection, setObjection] = useState('');
  const [objecting, setObjecting] = useState(false);
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setM(await branchMeetingsApi.get(String(id)));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void load();
      const t = setInterval(() => void load(), 15_000);
      return () => clearInterval(t);
    }, [load]),
  );

  const act = async (key: string, fn: () => Promise<Meeting>) => {
    setBusy(key);
    setActionError(null);
    try {
      setM(await fn());
      success();
      return true;
    } catch (err) {
      setActionError(errorText(err));
      return false;
    } finally {
      setBusy('');
    }
  };

  if (!m) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <Header title="المحضر" back />
        {error ? <ErrorBox message={error} /> : <Loading />}
      </View>
    );
  }
  const unconfirmed = m.attendance.filter((a) => !a.confirmed_at).length;
  const held = m.status !== 'missed' && m.status !== 'exempt';
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title={`اجتماع ${m.branch.name}`} back large={false} />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12 }}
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
        <View style={styles.card}>
          <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
            <T style={{ flex: 1, fontWeight: '700' }}>المدير: {m.manager?.full_name ?? '—'}</T>
            <MeetingStatusChip status={m.status} />
          </View>
          {m.started_at && (
            <T style={styles.meta}>
              بدأ {time(m.started_at)} ·{' '}
              {m.mode === 'in_branch'
                ? `من داخل الفرع${m.start_distance_m !== null ? ` (${m.start_distance_m} متر)` : ''}`
                : `عن بُعد${m.remote_reason ? ` — ${REASON_LABEL[m.remote_reason]}` : ''}`}
            </T>
          )}
          {m.over_remote_limit && <T style={{ color: colors.goldText, fontSize: font.tiny }}>بعد حد أيام «عن بُعد» — يُحسب ناقص.</T>}
          {m.open && <T style={styles.meta}>المحضر يُقفل {time(m.close_by)}</T>}
          {held && <T style={styles.meta}>إثبات من داخل الفرع: {m.proofs} (المطلوب {m.min_proofs} على الأقل غير المدير)</T>}
          {m.status === 'missed' && <T style={{ color: colors.danger }}>لم يبدأ الاجتماع قبل آخر موعد — اليوم «لم يُعقد».</T>}
          {m.status === 'exempt' && <T style={styles.meta}>المدير كان في إجازة — اليوم معفى.</T>}
        </View>

        {m.is_manager && m.open && <CodeBox id={m.id} />}
        {m.can_check_in && (
          <View style={styles.card}>
            <CheckInPanel meetingId={m.id} canRemote={m.my_departments.length > 0} onDone={() => void load()} />
          </View>
        )}

        {held && (
          <>
            <View style={styles.card}>
              <T style={{ fontWeight: '800' }}>الحضور</T>
              {m.expected.map((e) => (
                <View key={e.user_id} style={{ flexDirection: row, gap: 8 }}>
                  <T style={{ flex: 1 }}>
                    {e.user?.full_name} <Text style={styles.meta}>({e.departments.map((d) => DEPT_LABEL[d]).join('، ')})</Text>
                  </T>
                  <Text style={{ color: STATE[e.state][1], fontSize: font.tiny, fontWeight: '700' }}>{STATE[e.state][0]}</Text>
                </View>
              ))}
              {m.attendance.map((a) => (
                <View key={a.user.id} style={{ gap: 2 }}>
                  <T>
                    {a.user.full_name}
                    {a.role === 'witness' ? ' (شاهد)' : ''}
                  </T>
                  <T style={styles.meta}>
                    {a.kind === 'in_branch' ? `داخل الفرع${a.distance_m !== null ? ` · ${a.distance_m} متر` : ''}` : `عن بُعد${a.remote_reason ? ` · ${REASON_LABEL[a.remote_reason]}` : ''}`}
                    {' · '}
                    {time(a.checked_at)} · {a.confirmed_at ? 'أكد المحضر' : 'لم يؤكد'}
                  </T>
                  {!!a.objection && <T style={{ color: colors.danger, fontSize: font.tiny }}>ملاحظة: {a.objection}</T>}
                </View>
              ))}
            </View>

            {m.items.map((item) => (
              <ItemCard key={`${item.department}-${item.updated_at ?? ''}-${item.fields.length}`} meeting={m} item={item} onSaved={setM} />
            ))}

            <View style={styles.card}>
              <T style={{ fontWeight: '800' }}>القرارات</T>
              {m.open && m.is_manager ? (
                <>
                  <TextInput value={decisions ?? m.decisions} onChangeText={setDecisions} multiline maxLength={6000} style={[styles.input, { minHeight: 90 }]} />
                  <Button
                    title="حفظ القرارات"
                    disabled={decisions === null}
                    loading={busy === 'decisions'}
                    onPress={async () => {
                      if (await act('decisions', () => branchMeetingsApi.decisions(m.id, decisions ?? ''))) setDecisions(null);
                    }}
                  />
                </>
              ) : (
                <T style={m.decisions ? undefined : styles.meta}>{m.decisions || 'لا قرارات.'}</T>
              )}
            </View>

            <ActionsCard meeting={m} reload={() => void load()} onSaved={setM} />

            {m.can_confirm &&
              (m.my_attendance?.confirmed_at ? (
                <Text style={{ color: colors.successText }}>أكدت حضورك والمحضر.</Text>
              ) : (
                <View style={styles.card}>
                  <Button title="حضرت والمحضر صحيح" icon="checkmark-done-outline" loading={busy === 'confirm'} onPress={() => void act('confirm', () => branchMeetingsApi.confirm(m.id, ''))} />
                  {!objecting ? (
                    <Button title="عندي ملاحظة" variant="secondary" onPress={() => setObjecting(true)} />
                  ) : (
                    <>
                      <TextInput value={objection} onChangeText={setObjection} multiline maxLength={2000} style={styles.input} placeholder="الملاحظة" placeholderTextColor={colors.textMuted} />
                      <Button
                        title="تأكيد مع الملاحظة"
                        variant="secondary"
                        disabled={!objection.trim()}
                        loading={busy === 'object'}
                        onPress={() => void act('object', () => branchMeetingsApi.confirm(m.id, objection))}
                      />
                    </>
                  )}
                </View>
              ))}

            {m.can_close && (
              <View style={styles.card}>
                {unconfirmed > 0 && <T style={{ color: colors.goldText, fontSize: font.tiny }}>{unconfirmed} لم يؤكد المحضر بعد — القفل الآن يجعله «ناقص».</T>}
                {m.proofs < m.min_proofs && (
                  <T style={{ color: colors.goldText, fontSize: font.tiny }}>أقل من {m.min_proofs} إثبات من داخل الفرع — القفل الآن يجعله «إثبات ضعيف».</T>
                )}
                <Button
                  title="قفل المحضر"
                  loading={busy === 'close'}
                  disabled={busy === 'decisions'}
                  onPress={() =>
                    void act('close', async () => {
                      // القرارات المكتوبة ولسه ما اتحفظتش تتحفظ الأول، وإلا تضيع مع القفل.
                      if (decisions !== null) {
                        setM(await branchMeetingsApi.decisions(m.id, decisions));
                        setDecisions(null);
                      }
                      return branchMeetingsApi.close(m.id);
                    })
                  }
                />
              </View>
            )}
            {!m.open && m.absent.length > 0 && <T style={{ color: colors.danger }}>غاب بدون إجازة: {m.absent.map((u) => u.full_name).join('، ')}</T>}
            {!m.open && m.excused.length > 0 && <T style={styles.meta}>في إجازة: {m.excused.map((u) => u.full_name).join('، ')}</T>}
          </>
        )}
        <ErrorBox message={actionError} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 8 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  code: { fontSize: 40, fontWeight: '700', letterSpacing: 8, color: colors.navy },
  chip: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg },
  chipOn: { backgroundColor: colors.navyFill, borderColor: colors.navyFill },
  approved: { backgroundColor: colors.successSoft, borderRadius: radius.md, padding: 10, gap: 4 },
  input: {
    ...textRight,
    minHeight: 60,
    textAlignVertical: 'top',
    color: colors.text,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: 10,
    fontSize: font.small,
  },
});
