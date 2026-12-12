/** تفاصيل طلب التدقيق: رد الفرع، مراجعة المرسل (قبول/إعادة)، وقرار المدير التنفيذي بعد المهلة. */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AuditStatusChip } from '@/components/branchAudits';
import { Text, TextInput } from '@/components/Text';
import { Button, Empty, Header, Loading, T, success, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import {
  branchAuditsApi,
  decisionText,
  DECISION_LABEL,
  EVENT_LABEL,
  type AuditDecision,
  type BranchAudit,
} from '@/lib/branchAudits';
import { openAttachment } from '@/lib/files';
import { fullDate } from '@/lib/format';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import { pickFile, type LocalFile } from '@/lib/upload';
import type { AttachmentMeta } from '@/lib/types';

function FileRow({ meta }: { meta: AttachmentMeta }) {
  return (
    <Pressable
      onPress={() => {
        tap();
        void openAttachment(meta).catch((err) => Alert.alert('تعذر فتح الملف', errorText(err)));
      }}
      style={({ pressed }) => [styles.file, { flexDirection: row }, pressed && { backgroundColor: colors.navySoft }]}
    >
      <Ionicons name="document-attach-outline" size={20} color={colors.navy} />
      <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
        {meta.name}
      </T>
    </Pressable>
  );
}

function Note({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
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

function AnswerPanel({ r, onDone }: { r: BranchAudit; onDone: (x: BranchAudit) => void }) {
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const x = await branchAuditsApi.answer(r.id, note.trim(), files);
      success();
      onDone(x);
    } catch (err) {
      Alert.alert('تعذر الإرسال', errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.gold }]}>
      <T style={styles.section}>{r.overdue ? 'المهلة انتهت — رُدّ في أقرب وقت' : `رد الفرع قبل ${fullDate(r.due_at)}`}</T>
      <Note value={note} onChange={setNote} placeholder="الرد" />
      {files.map((f, i) => (
        <View key={`${f.uri}-${i}`} style={[styles.file, { flexDirection: row }]}>
          <Ionicons name="document-text" size={20} color={colors.navy} />
          <T style={{ flex: 1, fontSize: font.small }} numberOfLines={1}>
            {f.name}
          </T>
          <Pressable hitSlop={8} onPress={() => setFiles((prev) => prev.filter((_, j) => j !== i))}>
            <Ionicons name="close-circle" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      ))}
      <Button
        title="إرفاق ملف"
        icon="attach"
        variant="secondary"
        disabled={files.length >= 10}
        onPress={() => pickFile((f) => setFiles((prev) => [...prev, f]))}
      />
      <Button title="إرسال الرد" icon="send" loading={busy} disabled={!note.trim() && !files.length} onPress={submit} />
    </View>
  );
}

