/** المواعيد: طلب موعد من الأوقات المتاحة، وطلباتي، وطلبات لي (لمن يستقبل أو مدير مكتب). */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';

import { SlotPicker } from '@/components/SlotPicker';
import { Avatar, Button, Empty, ErrorBox, Field, Header, Loading, T, success, tap } from '@/components/ui';
import { errorText } from '@/lib/api';
import {
  KIND_LABELS,
  STATUS_COLORS,
  STATUS_LABELS,
  appointmentsApi,
  whenText,
  type Appointment,
  type AppointmentKind,
  type Box,
  type Host,
  type ListState,
} from '@/lib/appointments';
import { colors, font, row } from '@/lib/theme';

type Tab = 'book' | Box;

export default function AppointmentsScreen() {
  const [tab, setTab] = useState<Tab>('book');
  const [answers, setAnswers] = useState(false);

  useFocusEffect(
    useCallback(() => {
      appointmentsApi
        .settings()
        .then((s) => setAnswers(s.enabled || s.delegate_for.length > 0))
        .catch(() => undefined);
    }, []),
  );

  const tabs: { key: Tab; label: string }[] = [
    { key: 'book', label: 'طلب موعد' },
    { key: 'mine', label: 'طلباتي' },
    ...(answers ? [{ key: 'incoming' as Tab, label: 'طلبات لي' }] : []),
  ];

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="المواعيد" back />
      <View style={[styles.segment, { flexDirection: row }]}>
        {tabs.map((t) => (
          <Pressable
            key={t.key}
            onPress={() => {
              tap();
              setTab(t.key);
            }}
            style={[styles.segItem, t.key === tab && styles.segActive]}
          >
            <Text style={[styles.segText, t.key === tab && { color: colors.navy, fontWeight: '700' }]}>{t.label}</Text>
          </Pressable>
        ))}
      </View>
      {tab === 'book' ? <Book onSent={() => setTab('mine')} /> : <List key={tab} box={tab} />}
    </View>
  );
}

