/**
 * تذكير جديد: النوع، العنوان، اليوم والساعة (أزرار — بلا مكتبة أصلية جديدة)،
 * متى يذكّر، ولمن (لي، و/أو موظفين).
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text, TextInput } from '@/components/Text';

import { Button, ErrorBox, Header, T, success, tap } from '@/components/ui';
import { api, errorText } from '@/lib/api';
import { ALERT_OPTIONS, KIND_ICONS, KIND_LABELS, REPEAT_OPTIONS, remindersApi, type Recurrence, type ReminderKind } from '@/lib/reminders';
import { colors, font, radius, row, textRight } from '@/lib/theme';
import type { DirectoryUser, MailDetail } from '@/lib/types';
import { useAuth } from '@/lib/auth';

const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MINUTES = [0, 15, 30, 45];

function hourLabel(h: number): string {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${h < 12 ? 'ص' : 'م'}`;
}

export default function NewReminderScreen() {
  const { user } = useAuth();
  const [kind, setKind] = useState<ReminderKind>('meeting');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [dayOffset, setDayOffset] = useState(0);
  const [hour, setHour] = useState(() => Math.min(23, new Date().getHours() + 1));
  const [minute, setMinute] = useState(0);
  const [alerts, setAlerts] = useState<number[]>([60]);
  const [repeat, setRepeat] = useState<number | null>(60);
  const [recurrence, setRecurrence] = useState<Recurrence>('none');
  const [includeMe, setIncludeMe] = useState(true);
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [people, setPeople] = useState<DirectoryUser[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<DirectoryUser[] | { results: DirectoryUser[] }>('/users/')
      .then((d) => setUsers(Array.isArray(d) ? d : d.results ?? []))
      .catch(() => undefined);
  }, []);

  // «تذكير بموعد» من رسالة أو تعميم: العنوان، ولمرسلها كل من وصلته (المستلم: لنفسه فقط).
  const { from, id: sourceId } = useLocalSearchParams<{ from?: string; id?: string }>();
  const [prefilled, setPrefilled] = useState(false);
  useEffect(() => {
    if (prefilled || !sourceId || !users.length || (from !== 'correspondence' && from !== 'announcement')) return;
    setPrefilled(true);
    setKind('meeting');
    setAlerts([1440, 60]);
    const me = String(user?.id ?? '');
    const byId = new Map(users.map((u) => [String(u.id), u]));
    const load =
      from === 'correspondence'
        ? api<MailDetail>(`/correspondences/${sourceId}/`).then(async (d) => {
            // I sent something in this conversation (e.g. the original, they replied):
            // everyone of the opened message and of the original, titled like the original.
            const peopleOf = (x: MailDetail) => [
              String(x.sender.id),
              ...x.participants.filter((p) => p.kind === 'to' || p.kind === 'cc').map((p) => String(p.user.id)),
            ];
            const items = [...(d.thread_items ?? [])].sort((a, b) => (a.sent_at || '').localeCompare(b.sent_at || ''));
            const root = items[0];
            const mine = String(d.sender.id) === me || items.some((i) => String(i.sender_id) === me);
            let ids = peopleOf(d);
            let title = d.content?.subject || d.subject || '';
            if (root && String(root.id) !== String(d.id)) {
              title = root.subject || title;
              const original = await api<MailDetail>(`/correspondences/${root.id}/`).catch(() => null);
              if (original) ids = [...ids, ...peopleOf(original)];
            }
            return { title, mine, ids };
          })
        : Promise.all([
            api<{ content: { title: string } | null }>(`/announcements/${sourceId}/`),
            api<{ publisher: { id: string }; recipients: { id: string }[] }>(`/announcements/${sourceId}/audience/`),
          ]).then(([a, aud]) => ({
            title: a.content?.title ?? '',
            mine: String(aud.publisher.id) === me,
            ids: aud.recipients.map((u) => String(u.id)),
          }));
    load
      .then(({ title: t, mine, ids }) => {
        if (t) setTitle(t);
        if (mine) {
          const list = [...new Set(ids)].filter((i) => i !== me).map((i) => byId.get(i)).filter((u): u is DirectoryUser => !!u);
          setPeople(list);
        }
      })
      .catch(() => undefined);
  }, [from, sourceId, users, prefilled, user]);

  const days = useMemo(
    () =>
      Array.from({ length: 30 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() + i);
        return { i, label: i === 0 ? 'اليوم' : i === 1 ? 'غدًا' : `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}` };
      }),
    [],
  );
  const at = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(hour, minute, 0, 0);
    return d;
  }, [dayOffset, hour, minute]);

  const chosen = new Set(people.map((u) => String(u.id)).concat(String(user?.id)));
  const q = query.trim().toLowerCase();
  const matches = q
    ? users
        .filter((u) => !chosen.has(String(u.id)))
        .filter((u) => (u.full_name ?? '').toLowerCase().includes(q) || (u.username ?? '').toLowerCase().includes(q))
        .slice(0, 8)
    : [];

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await remindersApi.create({
        kind,
        title: title.trim(),
        details: details.trim(),
        at: at.toISOString(),
        alerts,
        repeat_minutes: kind === 'task' ? repeat : null,
        recurrence: kind === 'note' ? recurrence : 'none',
        user_ids: people.map((u) => String(u.id)),
        include_me: includeMe,
      });
      success();
      router.replace(`/reminders/${r.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const chip = (active: boolean) => [styles.chip, active && styles.chipOn];
  const chipText = (active: boolean) => [styles.chipText, active && { color: '#fff' }];

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header title="تذكير جديد" back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: row, gap: 8 }}>
          {(['meeting', 'task', 'note'] as const).map((k) => (
            <Pressable
              key={k}
              onPress={() => {
                tap();
                setKind(k);
                setAlerts(k === 'note' ? [] : k === 'task' ? [1440] : [60]);
              }}
              style={[styles.kind, { flexDirection: row }, kind === k && styles.kindOn]}
            >
              <Ionicons name={KIND_ICONS[k]} size={18} color={kind === k ? '#fff' : colors.navy} />
              <Text style={[styles.kindText, kind === k && { color: '#fff' }]}>{KIND_LABELS[k]}</Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.card}>
          <TextInput
            value={title}
            onChangeText={setTitle}
            maxLength={200}
            placeholder={kind === 'meeting' ? 'عنوان الاجتماع' : kind === 'task' ? 'المهمة' : 'بماذا أذكّرك؟'}
            placeholderTextColor={colors.textMuted}
            style={[styles.input, { fontWeight: '700' }, textRight]}
          />
          <TextInput
            value={details}
            onChangeText={setDetails}
            maxLength={2000}
            multiline
            placeholder="تفاصيل (اختياري)"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, { minHeight: 60 }, textRight]}
            textAlignVertical="top"
          />
        </View>

        <View style={styles.card}>
          <T style={styles.label}>{kind === 'meeting' ? 'موعد الاجتماع' : kind === 'task' ? 'موعد الإنجاز' : 'التاريخ والوقت'}</T>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, flexDirection: row }}>
            {days.map((d) => (
              <Pressable key={d.i} onPress={() => setDayOffset(d.i)} style={chip(dayOffset === d.i)}>
                <Text style={chipText(dayOffset === d.i)}>{d.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, flexDirection: row }}>
            {Array.from({ length: 24 }, (_, h) => h).map((h) => (
              <Pressable key={h} onPress={() => setHour(h)} style={chip(hour === h)}>
                <Text style={chipText(hour === h)}>{hourLabel(h)}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <View style={{ flexDirection: row, gap: 6 }}>
            {MINUTES.map((m) => (
              <Pressable key={m} onPress={() => setMinute(m)} style={chip(minute === m)}>
                <Text style={chipText(minute === m)}>:{String(m).padStart(2, '0')}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.meta}>
            {DAYS[at.getDay()]} {at.getDate()}/{at.getMonth() + 1} — {hourLabel(at.getHours())}:{String(at.getMinutes()).padStart(2, '0')}
            {at.getTime() < Date.now() ? ' (فات هذا الوقت)' : ''}
          </Text>
        </View>

        <View style={styles.card}>
          <T style={styles.label}>{kind === 'note' ? 'ذكّرني أيضًا (اختياري)' : 'ذكّرني'}</T>
          <View style={{ flexDirection: row, gap: 6, flexWrap: 'wrap' }}>
            {ALERT_OPTIONS.filter(([m]) => kind !== 'note' || m !== 0).map(([m, label]) => {
              const on = alerts.includes(m);
              return (
                <Pressable key={m} onPress={() => setAlerts((a) => (on ? a.filter((x) => x !== m) : [...a, m]))} style={chip(on)}>
                  <Text style={chipText(on)}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          {kind === 'task' && (
            <>
              <T style={styles.label}>بعد فوات الموعد يسأل «هل أنجزتها؟»</T>
              <View style={{ flexDirection: row, gap: 6, flexWrap: 'wrap' }}>
                {REPEAT_OPTIONS.map(([v, label]) => (
                  <Pressable key={label} onPress={() => setRepeat(v)} style={chip(repeat === v)}>
                    <Text style={chipText(repeat === v)}>{v ? `${label} حتى «تمّت»` : label}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
          {kind === 'note' && (
            <View style={{ flexDirection: row, gap: 6 }}>
              {([['none', 'مرة واحدة'], ['daily', 'يوميًا'], ['weekly', 'أسبوعيًا']] as const).map(([v, label]) => (
                <Pressable key={v} onPress={() => setRecurrence(v)} style={chip(recurrence === v)}>
                  <Text style={chipText(recurrence === v)}>{label}</Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>

        <View style={styles.card}>
          <View style={{ flexDirection: row, alignItems: 'center', justifyContent: 'space-between' }}>
            <T style={{ fontSize: font.body }}>لي أنا</T>
            <Switch value={includeMe} onValueChange={setIncludeMe} />
          </View>
          <T style={styles.label}>{kind === 'meeting' ? 'الحضور' : kind === 'task' ? 'المكلّفون' : 'وأيضًا إلى'} (اختياري)</T>
          <View style={{ flexDirection: row, flexWrap: 'wrap', gap: 6 }}>
            {people.map((u) => (
              <Pressable
                key={String(u.id)}
                onPress={() => setPeople((p) => p.filter((x) => x.id !== u.id))}
                style={[styles.pill, { flexDirection: row }]}
              >
                <Text style={styles.pillText}>{u.full_name || u.username}</Text>
                <Ionicons name="close" size={14} color={colors.navy} />
              </Pressable>
            ))}
          </View>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="اكتب اسم الموظف"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, textRight]}
            autoCorrect={false}
          />
          {matches.map((u) => (
            <Pressable
              key={String(u.id)}
              onPress={() => {
                tap();
                setPeople((p) => [...p, u]);
                setQuery('');
              }}
              style={({ pressed }) => [styles.suggestion, pressed && { backgroundColor: colors.navySoft }]}
            >
              <T style={{ fontSize: font.body }}>{u.full_name || u.username}</T>
              {!!(u.primary_membership?.branch || u.primary_membership?.institute) && (
                <Text style={styles.meta}>{u.primary_membership?.branch || u.primary_membership?.institute}</Text>
              )}
            </Pressable>
          ))}
          <Text style={styles.meta}>الإشعار لا يحمل العنوان — يقول «تذكير» ومن أنشأه، والتفاصيل عند فتحه.</Text>
        </View>

        <ErrorBox message={error} />
        <Button
          title="حفظ التذكير"
          icon="checkmark"
          loading={busy}
          disabled={!title.trim() || (!includeMe && people.length === 0)}
          onPress={save}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  kind: { flex: 1, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: colors.card },
  kindOn: { backgroundColor: colors.navyFill },
  kindText: { fontSize: font.small, fontWeight: '700', color: colors.navy },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, padding: 14, gap: 10 },
  label: { fontSize: font.small, color: colors.textSoft, fontWeight: '600' },
  input: { fontSize: font.body, color: colors.text, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  meta: { fontSize: font.tiny, color: colors.textMuted },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.chip },
  chipOn: { backgroundColor: colors.navyFill },
  chipText: { fontSize: font.small, fontWeight: '600', color: colors.textSoft },
  pill: { alignItems: 'center', gap: 4, backgroundColor: colors.navySoft, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  pillText: { color: colors.navy, fontSize: font.small, fontWeight: '600' },
  suggestion: { paddingVertical: 8, paddingHorizontal: 4, borderRadius: 8, gap: 2 },
});
