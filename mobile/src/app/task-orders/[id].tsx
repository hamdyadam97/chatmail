/** تفاصيل التكليف: تأكيد «تم إنشاء المهمة»، قرار صاحب التكليف بعد المهلة، والنقل لموظف آخر. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { PeoplePicker } from '@/components/PeoplePicker';
import { Text, TextInput } from '@/components/Text';
import { ConfirmTaskButton, TaskOrderChip } from '@/components/taskOrders';
import { Button, Empty, Header, Loading, T, success, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { taskOrdersApi, decisionText, DECISION_LABEL, DISCUSSION_KINDS, EVENT_LABEL, type TaskDecision, type TaskOrder } from '@/lib/taskOrders';
import { fullDate } from '@/lib/format';
import { openAttachment } from '@/lib/files';
import { pickFile, type LocalFile } from '@/lib/upload';
import type { AttachmentMeta } from '@/lib/types';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import type { DirectoryUser } from '@/lib/types';

function NoteInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.textMuted}
      multiline
      maxLength={4000}
      style={[styles.noteInput, textRight]}
    />
  );
}

function DecidePanel({ o, onDone }: { o: TaskOrder; onDone: (x: TaskOrder) => void }) {
  const [decision, setDecision] = useState<TaskDecision>('guidance');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const needsAmount = decision === 'deduction' || decision === 'extension';
  const submit = async () => {
    setBusy(true);
    try {
      const x = await taskOrdersApi.decide(o.id, { decision, amount: needsAmount ? Number(amount) : null, note: note.trim() });
      success();
      setNote('');
      setAmount('');
      onDone(x);
    } catch (err) {
      Alert.alert('تعذر الحفظ', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.danger }]}>
      <View style={{ flexDirection: row, alignItems: 'center', gap: 8 }}>
        <Ionicons name="warning-outline" size={22} color={colors.danger} />
        <T style={[styles.section, { flex: 1 }]}>
          {o.assignee.full_name} كلّفته بإنشاء المهمة ولم يتفاعل حتى الآن — قرارك
        </T>
      </View>
      <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
        {(Object.keys(DECISION_LABEL) as TaskDecision[]).map((k) => (
          <Pressable
            key={k}
            onPress={() => {
              tap();
              setDecision(k);
              setAmount('');
            }}
            style={[styles.choice, decision === k && { backgroundColor: colors.navyFill }]}
          >
            <Text style={[styles.choiceText, decision === k && { color: '#fff' }]}>{DECISION_LABEL[k]}</Text>
          </Pressable>
        ))}
      </View>
      {needsAmount && (
        <TextInput
          value={amount}
          onChangeText={(v) => setAmount(v.replace(/[^0-9]/g, ''))}
          keyboardType="number-pad"
          placeholder={decision === 'deduction' ? 'عدد أيام الخصم' : 'المهلة الإضافية بساعات العمل'}
          placeholderTextColor={colors.textMuted}
          style={[styles.amount, textRight]}
        />
      )}
      <NoteInput value={note} onChange={setNote} placeholder="ملاحظة (اختياري)" />
      <T style={styles.meta}>يصل القرار للمكلَّف وحده ويُسجَّل هنا. الخصم يُسجَّل كقرار ولا يُنفَّذ على الراتب تلقائيًا.</T>
      <Button title="تسجيل القرار" icon="checkmark" variant="danger" loading={busy} disabled={needsAmount && !Number(amount)} onPress={submit} />
    </View>
  );
}

function ReassignPanel({ o, onDone }: { o: TaskOrder; onDone: (x: TaskOrder) => void }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<DirectoryUser[]>([]);
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <Button title="تكليف شخص آخر بدلًا منه" icon="swap-horizontal-outline" variant="secondary" onPress={() => setOpen(true)} />
    );
  }
  const submit = async () => {
    setBusy(true);
    try {
      const x = await taskOrdersApi.reassign(o.id, to[0].id);
      success();
      onDone(x);
    } catch (err) {
      Alert.alert('تعذر النقل', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.navy }]}>
      <T style={styles.section}>من ينشئ المهمة بدلًا منه؟</T>
      <PeoplePicker value={to} onChange={(v) => setTo(v.slice(-1))} placeholder="اختر موظفًا" />
      <T style={styles.meta}>سيرى المحادثة كلها بمرفقاتها، ويبدأ له الوقت من جديد. لا يرى ما قررته على من قبله.</T>
      <Button title="نقل التكليف" icon="arrow-forward" loading={busy} disabled={!to.length} onPress={submit} />
      <Button title="تراجع" variant="plain" onPress={() => setOpen(false)} />
    </View>
  );
}

/** «النقاش»: بين صاحب التكليف والمكلَّف فقط، قبل إنشاء المهمة وبعده. لا يوقف المهلة. */
const MAX_FILES = 5;

