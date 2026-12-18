/** «إنشاء مهمة» في التطبيق: شارة الحالة، وشريط تكليفات المحادثة، ونموذج التكليف (شيت سفلي). */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';

import { PeoplePicker } from '@/components/PeoplePicker';
import { Text, TextInput } from '@/components/Text';
import { Button, ErrorBox, T, success, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { taskOrdersApi, type TaskOrder } from '@/lib/taskOrders';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import type { DirectoryUser } from '@/lib/types';

/** شارة حالة التكليف — «لم يتفاعل» تتقدم على «بانتظار إنشاء المهمة». */
export function TaskOrderChip({ o }: { o: Pick<TaskOrder, 'status' | 'late'> }) {
  const [tone, label] = o.late
    ? [colors.dangerSoft, colors.danger, 'لم يتفاعل']
    : o.status === 'open'
      ? [colors.goldSoft, colors.goldText, 'بانتظار إنشاء المهمة']
      : o.status === 'created'
        ? [colors.successSoft, colors.successText, 'أُنشئت المهمة']
        : [colors.navySoft, colors.navy, 'نُقل لموظف آخر'];
  return (
    <Text style={{ backgroundColor: tone[0], color: tone[1], fontSize: font.tiny, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.sm }}>
      {label}
    </Text>
  );
}

/** تأكيد «تم إنشاء المهمة» — للمكلَّف داخل الشريط أو صفحة التفاصيل. */
export function ConfirmTaskButton({ id, onDone }: { id: string; onDone?: (o: TaskOrder) => void }) {
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const o = await taskOrdersApi.created(id);
      success();
      onDone?.(o);
    } catch (err) {
      Alert.alert('تعذر الحفظ', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return <Button title="تم إنشاء المهمة" icon="checkmark-done-outline" loading={busy} onPress={submit} />;
}

/** حالة تكليفات هذه المحادثة لكل من يقرؤها — بلا ملاحظات ولا قرارات. */
export function TaskOrderStrips({ sourceId }: { sourceId: string }) {
  const [items, setItems] = useState<TaskOrder[]>([]);
  const load = useCallback(() => {
    taskOrdersApi
      .forConversation(sourceId)
      .then(setItems)
      .catch(() => undefined);
  }, [sourceId]);
  useEffect(() => {
    const t = setInterval(load, 5000);
    load();
    return () => clearInterval(t);
  }, [load]);
  if (!items.length) return null;
  return (
    <View style={{ gap: 8 }}>
      {items.map((o) => (
        <Pressable
          key={o.id}
          disabled={!o.is_party}
          onPress={() => router.push(`/task-orders/${o.id}`)}
          style={({ pressed }) => [styles.strip, { flexDirection: row }, pressed && { opacity: 0.85 }]}
        >
          <Ionicons name="list-outline" size={18} color={colors.navy} />
          <View style={{ flex: 1, gap: 2 }}>
            <T style={{ fontSize: font.small }}>
              {o.ordered_by.full_name} كلّف {o.assignee.full_name} بإنشاء مهمة
              {o.performer ? ` ينجزها ${o.performer.full_name}` : ''}
            </T>
            <TaskOrderChip o={o} />
          </View>
          {o.can_confirm && <ConfirmTaskButton id={o.id} onDone={load} />}
        </Pressable>
      ))}
    </View>
  );
}

/** نموذج «إنشاء مهمة»: المكلَّف، ولمن المهمة (اختياري)، وملاحظة. */
export function TaskOrderSheet({
  sourceId,
  approvalId,
  visible,
  onClose,
}: {
  sourceId: string;
  approvalId?: string;
  visible: boolean;
  onClose: () => void;
}) {
  const [assignee, setAssignee] = useState<DirectoryUser[]>([]);
  const [performer, setPerformer] = useState<DirectoryUser[]>([]);
  const [forMe, setForMe] = useState(false);
  const { user } = useAuth();
  // اسم مكتوب لم يُختر من القائمة كان يُتجاهل بصمت: لا إرسال حتى يُختار.
  const [typedAssignee, setTypedAssignee] = useState('');
  const [typedPerformer, setTypedPerformer] = useState('');
  const unpicked = !!typedAssignee.trim() || (!forMe && !!typedPerformer.trim());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await taskOrdersApi.create({
        source_id: sourceId,
        approval_id: approvalId,
        assignee_id: assignee[0].id,
        performer_id: forMe ? (user ? String(user.id) : null) : performer[0]?.id ?? null,
        note: note.trim(),
      });
      success();
      setAssignee([]);
      setPerformer([]);
      setForMe(false);
      setNote('');
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <Pressable style={{ flex: 1 }} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.grabber} />
          <T style={styles.sheetTitle}>إنشاء مهمة بخصوص هذه المحادثة</T>
          <PeoplePicker value={assignee} onChange={(v) => setAssignee(v.slice(-1))} placeholder="من ستكلّف بإنشاء المهمة؟" onPending={setTypedAssignee} />
          {!forMe && (
            <PeoplePicker value={performer} onChange={(v) => setPerformer(v.slice(-1))} placeholder="المهمة لمن؟ (اختياري)" onPending={setTypedPerformer} />
          )}
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: forMe }}
            onPress={() => {
              tap();
              setForMe((v) => !v);
            }}
            style={{ flexDirection: row, alignItems: 'center', gap: 8 }}
          >
            <Ionicons name={forMe ? 'checkbox' : 'square-outline'} size={22} color={colors.navy} />
            <T style={{ fontSize: font.small }}>المهمة لي أنا</T>
          </Pressable>
          {!forMe && !performer.length && <T style={styles.meta}>لو تركتها فارغة، يحدد من ينشئ المهمة المسؤول عن إنجازها.</T>}
          {assignee.length > 0 && (
            <T style={[styles.meta, { color: colors.goldText }]}>من ستكلّفه بإنشاء المهمة سيرى هذه المحادثة كلها بمرفقاتها، ويُضاف إليها «نسخة» إن لم يكن فيها.</T>
          )}
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="ملاحظات لمن ينشئ المهمة (اختياري)"
            placeholderTextColor={colors.textMuted}
            multiline
            maxLength={4000}
            style={[styles.note, textRight]}
          />
          {unpicked && (
            <T style={[styles.meta, { color: colors.danger }]}>اختر الاسم من القائمة التي تظهر تحت الخانة، أو امسح ما كتبته.</T>
          )}
          <Button title="إرسال التكليف" icon="send" loading={busy} disabled={!assignee.length || unpicked} onPress={submit} />
          <Button title="تراجع" variant="plain" onPress={onClose} />
          <ErrorBox message={error} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** زر «إنشاء مهمة» يظهر للمديرين فقط (التنفيذي/الإقليمي/مدير الفرع/مدير النظام). */
