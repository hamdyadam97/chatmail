/** موعد: التفاصيل، وتأكيد / اقتراح وقت آخر / اعتذار (للمدير ومدير مكتبه)، وقبول المقترح أو رفضه، والإلغاء. */
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';

import { SlotPicker } from '@/components/SlotPicker';
import { Button, Empty, Header, Loading, T, success } from '@/components/ui';
import { errorText } from '@/lib/api';
import { KIND_LABELS, STATUS_COLORS, STATUS_LABELS, appointmentsApi, whenText, type Appointment } from '@/lib/appointments';
import { colors, font, row } from '@/lib/theme';

export default function AppointmentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [a, setA] = useState<Appointment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [proposing, setProposing] = useState(false);
  const [other, setOther] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setA(await appointmentsApi.get(id));
    } catch (err) {
      setError(errorText(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error || !a) {
    return (
      <View style={{ flex: 1 }}>
        <Header title="" back />
        {error ? <Empty icon="alert-circle-outline" title="تعذر فتح الموعد" hint={error} /> : <Loading />}
      </View>
    );
  }

  const run = async (key: string, fn: () => Promise<Appointment>) => {
    setBusy(key);
    try {
      setA(await fn());
      setProposing(false);
      setOther(null);
      success();
    } catch (err) {
      Alert.alert('تعذر التنفيذ', errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const [fg, bg] = STATUS_COLORS[a.status];
  const answering = a.role !== 'requester';

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="" back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}>
        <View style={{ flexDirection: row, gap: 8, alignItems: 'center' }}>
          <Text style={[styles.chip, { color: colors.navy, backgroundColor: colors.navySoft }]}>{KIND_LABELS[a.kind]}</Text>
          <Text style={[styles.chip, { color: fg, backgroundColor: bg }]}>{STATUS_LABELS[a.status]}</Text>
        </View>
        <T style={{ fontSize: font.title, fontWeight: '700' }}>{a.subject}</T>
        <View style={styles.card}>
          <Line label="مقدم الطلب" value={a.requester.full_name} hint={a.requester_job} />
          <Line label="مع" value={a.host.full_name} />
          <Line label={a.status === 'proposed' ? 'الوقت المطلوب' : 'الموعد'} value={whenText(a.start_at)} strike={a.status === 'proposed'} />
          {!!a.proposed_start_at && <Line label="الوقت المقترح" value={whenText(a.proposed_start_at)} strong />}
          {!!a.decided_by && <Line label="ردّ عليه" value={a.decided_by.full_name} />}
        </View>
        {a.status === 'confirmed' && (
          <View style={[styles.note, { backgroundColor: colors.successSoft }]}>
            <T style={{ color: colors.successText, fontSize: font.small }}>تم التأكيد — يصلكما تذكير قبل الموعد بيوم وبساعة.</T>
          </View>
        )}
        {a.can_respond_proposal && (
          <View style={[styles.note, { backgroundColor: colors.navySoft }]}>
            <T style={{ color: colors.info, fontSize: font.small }}>اقتُرح عليك وقت آخر. اقبله ليتأكد الموعد، أو ارفضه فيُلغى الطلب.</T>
          </View>
        )}

        {a.can_confirm && (
          <Button title="تأكيد" icon="checkmark" loading={busy === 'confirm'} onPress={() => run('confirm', () => appointmentsApi.act(a.id, 'confirm'))} />
        )}
        {a.can_answer && (
          <Button title="اقتراح وقت آخر" icon="calendar-outline" variant="secondary" onPress={() => setProposing((p) => !p)} />
        )}
        {proposing && (
          <View style={styles.card}>
            <SlotPicker hostId={a.host.id} exclude={a.id} value={other} onChange={setOther} />
            <Button
              title="إرسال الوقت المقترح"
              disabled={!other}
              loading={busy === 'propose'}
              onPress={() => run('propose', () => appointmentsApi.propose(a.id, other!))}
            />
          </View>
        )}
        {a.can_answer && (
          <Button title="اعتذار" variant="danger" loading={busy === 'decline'} onPress={() => run('decline', () => appointmentsApi.act(a.id, 'decline'))} />
        )}
        {a.can_respond_proposal && (
          <>
            <Button title="قبول الوقت المقترح" icon="checkmark" loading={busy === 'accept'} onPress={() => run('accept', () => appointmentsApi.act(a.id, 'accept'))} />
            <Button title="رفض" variant="secondary" loading={busy === 'reject'} onPress={() => run('reject', () => appointmentsApi.act(a.id, 'reject'))} />
          </>
        )}
        {a.can_cancel && (
          <Button
            title={answering ? 'إلغاء الموعد' : 'إلغاء طلبي'}
            variant="plain"
            loading={busy === 'cancel'}
            onPress={() =>
              Alert.alert(answering ? 'إلغاء الموعد؟' : 'إلغاء طلبك؟', 'سيصل إشعار للطرف الآخر.', [
                { text: 'رجوع', style: 'cancel' },
                { text: 'إلغاء', style: 'destructive', onPress: () => void run('cancel', () => appointmentsApi.act(a.id, 'cancel')) },
              ])
            }
          />
        )}
      </ScrollView>
    </View>
  );
}

function Line({ label, value, hint, strike, strong }: { label: string; value: string; hint?: string; strike?: boolean; strong?: boolean }) {
  return (
    <View style={{ gap: 2 }}>
      <T style={{ color: colors.textMuted, fontSize: font.tiny }}>{label}</T>
      <T
        style={[
          { fontWeight: '600' },
          strike && { textDecorationLine: 'line-through', color: colors.textMuted },
          strong && { color: colors.info, fontWeight: '700' },
        ]}
      >
        {value}
      </T>
      {!!hint && <T style={{ color: colors.textMuted, fontSize: font.tiny }}>{hint}</T>}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: { fontSize: 12, fontWeight: '700', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 10, overflow: 'hidden' },
  card: { backgroundColor: colors.card, borderRadius: 18, padding: 14, gap: 12 },
  note: { borderRadius: 12, padding: 12 },
});