function FileRow({ meta }: { meta: AttachmentMeta }) {
  return (
    <Pressable
      onPress={() => {
        tap();
        void openAttachment(meta).catch((err) => Alert.alert('تعذر فتح الملف', errorText(err)));
      }}
      style={({ pressed }) => [styles.file, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }]}
    >
      <Ionicons name="document-attach-outline" size={18} color={colors.navy} />
      <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
        {meta.name}
      </T>
    </Pressable>
  );
}

function Discussion({ o, onDone }: { o: TaskOrder; onDone: (x: TaskOrder) => void }) {
  const { user } = useAuth();
  const [text, setText] = useState('');
  const [question, setQuestion] = useState(false);
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [busy, setBusy] = useState(false);
  const me = String(user?.id ?? '');
  const other = me === o.ordered_by.id ? o.assignee : o.ordered_by;
  const messages = (o.events ?? []).filter((e) => DISCUSSION_KINDS.includes(e.kind));
  if (!messages.length && !o.can_comment) return null;
  const send = async () => {
    setBusy(true);
    try {
      const x = await taskOrdersApi.comment(o.id, text.trim(), question, files);
      success();
      setText('');
      setQuestion(false);
      setFiles([]);
      onDone(x);
    } catch (err) {
      Alert.alert('تعذر الإرسال', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.card}>
      <T style={styles.section}>النقاش</T>
      <T style={styles.meta}>بينك وبين {other.full_name} فقط. لا يوقف المهلة.</T>
      {!!o.question_waiting && (
        <View style={styles.waiting}>
          <Ionicons name="help-circle-outline" size={18} color={colors.navy} />
          <T style={{ flex: 1, fontSize: font.small, color: colors.navy, fontWeight: '700' }}>
            {o.question_waiting === 'me' ? 'استفسار بانتظار ردك' : `بانتظار رد ${other.full_name} على استفسارك`}
          </T>
        </View>
      )}
      {messages.map((e) => {
        const mine = e.actor?.id === me;
        return (
          <View key={e.id} style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
            <T style={styles.meta}>
              {e.actor?.full_name}
              {e.kind === 'question' ? ' · استفسار' : ''} · {fullDate(e.created_at)}
            </T>
            {!!e.note && <T style={{ fontSize: font.body, color: colors.text }}>{e.note}</T>}
            {(e.files ?? []).map((f) => (
              <FileRow key={f.id} meta={f} />
            ))}
          </View>
        );
      })}
      {o.can_comment && (
        <>
          <NoteInput value={text} onChange={setText} placeholder={`رسالة إلى ${other.full_name}`} />
          <Pressable
            onPress={() => {
              tap();
              setQuestion((q) => !q);
            }}
            style={{ flexDirection: row, alignItems: 'center', gap: 8 }}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: question }}
          >
            <Ionicons name={question ? 'checkbox' : 'square-outline'} size={22} color={colors.navy} />
            <T style={{ fontSize: font.small, color: colors.text }}>استفسار (ينتظر رد {other.full_name})</T>
          </Pressable>
          {files.map((f, i) => (
            <View key={`${f.uri}-${i}`} style={[styles.file, { flexDirection: row }]}>
              <Ionicons name="document-outline" size={18} color={colors.textMuted} />
              <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
                {f.name}
              </T>
              <Pressable onPress={() => setFiles((prev) => prev.filter((_, j) => j !== i))} hitSlop={10} accessibilityLabel={`شيل ${f.name}`}>
                <Ionicons name="close-circle" size={20} color={colors.textMuted} />
              </Pressable>
            </View>
          ))}
          {files.length < MAX_FILES && (
            <Pressable
              onPress={() => pickFile((f) => setFiles((prev) => [...prev, f].slice(0, MAX_FILES)))}
              style={({ pressed }) => [styles.file, { flexDirection: row, justifyContent: 'center' }, pressed && { backgroundColor: colors.navySoft }]}
              accessibilityRole="button"
            >
              <Ionicons name="attach" size={18} color={colors.navy} />
              <T style={{ fontSize: font.small, color: colors.navy, fontWeight: '700' }}>إرفاق ملف أو صورة</T>
            </Pressable>
          )}
          <Button title="إرسال" icon="send" loading={busy} disabled={!text.trim() && !files.length} onPress={send} />
        </>
      )}
    </View>
  );
}