function Book({ onSent }: { onSent: () => void }) {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [host, setHost] = useState<Host | null>(null);
  const [kind, setKind] = useState<AppointmentKind | null>(null);
  const [subject, setSubject] = useState('');
  const [slot, setSlot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Appointment | null>(null);
  const [round, setRound] = useState(0);

  useFocusEffect(
    useCallback(() => {
      appointmentsApi
        .hosts()
        .then(setHosts)
        .catch((err) => {
          setError(errorText(err));
          setHosts([]);
        });
    }, []),
  );

  const send = async () => {
    if (!host || !kind || !slot) return;
    setBusy(true);
    setError(null);
    try {
      setSent(await appointmentsApi.request({ host_id: host.user.id, kind, subject, start_at: slot }));
      success();
    } catch (err) {
      setError(errorText(err));
      setSlot(null);
      setRound((r) => r + 1); // reload free times: someone may have just taken it
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <View style={{ padding: 20, gap: 14, alignItems: 'center' }}>
        <View style={styles.bigIcon}>
          <Ionicons name="time-outline" size={34} color={colors.goldText} />
        </View>
        <T style={{ fontSize: font.title, fontWeight: '700', textAlign: 'center' }}>تم الحجز، في انتظار التأكيد</T>
        <T style={{ textAlign: 'center' }}>
          {KIND_LABELS[sent.kind]} مع {sent.host.full_name} — {whenText(sent.start_at)}
        </T>
        <T style={{ color: colors.textSoft, textAlign: 'center', lineHeight: 24 }}>
          الوقت محجوز لك مبدئيًا. سيصلك إشعار عند التأكيد أو الاعتذار أو اقتراح وقت آخر.
        </T>
        <Button title="طلباتي" variant="secondary" onPress={onSent} style={{ alignSelf: 'stretch' }} />
        <Button
          title="طلب آخر"
          variant="plain"
          onPress={() => {
            setSent(null);
            setSlot(null);
            setSubject('');
          }}
        />
      </View>
    );
  }
  if (hosts === null) return <Loading />;
  if (!hosts.length) return <Empty icon="calendar-outline" title="لا أحد يستقبل طلبات مواعيد حاليًا" hint={error ?? undefined} />;

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <T style={styles.label}>مع من؟</T>
        {hosts.map((h) => {
          const on = host?.user.id === h.user.id;
          return (
            <Pressable
              key={h.user.id}
              onPress={() => {
                tap();
                setHost(h);
                setKind(h.kinds.length === 1 ? h.kinds[0] : null);
                setSlot(null);
                setError(null);
              }}
              style={[styles.host, { flexDirection: row }, on && styles.hostOn]}
            >
              <Avatar name={h.user.full_name} size={40} />
              <View style={{ flex: 1 }}>
                <T style={{ fontWeight: '700' }}>{h.user.full_name}</T>
                {!!h.job && <T style={{ color: colors.textMuted, fontSize: font.tiny }}>{h.job}</T>}
              </View>
            </Pressable>
          );
        })}
        {host && (
          <>
            <T style={styles.label}>نوع الموعد</T>
            <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 8 }}>
              {host.kinds.map((k) => (
                <Pressable
                  key={k}
                  onPress={() => {
                    tap();
                    setKind(k);
                  }}
                  style={[styles.pill, kind === k && styles.pillOn]}
                >
                  <Text style={[styles.pillText, kind === k && { color: '#fff' }]}>{KIND_LABELS[k]}</Text>
                </Pressable>
              ))}
            </View>
            <Field icon="create-outline" placeholder="الموضوع" value={subject} onChangeText={setSubject} maxLength={300} />
            <View style={styles.note}>
              <T style={{ color: colors.goldText, fontSize: font.small, lineHeight: 22 }}>
                تظهر لك الأوقات المتاحة فقط. لا يظهر جدول {host.user.full_name} ولا مواعيده الأخرى.
              </T>
            </View>
            <SlotPicker key={`${host.user.id}-${round}`} hostId={host.user.id} value={slot} onChange={setSlot} />
            <ErrorBox message={error} />
            {!!slot && <T style={{ color: colors.textSoft }}>{whenText(slot)}</T>}
            <Button title="إرسال الطلب" loading={busy} disabled={!kind || !subject.trim() || !slot} onPress={send} />
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function List({ box }: { box: Box }) {
  const [state, setState] = useState<ListState>(box === 'incoming' ? 'open' : 'upcoming');
  const [items, setItems] = useState<Appointment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await appointmentsApi.list(box, state));
      setError(null);
    } catch (err) {
      setError(errorText(err));
      setItems((p) => p ?? []);
    }
  }, [box, state]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const filters: [ListState, string][] =
    box === 'incoming'
      ? [
          ['open', 'بانتظار الرد'],
          ['upcoming', 'القادمة'],
          ['past', 'السابقة'],
        ]
      : [
          ['upcoming', 'القادمة'],
          ['past', 'السابقة'],
        ];

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: row, gap: 8, paddingHorizontal: 16, marginBottom: 8 }}>
        {filters.map(([k, label]) => (
          <Pressable
            key={k}
            onPress={() => {
              tap();
              setItems(null);
              setState(k);
            }}
            style={[styles.pill, state === k && styles.pillOn]}
          >
            <Text style={[styles.pillText, state === k && { color: '#fff' }]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {items === null ? (
        <Loading />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(a) => a.id}
          contentContainerStyle={{ paddingBottom: 40, flexGrow: 1 }}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
              tintColor={colors.navy}
              colors={[colors.navy]}
            />
          }
          ListEmptyComponent={
            error ? (
              <Empty icon="cloud-offline-outline" title="تعذر التحميل" hint={error} />
            ) : (
              <Empty icon="calendar-outline" title={state === 'open' ? 'لا طلبات بانتظار ردك' : 'لا مواعيد هنا'} />
            )
          }
          renderItem={({ item: a }) => {
            const [fg, bg] = STATUS_COLORS[a.status];
            return (
              <Pressable
                onPress={() => router.push(`/appointments/${a.id}`)}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.navySoft }]}
              >
                <T style={{ fontWeight: '700' }} numberOfLines={1}>
                  {a.subject}
                </T>
                <T style={{ color: colors.textMuted, fontSize: font.tiny }} numberOfLines={1}>
                  {KIND_LABELS[a.kind]} · {box === 'incoming' ? a.requester.full_name : `مع ${a.host.full_name}`}
                </T>
                <View style={{ flexDirection: row, gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Text style={[styles.chip, { color: fg, backgroundColor: bg }]}>{STATUS_LABELS[a.status]}</Text>
                  <Text style={{ fontSize: font.tiny, color: colors.textSoft }}>{whenText(a.start_at)}</Text>
                </View>
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  segment: { marginHorizontal: 16, marginBottom: 10, backgroundColor: colors.chip, borderRadius: 10, padding: 3 },
  segItem: { flex: 1, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  segActive: { backgroundColor: colors.card },
  segText: { fontSize: font.small, color: colors.textSoft, fontWeight: '600' },
  label: { fontWeight: '700', fontSize: font.small },
  host: { gap: 12, alignItems: 'center', padding: 12, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  hostOn: { borderColor: colors.navy, backgroundColor: colors.navySoft },
  pill: { paddingHorizontal: 16, height: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, justifyContent: 'center' },
  pillOn: { backgroundColor: colors.navyFill, borderColor: colors.navyFill },
  pillText: { fontSize: font.small, fontWeight: '600', color: colors.text },
  note: { backgroundColor: colors.goldSoft, borderRadius: 12, padding: 12 },
  row: { gap: 4, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: colors.card, marginHorizontal: 14, borderRadius: 18 },
  chip: { fontSize: 11, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: 'hidden' },
  bigIcon: { width: 70, height: 70, borderRadius: 35, backgroundColor: colors.goldSoft, alignItems: 'center', justifyContent: 'center' },
});