function ReviewPanel({ r, onDone }: { r: BranchAudit; onDone: (x: BranchAudit) => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'close' | 'return' | null>(null);
  const act = async (kind: 'close' | 'return') => {
    setBusy(kind);
    try {
      const x = kind === 'close' ? await branchAuditsApi.close(r.id, note.trim()) : await branchAuditsApi.sendBack(r.id, note.trim());
      success();
      setNote('');
      onDone(x);
    } catch (err) {
      Alert.alert('تعذر الحفظ', errorText(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <View style={[styles.card, { borderWidth: 1, borderColor: colors.navy }]}>
      <T style={styles.section}>{r.status === 'answered' ? 'رد الفرع — راجعه' : 'الطلب عند الفرع'}</T>
      <Note value={note} onChange={setNote} placeholder={r.can_return ? 'ملاحظة (مطلوبة للإعادة)' : 'ملاحظة (اختياري)'} />
      {r.can_return && (
        <Button title="إعادة للفرع" icon="arrow-undo" variant="secondary" loading={busy === 'return'} disabled={!note.trim()} onPress={() => act('return')} />
      )}
      <Button title={r.status === 'answered' ? 'قبول وإغلاق الطلب' : 'إغلاق الطلب'} icon="checkmark-done" loading={busy === 'close'} onPress={() => act('close')} />
    </View>
  );
}

function DecidePanel({ r, onDone }: { r: BranchAudit; onDone: (x: BranchAudit) => void }) {
  const [decision, setDecision] = useState<AuditDecision>('notice');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const needsAmount = decision === 'deduction' || decision === 'extension';
  const choices = (Object.keys(DECISION_LABEL) as AuditDecision[]).filter((k) => k !== 'extension' || r.status === 'open');
  const submit = async () => {
    setBusy(true);
    try {
      const x = await branchAuditsApi.decide(r.id, { decision, amount: needsAmount ? Number(amount) : null, note: note.trim() });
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
        <T style={[styles.section, { flex: 1 }]}>الفرع لم يُنجز الطلب في المهلة — قرارك</T>
      </View>
      <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
        {choices.map((k) => (
          <Pressable
            key={k}
            onPress={() => {
              tap();
              setDecision(k);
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
          placeholder={decision === 'deduction' ? 'عدد أيام الخصم' : 'المهلة الإضافية بالساعات'}
          placeholderTextColor={colors.textMuted}
          style={[styles.amount, textRight]}
        />
      )}
      <Note value={note} onChange={setNote} placeholder="ملاحظة (اختياري)" />
      <T style={styles.meta}>يصل القرار لمدير الفرع ومحاسبه ومرسل الطلب، ويُسجَّل على الطلب.</T>
      <Button title="تسجيل القرار" icon="checkmark" variant="danger" loading={busy} disabled={needsAmount && !Number(amount)} onPress={submit} />
    </View>
  );
}

export default function BranchAuditDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [r, setR] = useState<BranchAudit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setR(await branchAuditsApi.get(id));
    } catch (err) {
      setError(errorText(err, 'لا يمكن عرض هذا الطلب'));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <Header title="" back />
        <Empty icon="clipboard-outline" title={error} />
      </View>
    );
  }
  if (!r) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <Header title="" back />
        <Loading />
      </View>
    );
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title="" back large={false} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <View style={{ flexDirection: row, alignItems: 'flex-start', gap: 8 }}>
            <T style={[styles.title, { flex: 1 }]}>{r.title}</T>
            <AuditStatusChip r={r} />
          </View>
          <T style={styles.meta}>الفرع: {r.branch.institute} — {r.branch.name}</T>
          <T style={styles.meta}>من: {r.requested_by.full_name} · {fullDate(r.created_at)}</T>
          <T style={styles.meta}>إلى: {r.recipients?.map((u) => u.full_name).join('، ')}</T>
          {r.status === 'open' && (
            <T style={[styles.meta, r.overdue && { color: colors.danger, fontWeight: '700' }]}>المهلة حتى: {fullDate(r.due_at)}</T>
          )}
          {r.warnings > 0 && <T style={[styles.meta, { color: colors.danger, fontWeight: '700' }]}>إنذارات: {r.warnings}</T>}
          {!!r.note && <T style={styles.body}>{r.note}</T>}
          {r.attachments?.map((a) => <FileRow key={a.id} meta={a} />)}
        </View>

        {r.can_decide && <DecidePanel r={r} onDone={setR} />}
        {r.can_answer && <AnswerPanel r={r} onDone={setR} />}
        {(r.can_close || r.can_return) && <ReviewPanel r={r} onDone={setR} />}

        <View style={styles.card}>
          <T style={styles.section}>السجل</T>
          {r.events?.map((e) => (
            <View key={e.id} style={styles.event}>
              <T style={{ fontWeight: '700', fontSize: font.small, color: e.kind === 'overdue' ? colors.danger : colors.text }}>
                {e.kind === 'decision' ? `${EVENT_LABEL.decision}: ${decisionText(e)}` : EVENT_LABEL[e.kind]}
              </T>
              <T style={styles.meta}>
                {e.actor ? e.actor.full_name : 'النظام'} · {fullDate(e.created_at)}
              </T>
              {!!e.note && <T style={{ fontSize: font.small, color: colors.textSoft }}>{e.note}</T>}
              {e.files.map((f) => (
                <FileRow key={f.id} meta={f} />
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 22, fontWeight: '800', lineHeight: 30 },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  body: { fontSize: font.body, color: colors.text, backgroundColor: colors.bg, padding: 10, borderRadius: radius.md },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  section: { fontWeight: '800', fontSize: font.body },
  file: { alignItems: 'center', gap: 10, padding: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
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