export default function TaskOrderDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [o, setO] = useState<TaskOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setO(await taskOrdersApi.get(id));
    } catch (err) {
      setError(errorText(err, 'لا يمكن عرض هذا التكليف'));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error || !o) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <Header title="" back />
        {error ? <Empty icon="list-outline" title={error} /> : <Loading />}
      </View>
    );
  }
  const source = o.approval_id
    ? `/approvals/${o.approval_id}`
    : o.source_id
      ? `/mail/${o.source_id}`
      : o.meeting_id
        ? `/branch-meetings/${o.meeting_id}`
        : null;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title="" back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <View style={{ flexDirection: row, alignItems: 'flex-start', gap: 8 }}>
            <T style={[styles.title, { flex: 1 }]}>إنشاء مهمة: {o.title ?? '(بلا عنوان)'}</T>
            <TaskOrderChip o={o} />
          </View>
          <T style={styles.meta}>صاحب التكليف: {o.ordered_by.full_name}</T>
          <T style={styles.meta}>ينشئ المهمة: {o.assignee.full_name}</T>
          <T style={styles.meta}>المهمة لـ: {o.performer?.full_name ?? 'يحدده من ينشئ المهمة'}</T>
          <T style={styles.meta}>كُلّف: {fullDate(o.created_at)}</T>
          {o.status === 'open' && !!o.due_at && <T style={styles.meta}>المطلوب قبل: {fullDate(o.due_at)}</T>}
          {!!o.note && <T style={styles.body}>{o.note}</T>}
          {source && (
            <Button
              title={o.approval_id ? 'فتح الطلب' : o.meeting_id ? 'فتح محضر الاجتماع' : 'فتح المحادثة'}
              icon="open-outline"
              variant="secondary"
              onPress={() => router.push(source as never)}
            />
          )}
          {o.can_confirm && <ConfirmTaskButton id={o.id} onDone={setO} />}
        </View>

        {o.can_decide && <DecidePanel o={o} onDone={setO} />}
        {o.can_reassign && <ReassignPanel o={o} onDone={(x) => router.replace(`/task-orders/${x.id}`)} />}
        <Discussion o={o} onDone={setO} />

        <View style={styles.card}>
          <T style={styles.section}>السجل</T>
          {o.events?.filter((e) => !DISCUSSION_KINDS.includes(e.kind)).map((e) => (
            <View key={e.id} style={styles.event}>
              <T style={{ fontWeight: '700', fontSize: font.small, color: e.kind === 'late' ? colors.danger : colors.text }}>
                {e.kind === 'decision' ? `${EVENT_LABEL.decision}: ${decisionText(e)}` : EVENT_LABEL[e.kind]}
              </T>
              <T style={styles.meta}>
                {e.actor ? e.actor.full_name : 'النظام'} · {fullDate(e.created_at)}
              </T>
              {!!e.note && <T style={{ fontSize: font.small, color: colors.textSoft }}>{e.note}</T>}
            </View>
          ))}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 22, fontWeight: '800', lineHeight: 30 },
  file: { alignItems: 'center', gap: 8, padding: 8, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, marginTop: 6 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  body: { fontSize: font.body, color: colors.text, backgroundColor: colors.bg, padding: 10, borderRadius: radius.md },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  section: { fontWeight: '800', fontSize: font.body },
  waiting: { flexDirection: row, alignItems: 'center', gap: 6, backgroundColor: colors.navySoft, borderRadius: radius.md, padding: 10 },
  bubble: { borderRadius: radius.md, padding: 10, gap: 4, maxWidth: '88%' },
  mine: { alignSelf: 'flex-start', backgroundColor: colors.navySoft },
  theirs: { alignSelf: 'flex-end', backgroundColor: colors.chip },
  event: { borderRightWidth: 2, borderColor: colors.border, paddingHorizontal: 10, gap: 4 },
  noteInput: {
    minHeight: 80,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: 12,
    fontSize: font.body,
    color: colors.text,
  },
  amount: { height: 44, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 12, fontSize: font.body, color: colors.text },
  choice: { paddingHorizontal: 14, height: 34, borderRadius: 17, justifyContent: 'center', backgroundColor: colors.chip },
  choiceText: { fontSize: font.small, fontWeight: '700', color: colors.textSoft },
});