export function useCanOrderTasks() {
  const [can, setCan] = useState(false);
  useEffect(() => {
    taskOrdersApi
      .meta()
      .then((m) => setCan(m.can_order))
      .catch(() => undefined);
  }, []);
  return can;
}

export function TaskOrderButton({ onPress }: { onPress: () => void }) {
  const can = useCanOrderTasks();
  if (!can) return null;
  return (
    <Pressable
      hitSlop={8}
      onPress={() => {
        tap();
        onPress();
      }}
      accessibilityRole="button"
      style={({ pressed }) => [styles.orderBtn, { flexDirection: row }, pressed && { opacity: 0.7 }]}
    >
      <Ionicons name="list-outline" size={16} color={colors.navy} />
      <Text style={{ color: colors.navy, fontWeight: '700', fontSize: font.small }}>إنشاء مهمة</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: { alignItems: 'center', gap: 10, backgroundColor: colors.card, borderRadius: radius.lg, padding: 12, borderWidth: 1, borderColor: colors.border },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, gap: 12 },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: 4 },
  sheetTitle: { fontSize: font.title, fontWeight: '800' },
  meta: { fontSize: font.tiny, color: colors.textMuted, lineHeight: 18 },
  note: { minHeight: 72, maxHeight: 140, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 12, fontSize: font.body, color: colors.text, textAlignVertical: 'top' },
  orderBtn: { alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.md, backgroundColor: colors.navySoft },
});
